// Tlingly — Hyprland-style tiling for GNOME Shell. By FWcreations.

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Tiler} from './lib/tiler.js';
import {Keys} from './lib/keys.js';

const CONFLICTING_EXTENSIONS = [
    'gnome-mosaic@jardon.github.com',
    'tiling-assistant@ubuntu.com',
    'tilingshell@ferrarodomenico.com',
    'forge@jmmaranan.com',
    'pop-shell@system76.com',
    'paperwm@paperwm.github.com',
];

export default class TlinglyExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._tiler = new Tiler(this._settings);
        this._tiler.enable();

        const t = this._tiler;
        const actions = {
            'focus-left': () => t.focus('left'),
            'focus-right': () => t.focus('right'),
            'focus-up': () => t.focus('up'),
            'focus-down': () => t.focus('down'),
            'move-left': () => t.move('left'),
            'move-right': () => t.move('right'),
            'move-up': () => t.move('up'),
            'move-down': () => t.move('down'),
            'resize-left': () => t.resize('left'),
            'resize-right': () => t.resize('right'),
            'resize-up': () => t.resize('up'),
            'resize-down': () => t.resize('down'),
            'toggle-float': () => t.toggleFloat(),
            'toggle-split': () => t.toggleSplit(),
            'toggle-maximize': () => t.toggleMaximize(),
            'toggle-fullscreen': () => t.toggleFullscreen(),
            'close-window': () => t.closeWindow(),
            'launch-terminal': () => t.launchTerminal(),
            'balance': () => t.balance(),
        };
        for (let i = 1; i <= 9; i++) {
            actions[`workspace-${i}`] = () => t.switchWorkspace(i - 1);
            actions[`move-to-workspace-${i}`] = () => t.moveToWorkspace(i - 1);
        }
        this._keys = new Keys(this._settings, actions);
        this._keys.enable();

        const clashing = CONFLICTING_EXTENSIONS.filter(uuid =>
            Main.extensionManager.lookup(uuid)?.state === 1 /* ACTIVE */);
        if (clashing.length) {
            const names = clashing.map(u => Main.extensionManager.lookup(u)?.metadata.name ?? u);
            Main.notify('Tlingly',
                `Wyłącz inne rozszerzenia kafelkujące, bo będą się gryźć z Tlingly: ${names.join(', ')}`);
        }
    }

    disable() {
        this._keys?.disable();
        this._keys = null;
        this._tiler?.disable();
        this._tiler = null;
        this._settings = null;
    }
}
