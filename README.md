# Tlingly

**Hyprland-style dynamic tiling for GNOME Shell.** By FWcreations.

Windows arrange themselves in a dwindle layout, with gaps, a gradient border around the active window and smooth bezier animations.

## Features

- **Dwindle layout**: each new window splits the focused one, along its longer side
- **Gaps and borders**: inner and outer gaps, gradient border on the active window
- **Bezier animations**: windows glide when they move or resize, and pop in when they open
- **Drag to re-tile**: hold Super and drag a window out of the layout, then drop it on another window to split that one
- **Mouse resizing**: dragging a window edge moves the split it belongs to
- **Separate layouts** for each workspace and monitor
- **Floating windows**: toggle any window, or add rules by app ID or title

## Requirements

- GNOME Shell 50 on Wayland. Version 51 is declared in the metadata but has not been tested.
- `glib-compile-schemas` (package `libglib2.0-bin` on Ubuntu and Debian)

## Installation

```bash
git clone https://github.com/Filip-Wlodarczyk/tlingly.git
cd tlingly
./install.sh
```

Log out and back in, then enable it:

```bash
gnome-extensions enable tlingly@fwcreations
```

Disable other tiling extensions (Mosaic, Tiling Assistant, Forge, Pop Shell and so on) first, because they will fight over the same windows.

To update, run `git pull && ./install.sh`, then log out and back in.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| Super + Arrows | Move focus |
| Super + Shift + Arrows | Swap windows, or move to the next monitor |
| Super + Ctrl + Arrows | Resize |
| Super + V | Toggle floating |
| Super + J | Toggle split direction |
| Super + F | Maximize |
| Super + Shift + F | Fullscreen |
| Super + Q | Close window |
| Super + Enter | Open a terminal |
| Super + Shift + B | Reset split ratios |
| Super + 1…9 | Switch workspace |
| Super + Shift + 1…9 | Move window to workspace |

While Tlingly is enabled, it turns off GNOME shortcuts that clash with these, along with Mutter's `edge-tiling` and `auto-maximize` and the dock's number hotkeys. Your original values are restored when you disable it. You can opt out of this in the preferences.

## Configuration

```bash
gnome-extensions prefs tlingly@fwcreations
```

The preferences cover gaps, borders, colors, animations, floating rules and the terminal command. The preferences window is currently in Polish only.

Shortcuts have no editor yet, but you can change them with `gsettings`:

```bash
gsettings --schemadir ~/.local/share/gnome-shell/extensions/tlingly@fwcreations/schemas \
  set org.gnome.shell.extensions.tlingly kb-close-window "['<Super>c']"
```

Floating rules match an app ID or window class (`org.gnome.Calculator`), or part of a title (`title:Picture-in-Picture`).

## Known limitations

- With GNOME's dynamic workspaces, empty workspaces in the middle are removed, so Super + 5 may land on a lower number.
- The border is rounded, but window contents are not clipped. Apps with square corners will not match it exactly.

## Project layout

| File | Purpose |
|---|---|
| `extension.js` | Entry point |
| `lib/tiler.js` | Window tracking, layout and actions |
| `lib/tree.js` | Dwindle tree |
| `lib/view.js` | Animations and borders |
| `lib/bezier.js` | Easing curves |
| `lib/keys.js` | Shortcuts and conflict handling |
| `prefs.js` | Preferences window |

Tlingly is an independent project and is not affiliated with Hyprland or GNOME.

## License

[GPL-3.0](LICENSE)
