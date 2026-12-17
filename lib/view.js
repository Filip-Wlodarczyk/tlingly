// Tlingly — per-window visual state: bezier move/resize animations, popin and
// the Hyprland-like gradient border.
//
// Animations are defined in *visual* space: we interpolate the rectangle the
// user should see and every frame we recompute the actor transform from the
// window's real geometry. That makes them independent of when a Wayland client
// actually commits the new buffer size — the old buffer is simply stretched to
// the interpolated rectangle until the new one arrives, exactly like Hyprland.

import Clutter from 'gi://Clutter';
import St from 'gi://St';
import GLib from 'gi://GLib';
import Cairo from 'cairo';

import {curve} from './bezier.js';

const lerp = (a, b, t) => a + (b - a) * t;

function rectOf(r) {
    return {x: r.x, y: r.y, width: r.width, height: r.height};
}

export function parseColor(str) {
    str = (str ?? '').trim();
    let m = str.match(/^rgba?\(([^)]+)\)$/i);
    if (m) {
        const p = m[1].split(',').map(s => parseFloat(s));
        return [p[0] / 255, p[1] / 255, p[2] / 255, p.length > 3 ? p[3] : 1];
    }
    m = str.match(/^#([0-9a-f]{6})([0-9a-f]{2})?$/i);
    if (m) {
        const n = parseInt(m[1], 16);
        return [(n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255,
            m[2] ? parseInt(m[2], 16) / 255 : 1];
    }
    return [0.5, 0.5, 0.5, 1];
}

export class WindowView {
    constructor(win, config) {
        this.win = win;
        this.config = config;
        this.actor = win.get_compositor_private();
        this.active = false;
        this.borderVisible = false;
        this._timeline = null;
        this._vis = null; // current visual frame rect while animating
        this._border = null;
        this._signals = [];

        if (this.actor) {
            this._actorDestroyId = this.actor.connect('destroy', () => {
                this._stopTimeline();
                this._border = null;
                this.actor = null;
            });
        }
        this._signals.push(win.connect('size-changed', () => this.syncBorder()));
        this._signals.push(win.connect('position-changed', () => this.syncBorder()));
    }

    get animating() {
        return this._timeline !== null;
    }

    // ---- geometry helpers -------------------------------------------------

    visualRect() {
        if (this._vis)
            return {...this._vis};
        return rectOf(this.win.get_frame_rect());
    }

    _applyVisual(vis) {
        const actor = this.actor;
        if (!actor)
            return;
        const f = this.win.get_frame_rect();
        const b = this.win.get_buffer_rect();
        if (f.width <= 0 || f.height <= 0)
            return;
        const dx = f.x - b.x, dy = f.y - b.y;
        const sx = vis.width / f.width, sy = vis.height / f.height;
        actor.set_pivot_point(0, 0);
        actor.scale_x = sx;
        actor.scale_y = sy;
        actor.translation_x = vis.x - f.x + dx * (1 - sx);
        actor.translation_y = vis.y - f.y + dy * (1 - sy);
        this.syncBorder();
    }

    _resetTransform() {
        const actor = this.actor;
        if (!actor)
            return;
        actor.scale_x = 1;
        actor.scale_y = 1;
        actor.translation_x = 0;
        actor.translation_y = 0;
        this.syncBorder();
    }

    _stopTimeline() {
        if (this._timeline) {
            const tl = this._timeline;
            this._timeline = null;
            tl.stop();
            tl.run_dispose?.();
        }
    }

    // Freeze any running animation and drop every transform.
    stop() {
        this._stopTimeline();
        this._vis = null;
        if (this.actor && this._opacityAnimating) {
            this.actor.opacity = 255;
            this._opacityAnimating = false;
        }
        this._resetTransform();
    }

    // ---- animations -------------------------------------------------------

    _run(from, to, {opacityFrom = null, duration}) {
        this._stopTimeline();
        const actor = this.actor;
        if (!actor || duration <= 0) {
            this.stop();
            return;
        }
        const ease = curve(this.config.curve);
        const tl = new Clutter.Timeline({actor, duration});
        this._timeline = tl;
        this._opacityAnimating = opacityFrom !== null;

        const step = p => {
            const e = ease(p);
            this._vis = {
                x: lerp(from.x, to.x, e),
                y: lerp(from.y, to.y, e),
                width: Math.max(1, lerp(from.width, to.width, e)),
                height: Math.max(1, lerp(from.height, to.height, e)),
            };
            if (opacityFrom !== null)
                actor.opacity = Math.round(lerp(opacityFrom, 255, Math.min(1, p * 1.6)));
            this._applyVisual(this._vis);
        };

        tl.connect('new-frame', () => {
            if (this._timeline === tl)
                step(tl.get_progress());
        });
        tl.connect('stopped', (_t, finished) => {
            if (this._timeline !== tl)
                return;
            this._timeline = null;
            if (finished) {
                this._vis = null;
                if (opacityFrom !== null) {
                    actor.opacity = 255;
                    this._opacityAnimating = false;
                }
                this._resetTransform();
            }
        });
        step(0);
        tl.start();
    }

    // Move/resize to `target` (frame rect, stage coords).
    moveTo(target, animate = true) {
        const win = this.win;
        const from = this.visualRect();
        this._stopTimeline();

        const cur = win.get_frame_rect();
        const same = cur.x === target.x && cur.y === target.y &&
            cur.width === target.width && cur.height === target.height;
        if (!same)
            win.move_resize_frame(false, target.x, target.y, target.width, target.height);

        const moved = Math.abs(from.x - target.x) > 0.5 || Math.abs(from.y - target.y) > 0.5 ||
            Math.abs(from.width - target.width) > 0.5 || Math.abs(from.height - target.height) > 0.5;

        if (!animate || !this.config.animations || !moved || !this.actor) {
            this._vis = null;
            if (this.actor && this._opacityAnimating) {
                this.actor.opacity = 255;
                this._opacityAnimating = false;
            }
            this._resetTransform();
            return;
        }
        this._run(from, target, {duration: this.config.duration});
    }

    // Hyprland "popin 80%": grow from the centre while fading in.
    popIn(target) {
        if (!this.actor)
            return;
        const s = this.config.popinScale;
        const from = {
            x: target.x + target.width * (1 - s) / 2,
            y: target.y + target.height * (1 - s) / 2,
            width: target.width * s,
            height: target.height * s,
        };
        this._run(from, target, {
            opacityFrom: 0,
            duration: Math.round(this.config.duration * 0.85),
        });
    }

    // ---- border -----------------------------------------------------------

    setActive(active) {
        if (this.active === active)
            return;
        this.active = active;
        this._border?.queue_repaint();
    }

    setBorderVisible(visible) {
        visible = visible && this.config.showBorders && this.config.borderWidth > 0;
        this.borderVisible = visible;
        if (visible && !this._border && this.actor)
            this._createBorder();
        if (this._border) {
            this._border.visible = visible;
            if (visible)
                this.syncBorder();
        }
    }

    _createBorder() {
        this._border = new St.DrawingArea({
            reactive: false,
            name: 'tlingly-border',
        });
        this._border.connect('repaint', area => this._paintBorder(area));
        this.actor.add_child(this._border);
    }

    syncBorder() {
        const border = this._border;
        const actor = this.actor;
        if (!border || !actor || !this.borderVisible)
            return;
        const f = this.win.get_frame_rect();
        const b = this.win.get_buffer_rect();
        const bw = this.config.borderWidth;
        const sx = actor.scale_x || 1, sy = actor.scale_y || 1;
        const ox = bw / sx, oy = bw / sy;
        const x = f.x - b.x - ox, y = f.y - b.y - oy;
        const w = f.width + 2 * ox, h = f.height + 2 * oy;
        border.set_position(x, y);
        const cw = Math.ceil(w), ch = Math.ceil(h);
        if (border.width !== cw || border.height !== ch)
            border.set_size(cw, ch);
        border.queue_repaint();
    }

    _paintBorder(area) {
        const cr = area.get_context();
        try {
            const actor = this.actor;
            const [w, h] = area.get_surface_size();
            const sx = actor?.scale_x || 1, sy = actor?.scale_y || 1;
            const bw = this.config.borderWidth;
            // Draw in screen-space units so thickness/radius stay constant
            // while the window is being scaled by an animation.
            cr.scale(1 / sx, 1 / sy);
            const W = w * sx, H = h * sy;
            const half = bw / 2;
            const r = Math.max(0, Math.min(this.config.borderRadius + half, W / 2, H / 2));
            const x0 = half, y0 = half, x1 = W - half, y1 = H - half;

            cr.newSubPath();
            cr.arc(x1 - r, y0 + r, r, -Math.PI / 2, 0);
            cr.arc(x1 - r, y1 - r, r, 0, Math.PI / 2);
            cr.arc(x0 + r, y1 - r, r, Math.PI / 2, Math.PI);
            cr.arc(x0 + r, y0 + r, r, Math.PI, 1.5 * Math.PI);
            cr.closePath();
            cr.setLineWidth(bw);

            if (this.active) {
                const c1 = this.config.activeColor1, c2 = this.config.activeColor2;
                // Hyprland angle: 0deg = left->right, 90deg = bottom->top.
                const a = this.config.gradientAngle * Math.PI / 180;
                const cx = W / 2, cy = H / 2;
                const len = (Math.abs(W * Math.cos(a)) + Math.abs(H * Math.sin(a))) / 2;
                const dx = Math.cos(a) * len, dy = -Math.sin(a) * len;
                const pat = new Cairo.LinearGradient(cx - dx, cy - dy, cx + dx, cy + dy);
                pat.addColorStopRGBA(0, ...c1);
                pat.addColorStopRGBA(1, ...c2);
                cr.setSource(pat);
            } else {
                cr.setSourceRGBA(...this.config.inactiveColor);
            }
            cr.stroke();
        } catch (e) {
            logError(e, 'tlingly border');
        } finally {
            cr.$dispose();
        }
    }

    destroy({resetTransform = true} = {}) {
        this._stopTimeline();
        for (const id of this._signals)
            this.win.disconnect(id);
        this._signals = [];
        if (this.actor) {
            if (this._opacityAnimating)
                this.actor.opacity = 255;
            this._vis = null;
            if (resetTransform)
                this._resetTransform();
            if (this._actorDestroyId)
                this.actor.disconnect(this._actorDestroyId);
        }
        if (this._border) {
            this._border.destroy();
            this._border = null;
        }
        this.actor = null;
        if (this._idle) {
            GLib.source_remove(this._idle);
            this._idle = 0;
        }
    }
}
