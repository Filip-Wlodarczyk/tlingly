// Tlingly — the tiling window manager core.

import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DwindleTree} from './tree.js';
import {WindowView, parseColor} from './view.js';

const MANAGED_TYPES = [
    Meta.WindowType.NORMAL,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.UTILITY,
];

const TERMINALS = ['ptyxis', 'kgx', 'gnome-terminal', 'kitty', 'alacritty',
    'foot', 'wezterm', 'ghostty', 'konsole', 'xfce4-terminal', 'xterm'];

function inset(r, d) {
    return {
        x: r.x + d, y: r.y + d,
        width: Math.max(1, r.width - 2 * d),
        height: Math.max(1, r.height - 2 * d),
    };
}

function contains(r, x, y) {
    return x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;
}

function grabInfo(op) {
    const G = Meta.GrabOp;
    const base = G.WINDOW_BASE;
    const unconstrained = G.MOVING_UNCONSTRAINED & ~G.MOVING;
    const keyboard = G.KEYBOARD_MOVING & ~G.MOVING;
    const E = G.RESIZING_E & ~base, W = G.RESIZING_W & ~base;
    const N = G.RESIZING_N & ~base, S = G.RESIZING_S & ~base;
    const clean = op & ~unconstrained & ~keyboard;
    const bare = op & ~unconstrained;
    const moving = bare === G.MOVING || bare === G.KEYBOARD_MOVING;
    const edges = [];
    if (!moving && clean !== G.NONE) {
        if (clean & E)
            edges.push('right');
        if (clean & W)
            edges.push('left');
        if (clean & N)
            edges.push('top');
        if (clean & S)
            edges.push('bottom');
    }
    return {moving, resizing: edges.length > 0, edges};
}

export class Tiler {
    constructor(settings) {
        this._settings = settings;
        this.config = {};
        this._windows = new Map(); // Meta.Window -> state
        this._trees = new Map(); // Meta.Workspace -> Map<monitor, DwindleTree>
        this._signals = [];
        this._grab = null;
        this._sources = new Set();
    }

    // ------------------------------------------------------------ lifecycle

    enable() {
        this._readConfig();
        this._connect(this._settings, 'changed', () => this._onSettingsChanged());

        const display = global.display;
        this._connect(display, 'window-created', (_d, win) => this._onWindowCreated(win));
        this._connect(display, 'notify::focus-window', () => this._onFocusChanged());
        this._connect(display, 'grab-op-begin', (_d, win, op) => this._onGrabBegin(win, op));
        this._connect(display, 'grab-op-end', (_d, win, op) => this._onGrabEnd(win, op));
        this._connect(display, 'window-entered-monitor', (_d, _m, win) => this._onEnteredMonitor(win));
        this._connect(display, 'workareas-changed', () => this._idle('relayout', () => this.relayoutAll(true)));
        this._connect(display, 'in-fullscreen-changed', () => this._syncAllBorders());
        this._connect(Main.layoutManager, 'monitors-changed', () => this._idle('rebuild', () => this._rebuild()));
        const wm = global.workspace_manager;
        this._connect(wm, 'workspace-removed', () => this._idle('purge', () => this._purgeTrees()));
        this._connect(wm, 'active-workspace-changed', () => this._syncAllBorders());

        const wins = global.get_window_actors()
            .map(a => a.meta_window)
            .filter(w => w)
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        for (const win of wins)
            this._track(win, false);
        for (const win of wins)
            this._sync(win, {noRelayout: true});
        this.relayoutAll(true);
        this._onFocusChanged();
    }

    disable() {
        for (const id of this._sources)
            GLib.source_remove(id);
        this._sources.clear();
        this._idles = null;
        for (const [obj, id] of this._signals)
            obj.disconnect(id);
        this._signals = [];
        for (const st of this._windows.values())
            this._untrack(st, false);
        this._windows.clear();
        this._trees.clear();
        this._grab = null;
    }

    _connect(obj, sig, fn) {
        this._signals.push([obj, obj.connect(sig, fn)]);
    }

    _timeout(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._sources.delete(id);
            fn();
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        return id;
    }

    // Coalesce work into one idle callback per key.
    _idle(key, fn) {
        this._idles ??= new Map();
        if (this._idles.has(key))
            return;
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._sources.delete(id);
            this._idles?.delete(key);
            try {
                fn();
            } catch (e) {
                logError(e, `tlingly idle ${key}`);
            }
            return GLib.SOURCE_REMOVE;
        });
        this._sources.add(id);
        this._idles.set(key, id);
    }

    // --------------------------------------------------------------- config

    _readConfig() {
        const s = this._settings;
        Object.assign(this.config, {
            gapsIn: s.get_int('gaps-in'),
            gapsOut: s.get_int('gaps-out'),
            borderWidth: s.get_int('border-width'),
            borderRadius: s.get_int('border-radius'),
            activeColor1: parseColor(s.get_string('active-color-1')),
            activeColor2: parseColor(s.get_string('active-color-2')),
            gradientAngle: s.get_int('gradient-angle'),
            inactiveColor: parseColor(s.get_string('inactive-color')),
            showBorders: s.get_boolean('show-borders'),
            animations: s.get_boolean('animations'),
            duration: s.get_int('animation-duration'),
            curve: s.get_string('animation-curve'),
            openAnimation: s.get_boolean('open-animation'),
            popinScale: s.get_double('popin-scale'),
            forceSplit: s.get_int('force-split'),
            widthMultiplier: s.get_double('split-width-multiplier'),
            smartGaps: s.get_boolean('smart-gaps'),
            resizeStep: s.get_int('resize-step'),
            floatRules: s.get_strv('float-rules').map(r => r.trim().toLowerCase()).filter(r => r),
        });
    }

    _onSettingsChanged() {
        this._idle('settings', () => {
            const oldRules = this.config.floatRules.join('\n');
            this._readConfig();
            if (oldRules !== this.config.floatRules.join('\n')) {
                for (const st of this._windows.values()) {
                    if (st.userFloat === null)
                        this._sync(st.win, {noRelayout: true});
                }
            }
            this.relayoutAll(true);
        });
    }

    // ------------------------------------------------------------ windows

    _isManageable(win) {
        return !win.is_override_redirect() &&
            MANAGED_TYPES.includes(win.get_window_type());
    }

    _matchesFloatRule(win) {
        const rules = this.config.floatRules;
        if (!rules.length)
            return false;
        const ids = [win.get_wm_class(), win.get_wm_class_instance(),
            win.get_gtk_application_id(), win.get_sandboxed_app_id?.()]
            .filter(x => x).map(x => x.toLowerCase());
        const title = (win.get_title() ?? '').toLowerCase();
        return rules.some(r => {
            if (r.startsWith('title:'))
                return title.includes(r.slice(6));
            return ids.includes(r);
        });
    }

    _isTileable(st) {
        const win = st.win;
        if (st.userFloat === true)
            return false;
        if (win.get_window_type() !== Meta.WindowType.NORMAL)
            return false;
        if (st.userFloat === false)
            return true;
        if (win.get_transient_for())
            return false;
        if (!win.allows_resize())
            return false;
        if (win.is_skip_taskbar())
            return false;
        return !this._matchesFloatRule(win);
    }

    _track(win, isNew) {
        if (this._windows.has(win) || !this._isManageable(win))
            return null;
        const st = {
            win,
            tree: null,
            userFloat: null,
            target: null,
            signals: [],
            view: new WindowView(win, this.config),
            pendingPopin: false,
        };
        this._windows.set(win, st);

        const on = (sig, fn) => st.signals.push(win.connect(sig, fn));
        on('unmanaging', () => this._onUnmanaging(st));
        on('unmanaged', () => this._untrack(st, true));
        on('workspace-changed', () => this._idle(`sync-${win.get_id()}`, () => this._sync(win)));
        on('notify::minimized', () => this._sync(win));
        on('notify::maximized-horizontally', () => this._onMaximizeChanged(st));
        on('notify::maximized-vertically', () => this._onMaximizeChanged(st));
        on('notify::fullscreen', () => this._onMaximizeChanged(st));
        on('notify::on-all-workspaces', () => this._sync(win));
        on('size-changed', () => this._onSizeChanged(st));
        on('position-changed', () => this._onPositionChanged(st));
        st.signals.push(win.connect('shown', () => {
            // First map after placement: snap into the tile (popin handles
            // its own case).
            if (!st.pendingPopin && st.tree && st.target && !this._grab) {
                if (this._isFullOrMax(win) && !win.is_fullscreen())
                    this._unmaximize(win);
                st.view.moveTo(st.target, false);
            }
        }));

        if (isNew)
            this._preparePopin(st);
        return st;
    }

    _untrack(st, fromUnmanaged) {
        for (const id of st.signals)
            st.win.disconnect(id);
        st.signals = [];
        if (st.popinTimeout) {
            GLib.source_remove(st.popinTimeout);
            this._sources.delete(st.popinTimeout);
        }
        if (st.firstFrameId && st.view.actor)
            st.view.actor.disconnect(st.firstFrameId);
        if (st.tree) {
            const tree = st.tree;
            tree.remove(st.win);
            st.tree = null;
            if (fromUnmanaged)
                this.relayout(tree);
        }
        if (fromUnmanaged) {
            // Leave the border on the actor so it fades with the close animation.
            st.view._border = null;
        }
        st.view.destroy({resetTransform: !fromUnmanaged});
        if (this._grab?.st === st)
            this._grab = null;
        this._windows.delete(st.win);
    }

    _onUnmanaging(st) {
        // Drop our transform so GNOME's close animation starts from the real
        // geometry, and let the remaining windows fill the gap immediately.
        st.view.stop();
        if (st.tree) {
            const tree = st.tree;
            tree.remove(st.win);
            st.tree = null;
            this.relayout(tree);
        }
    }

    _onWindowCreated(win) {
        const st = this._track(win, true);
        if (!st)
            return;
        // Give the client a moment to set transient-for, app id, size hints.
        this._idle(`sync-${win.get_id()}`, () => {
            if (!this._windows.has(win))
                return;
            this._sync(win, {isNew: true});
        });
    }

    _preparePopin(st) {
        const actor = st.view.actor;
        if (!actor || !this.config.animations || !this.config.openAnimation)
            return;
        if (!this._isTileable(st))
            return;
        Main.wm.skipNextEffect(actor);
        actor.opacity = 0;
        st.pendingPopin = true;

        const reveal = () => {
            if (!st.pendingPopin)
                return;
            st.pendingPopin = false;
            if (st.firstFrameId) {
                actor.disconnect(st.firstFrameId);
                st.firstFrameId = 0;
            }
            if (!this._windows.has(st.win) || !st.view.actor)
                return;
            if (st.tree && st.target) {
                // Mutter's initial placement overrides what we asked for
                // before the window was shown: re-apply the tile, then pop in.
                if (this._isFullOrMax(st.win) && !st.win.is_fullscreen())
                    this._unmaximize(st.win);
                st.view.moveTo(st.target, false);
                st.view.popIn(st.target);
            } else {
                actor.opacity = 255;
            }
        };
        st.firstFrameId = actor.connect('first-frame', () => {
            // Wait one more frame so the initial configure has been applied.
            this._idle(`popin-${st.win.get_id()}`, reveal);
        });
        st.popinTimeout = this._timeout(600, () => {
            st.popinTimeout = 0;
            reveal();
            if (st.view.actor && !st.view.animating)
                st.view.actor.opacity = 255;
        });
    }

    // Decide which tree a window belongs to and move it there.
    _sync(win, {isNew = false, noRelayout = false, useActualMonitor = false} = {}) {
        const st = this._windows.get(win);
        if (!st)
            return;

        let desired = null;
        const ws = win.get_workspace();
        if (ws && !win.minimized && !st.dragging && this._isTileable(st)) {
            let monitor = win.get_monitor();
            if (!useActualMonitor && st.tree &&
                st.tree.workspace === this._wsKey(ws, st.tree.monitor))
                monitor = st.tree.monitor;
            const key = this._wsKey(ws, monitor);
            const sticky = win.is_on_all_workspaces() && key !== null;
            if (monitor >= 0 && !sticky)
                desired = this._treeFor(ws, monitor);
        }

        if (desired !== st.tree) {
            const old = st.tree;
            if (old)
                old.remove(win);
            st.tree = desired;
            if (desired)
                this._insert(desired, win);
            if (!noRelayout) {
                if (old)
                    this.relayout(old);
                if (desired)
                    this.relayout(desired, {noAnimate: isNew ? win : null});
            }
        }

        if (isNew && st.pendingPopin && !st.tree) {
            // Turned out to be floating: give it back its normal appearance.
            st.pendingPopin = false;
            if (st.view.actor)
                st.view.actor.opacity = 255;
        }
        this._updateBorder(st);
    }

    _insert(tree, win, preferred = null) {
        const focus = global.display.focus_window;
        const pref = preferred ?? (focus && focus !== win && tree.has(focus) ? focus : null);
        tree.insert(win, {
            preferred: pref,
            decideFirst: target => this._decideFirst(target),
        });
    }

    _decideFirst(target) {
        const fs = this.config.forceSplit;
        if (fs === 1)
            return true;
        if (fs === 2 || !target.box)
            return false;
        const [px, py] = global.get_pointer();
        const b = target.box;
        if (!contains(b, px, py))
            return false;
        const horizontal = b.width * this.config.widthMultiplier >= b.height;
        return horizontal ? px < b.x + b.width / 2 : py < b.y + b.height / 2;
    }

    // Workspace key of a tree: with "workspaces only on primary" (GNOME's
    // default) secondary monitors share one tree for every workspace.
    _wsKey(ws, monitor) {
        if (Meta.prefs_get_workspaces_only_on_primary() &&
            monitor !== global.display.get_primary_monitor())
            return null;
        return ws;
    }

    _treeFor(ws, monitor) {
        ws = this._wsKey(ws, monitor);
        let perWs = this._trees.get(ws);
        if (!perWs) {
            perWs = new Map();
            this._trees.set(ws, perWs);
        }
        let tree = perWs.get(monitor);
        if (!tree) {
            tree = new DwindleTree(ws, monitor);
            perWs.set(monitor, tree);
        }
        return tree;
    }

    _allTrees() {
        const out = [];
        for (const perWs of this._trees.values())
            out.push(...perWs.values());
        return out;
    }

    _purgeTrees() {
        const wm = global.workspace_manager;
        const alive = new Set();
        for (let i = 0; i < wm.n_workspaces; i++)
            alive.add(wm.get_workspace_by_index(i));
        for (const ws of [...this._trees.keys()]) {
            if (ws === null || alive.has(ws))
                continue;
            for (const tree of this._trees.get(ws).values()) {
                for (const win of tree.windows()) {
                    const st = this._windows.get(win);
                    if (st)
                        st.tree = null;
                }
            }
            this._trees.delete(ws);
        }
        for (const st of this._windows.values())
            this._sync(st.win, {noRelayout: true});
        this.relayoutAll(true);
    }

    _rebuild() {
        const wins = [...this._windows.keys()]
            .sort((a, b) => a.get_stable_sequence() - b.get_stable_sequence());
        for (const st of this._windows.values())
            st.tree = null;
        this._trees.clear();
        for (const win of wins)
            this._sync(win, {noRelayout: true, useActualMonitor: true});
        this.relayoutAll(true);
    }

    // -------------------------------------------------------------- layout

    _isActiveTree(tree) {
        return tree.workspace === null ||
            tree.workspace === global.workspace_manager.get_active_workspace();
    }

    _isFullOrMax(win) {
        return win.is_fullscreen() ||
            (win.maximized_horizontally && win.maximized_vertically);
    }

    relayout(tree, {animate = true, skip = null, noAnimate = null} = {}) {
        if (!tree || tree.size === 0)
            return;
        const ws = tree.workspace ?? global.workspace_manager.get_active_workspace();
        if (tree.monitor >= global.display.get_n_monitors())
            return;
        let area;
        try {
            area = ws.get_work_area_for_monitor(tree.monitor);
        } catch {
            return;
        }
        const c = this.config;
        const single = tree.size === 1 && c.smartGaps;
        const gapsOut = single ? 0 : c.gapsOut;
        const gap = single ? 0 : c.gapsIn * 2;
        const bw = single || !c.showBorders ? 0 : c.borderWidth;
        const boxes = tree.layout(inset(area, gapsOut), gap, c.widthMultiplier);
        const doAnimate = animate && this._isActiveTree(tree) && !Main.overview.visible;

        for (const [win, box] of boxes) {
            const st = this._windows.get(win);
            if (!st)
                continue;
            st.target = inset(box, bw);
            st.single = single;
            if (win === skip || this._isFullOrMax(win)) {
                this._updateBorder(st);
                continue;
            }
            if (win.maximized_horizontally || win.maximized_vertically)
                this._unmaximize(win);
            if (st.pendingPopin)
                st.view.moveTo(st.target, false);
            else
                st.view.moveTo(st.target, doAnimate && win !== noAnimate);
            this._updateBorder(st);
        }
    }

    relayoutAll(animate = true) {
        for (const tree of this._allTrees())
            this.relayout(tree, {animate});
        this._syncAllBorders();
    }

    _updateBorder(st) {
        const win = st.win;
        const visible = !win.minimized && !this._isFullOrMax(win) &&
            !(st.tree && st.single);
        st.view.setBorderVisible(visible);
        st.view.setActive(global.display.focus_window === win);
    }

    _syncAllBorders() {
        for (const st of this._windows.values())
            this._updateBorder(st);
    }

    _onFocusChanged() {
        const focus = global.display.focus_window;
        for (const st of this._windows.values())
            st.view.setActive(st.win === focus);
        const st = focus ? this._windows.get(focus) : null;
        if (st?.tree)
            st.tree.lastFocused = focus;
    }

    _onMaximizeChanged(st) {
        this._idle(`max-${st.win.get_id()}`, () => {
            if (!this._windows.has(st.win))
                return;
            this._updateBorder(st);
            if (st.tree && !this._isFullOrMax(st.win)) {
                // Back from maximized/fullscreen: slide into the tile.
                st.view.stop();
                this.relayout(st.tree);
            }
        });
    }

    _unmaximize(win) {
        try {
            win.unmaximize();
        } catch {
            win.unmaximize(Meta.MaximizeFlags.BOTH);
        }
    }

    _maximize(win) {
        try {
            win.maximize();
        } catch {
            win.maximize(Meta.MaximizeFlags.BOTH);
        }
    }

    // ------------------------------------------------------- mouse grabs

    _onGrabBegin(win, op) {
        const st = win ? this._windows.get(win) : null;
        if (!st)
            return;
        const info = grabInfo(op);
        if (!info.moving && !info.resizing)
            return;
        st.view.stop();
        const f = win.get_frame_rect();
        this._grab = {st, ...info, startX: f.x, startY: f.y, lifted: false};
    }

    _onPositionChanged(st) {
        const g = this._grab;
        if (!g || g.st !== st || !g.moving || g.lifted || !st.tree)
            return;
        const f = st.win.get_frame_rect();
        if (Math.abs(f.x - g.startX) + Math.abs(f.y - g.startY) < 16)
            return;
        // Lift the window out of the layout while it is dragged, the rest
        // of the windows reflow around the hole just like in Hyprland.
        g.lifted = true;
        const tree = st.tree;
        tree.remove(st.win);
        st.tree = null;
        st.dragging = true;
        this.relayout(tree);
    }

    _onSizeChanged(st) {
        const g = this._grab;
        if (!g || g.st !== st || !g.resizing || !st.tree)
            return;
        // Live resize: move the split edges with the pointer.
        const f = st.win.get_frame_rect();
        const bw = this.config.showBorders ? this.config.borderWidth : 0;
        const gap = this.config.gapsIn * 2;
        let changed = false;
        for (const edge of g.edges) {
            let pos;
            if (edge === 'right')
                pos = f.x + f.width + bw;
            else if (edge === 'left')
                pos = f.x - bw;
            else if (edge === 'bottom')
                pos = f.y + f.height + bw;
            else
                pos = f.y - bw;
            changed = st.tree.moveEdge(st.win, edge, pos, gap) || changed;
        }
        if (changed)
            this.relayout(st.tree, {animate: false, skip: st.win});
    }

    _onGrabEnd(win, _op) {
        const g = this._grab;
        this._grab = null;
        if (!g || g.st.win !== win || !this._windows.has(win))
            return;
        const st = g.st;

        if (g.resizing) {
            if (st.tree)
                this.relayout(st.tree);
            return;
        }
        if (!g.moving)
            return;
        if (!g.lifted) {
            if (st.tree)
                this.relayout(st.tree);
            return;
        }
        st.dragging = false;
        if (!this._isTileable(st) || win.minimized)
            return;

        // Drop: split the tiled window under the pointer (Hyprland-style).
        const [px, py] = global.get_pointer();
        const ws = win.get_workspace() ?? global.workspace_manager.get_active_workspace();
        let targetWin = null, targetTree = null;
        for (const tree of this._allTrees()) {
            if (!this._isActiveTree(tree))
                continue;
            for (const [w, leaf] of tree.leaves) {
                if (w !== win && leaf.box && contains(leaf.box, px, py)) {
                    targetWin = w;
                    targetTree = tree;
                }
            }
        }
        if (!targetTree)
            targetTree = this._treeFor(ws, global.display.get_current_monitor());
        st.tree = targetTree;
        if (targetWin) {
            targetTree.insert(win, {
                preferred: targetWin,
                decideFirst: t => {
                    const b = t.box;
                    const horizontal = b.width * this.config.widthMultiplier >= b.height;
                    return horizontal ? px < b.x + b.width / 2 : py < b.y + b.height / 2;
                },
            });
        } else {
            this._insert(targetTree, win);
        }
        this.relayout(targetTree);
        this._updateBorder(st);
    }

    _onEnteredMonitor(win) {
        if (this._grab?.st.win === win)
            return;
        const st = this._windows.get(win);
        if (!st?.tree)
            return;
        this._idle(`mon-${win.get_id()}`, () => {
            if (!this._windows.has(win) || !st.tree || this._grab?.st.win === win)
                return;
            if (st.view.animating)
                return;
            const mon = win.get_monitor();
            if (mon >= 0 && mon !== st.tree.monitor)
                this._sync(win, {useActualMonitor: true});
        });
    }

    // ------------------------------------------------------------ actions

    _focused() {
        const win = global.display.focus_window;
        return win ? this._windows.get(win) ?? null : null;
    }

    _visibleStates({tiledOnly = false} = {}) {
        const ws = global.workspace_manager.get_active_workspace();
        return [...this._windows.values()].filter(st =>
            !st.win.minimized &&
            st.win.located_on_workspace(ws) &&
            (!tiledOnly || st.tree));
    }

    _neighbor(st, dir, candidates) {
        const c = st.tree && st.target ? st.target : st.win.get_frame_rect();
        const cx = c.x + c.width / 2, cy = c.y + c.height / 2;
        let best = null, bestScore = Infinity;
        for (const o of candidates) {
            if (o === st)
                continue;
            const r = o.tree && o.target ? o.target : o.win.get_frame_rect();
            const ox = r.x + r.width / 2, oy = r.y + r.height / 2;
            let dist, overlap, perp;
            if (dir === 'left' || dir === 'right') {
                if (dir === 'left' ? ox >= cx : ox <= cx)
                    continue;
                dist = dir === 'left' ? c.x - (r.x + r.width) : r.x - (c.x + c.width);
                overlap = Math.min(c.y + c.height, r.y + r.height) - Math.max(c.y, r.y);
                perp = Math.abs(oy - cy);
            } else {
                if (dir === 'up' ? oy >= cy : oy <= cy)
                    continue;
                dist = dir === 'up' ? c.y - (r.y + r.height) : r.y - (c.y + c.height);
                overlap = Math.min(c.x + c.width, r.x + r.width) - Math.max(c.x, r.x);
                perp = Math.abs(ox - cx);
            }
            const score = (overlap > 0 ? 0 : 100000) + Math.max(0, dist) * 10 + perp;
            if (score < bestScore) {
                bestScore = score;
                best = o;
            }
        }
        return best;
    }

    focus(dir) {
        const st = this._focused();
        const candidates = this._visibleStates();
        if (!st) {
            candidates[0]?.win.activate(global.get_current_time());
            return;
        }
        const n = this._neighbor(st, dir, candidates);
        if (n) {
            n.win.activate(global.get_current_time());
            return;
        }
        // Nothing in that direction: jump to the neighbouring monitor.
        const D = Meta.DisplayDirection;
        const mdir = {left: D.LEFT, right: D.RIGHT, up: D.UP, down: D.DOWN}[dir];
        const mon = global.display.get_monitor_neighbor_index(st.win.get_monitor(), mdir);
        if (mon < 0)
            return;
        const ws = global.workspace_manager.get_active_workspace();
        const last = this._trees.get(this._wsKey(ws, mon))?.get(mon)?.lastFocused;
        const other = (last && this._windows.get(last)) ??
            candidates.find(o => o.win.get_monitor() === mon);
        other?.win.activate(global.get_current_time());
    }

    move(dir) {
        const st = this._focused();
        if (!st)
            return;
        if (!st.tree) {
            this._moveFloating(st, dir);
            return;
        }
        const n = this._neighbor(st, dir, this._visibleStates({tiledOnly: true}));
        if (n) {
            if (n.tree === st.tree) {
                st.tree.swap(st.win, n.win);
                this.relayout(st.tree);
            } else {
                const a = st.tree, b = n.tree;
                a.replaceWindow(st.win, n.win);
                b.replaceWindow(n.win, st.win);
                st.tree = b;
                n.tree = a;
                this.relayout(a);
                this.relayout(b);
            }
            return;
        }
        const D = Meta.DisplayDirection;
        const mdir = {left: D.LEFT, right: D.RIGHT, up: D.UP, down: D.DOWN}[dir];
        const mon = global.display.get_monitor_neighbor_index(st.tree.monitor, mdir);
        if (mon < 0)
            return;
        const old = st.tree;
        old.remove(st.win);
        st.tree = this._treeFor(st.win.get_workspace() ?? global.workspace_manager.get_active_workspace(), mon);
        this._insert(st.tree, st.win, st.tree.lastFocused);
        this.relayout(old);
        this.relayout(st.tree);
    }

    _moveFloating(st, dir) {
        const f = st.view.visualRect();
        const step = this.config.resizeStep;
        const d = {left: [-step, 0], right: [step, 0], up: [0, -step], down: [0, step]}[dir];
        st.view.moveTo({x: Math.round(f.x + d[0]), y: Math.round(f.y + d[1]),
            width: Math.round(f.width), height: Math.round(f.height)});
    }

    resize(dir) {
        const st = this._focused();
        if (!st)
            return;
        const step = this.config.resizeStep;
        const axis = dir === 'left' || dir === 'right' ? 'x' : 'y';
        const delta = dir === 'right' || dir === 'down' ? step : -step;
        if (st.tree) {
            if (st.tree.resizeBy(st.win, axis, delta, this.config.gapsIn * 2))
                this.relayout(st.tree);
            return;
        }
        const f = st.view.visualRect();
        const w = Math.max(100, f.width + (axis === 'x' ? delta : 0));
        const h = Math.max(100, f.height + (axis === 'y' ? delta : 0));
        st.view.moveTo({x: Math.round(f.x - (w - f.width) / 2), y: Math.round(f.y - (h - f.height) / 2),
            width: Math.round(w), height: Math.round(h)});
    }

    toggleFloat() {
        const st = this._focused();
        if (!st || st.win.get_window_type() !== Meta.WindowType.NORMAL)
            return;
        if (st.tree) {
            st.userFloat = true;
            const ws = st.win.get_workspace();
            const area = ws.get_work_area_for_monitor(st.tree.monitor);
            this._sync(st.win);
            const w = Math.round(area.width * 0.6), h = Math.round(area.height * 0.65);
            st.view.moveTo({x: area.x + Math.round((area.width - w) / 2),
                y: area.y + Math.round((area.height - h) / 2), width: w, height: h});
            st.win.raise();
        } else {
            st.userFloat = false;
            this._sync(st.win, {useActualMonitor: true});
        }
        this._updateBorder(st);
    }

    toggleSplit() {
        const st = this._focused();
        if (st?.tree && st.tree.toggleSplit(st.win))
            this.relayout(st.tree);
    }

    balance() {
        const st = this._focused();
        const tree = st?.tree;
        if (tree) {
            tree.balance();
            this.relayout(tree);
        }
    }

    toggleMaximize() {
        const win = global.display.focus_window;
        if (!win)
            return;
        if (win.maximized_horizontally && win.maximized_vertically)
            this._unmaximize(win);
        else
            this._maximize(win);
    }

    toggleFullscreen() {
        const win = global.display.focus_window;
        if (!win)
            return;
        if (win.is_fullscreen())
            win.unmake_fullscreen();
        else
            win.make_fullscreen();
    }

    closeWindow() {
        global.display.focus_window?.delete(global.get_current_time());
    }

    launchTerminal() {
        let cmd = this._settings.get_string('terminal').trim();
        if (!cmd)
            cmd = TERMINALS.find(t => GLib.find_program_in_path(t)) ?? 'xterm';
        try {
            GLib.spawn_command_line_async(cmd);
        } catch (e) {
            Main.notifyError('Tlingly', `Nie udało się uruchomić: ${cmd}`);
            logError(e);
        }
    }

    _ensureWorkspace(index) {
        const wm = global.workspace_manager;
        while (wm.n_workspaces <= index)
            wm.append_new_workspace(false, global.get_current_time());
        return wm.get_workspace_by_index(index);
    }

    switchWorkspace(index) {
        const ws = this._ensureWorkspace(index);
        if (ws !== global.workspace_manager.get_active_workspace())
            ws.activate(global.get_current_time());
    }

    moveToWorkspace(index) {
        const win = global.display.focus_window;
        if (!win)
            return;
        const ws = this._ensureWorkspace(index);
        win.change_workspace(ws);
        ws.activate_with_focus(win, global.get_current_time());
    }
}
