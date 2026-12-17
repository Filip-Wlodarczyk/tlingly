// Tlingly — keybindings + temporary removal of conflicting GNOME shortcuts.

import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CONFLICT_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
    'org.gnome.shell.extensions.dash-to-dock',
];

// Booleans flipped while Tlingly runs: [schema, key, valueWhileEnabled]
const BOOL_OVERRIDES = [
    ['org.gnome.mutter', 'edge-tiling', false],
    ['org.gnome.mutter', 'auto-maximize', false],
    ['org.gnome.shell.extensions.dash-to-dock', 'hot-keys', false],
];

function lookupSchema(id) {
    const src = Gio.SettingsSchemaSource.get_default();
    return src?.lookup(id, true) ?? null;
}

const MOD_ALIASES = {
    primary: 'control', ctrl: 'control', control: 'control',
    super: 'super', mod4: 'super', shift: 'shift', alt: 'alt', mod1: 'alt',
    meta: 'meta', hyper: 'hyper',
};

export function normalizeAccel(accel) {
    if (!accel)
        return '';
    const mods = [];
    const key = accel.replace(/<([^>]+)>/g, (_m, mod) => {
        mods.push(MOD_ALIASES[mod.toLowerCase()] ?? mod.toLowerCase());
        return '';
    }).toLowerCase();
    return `${[...new Set(mods)].sort().join('+')}|${key}`;
}

export class Keys {
    constructor(settings, actions) {
        this._settings = settings;
        this._actions = actions; // name -> handler
        this._bound = [];
    }

    enable() {
        this._restoreConflicts(); // leftovers from a crash
        if (this._settings.get_boolean('manage-conflicts'))
            this._freeConflicts();

        const mode = Shell.ActionMode.NORMAL;
        for (const [name, handler] of Object.entries(this._actions)) {
            const ok = Main.wm.addKeybinding(`kb-${name}`, this._settings,
                Meta.KeyBindingFlags.NONE, mode, () => {
                    try {
                        handler();
                    } catch (e) {
                        logError(e, `tlingly: ${name}`);
                    }
                });
            if (ok !== Meta.KeyBindingAction.NONE)
                this._bound.push(`kb-${name}`);
        }
    }

    disable() {
        for (const name of this._bound)
            Main.wm.removeKeybinding(name);
        this._bound = [];
        this._restoreConflicts();
    }

    _ourAccels() {
        const set = new Set();
        for (const name of Object.keys(this._actions)) {
            for (const a of this._settings.get_strv(`kb-${name}`))
                set.add(normalizeAccel(a));
        }
        set.delete('');
        return set;
    }

    _freeConflicts() {
        const ours = this._ourAccels();
        const saved = {strv: {}, bool: {}};

        for (const id of CONFLICT_SCHEMAS) {
            const schema = lookupSchema(id);
            if (!schema)
                continue;
            const settings = new Gio.Settings({settings_schema: schema});
            for (const key of schema.list_keys()) {
                if (schema.get_key(key).get_value_type().dup_string() !== 'as')
                    continue;
                const value = settings.get_strv(key);
                const kept = value.filter(a => !ours.has(normalizeAccel(a)));
                if (kept.length !== value.length) {
                    saved.strv[`${id}/${key}`] = value;
                    settings.set_strv(key, kept);
                }
            }
        }

        for (const [id, key, val] of BOOL_OVERRIDES) {
            const schema = lookupSchema(id);
            if (!schema || !schema.has_key(key))
                continue;
            const settings = new Gio.Settings({settings_schema: schema});
            const cur = settings.get_boolean(key);
            if (cur !== val) {
                saved.bool[`${id}/${key}`] = cur;
                settings.set_boolean(key, val);
            }
        }

        this._settings.set_string('saved-conflicts', JSON.stringify(saved));
        Gio.Settings.sync();
    }

    _restoreConflicts() {
        const raw = this._settings.get_string('saved-conflicts');
        if (!raw)
            return;
        let saved;
        try {
            saved = JSON.parse(raw);
        } catch {
            saved = {};
        }
        const open = id => {
            const schema = lookupSchema(id);
            return schema ? new Gio.Settings({settings_schema: schema}) : null;
        };
        for (const [path, value] of Object.entries(saved.strv ?? {})) {
            const i = path.lastIndexOf('/');
            open(path.slice(0, i))?.set_strv(path.slice(i + 1), value);
        }
        for (const [path, value] of Object.entries(saved.bool ?? {})) {
            const i = path.lastIndexOf('/');
            open(path.slice(0, i))?.set_boolean(path.slice(i + 1), value);
        }
        this._settings.set_string('saved-conflicts', '');
        Gio.Settings.sync();
    }
}
