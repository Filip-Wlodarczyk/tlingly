#!/bin/bash
# Copies Tlingly into ~/.local/share/gnome-shell/extensions.
# A copy (not a symlink) keeps it loadable even if this folder
# is not available yet when the GNOME session starts.
set -e
SRC="$(cd "$(dirname "$0")" && pwd)"
DST="$HOME/.local/share/gnome-shell/extensions/tlingly@fwcreations"
glib-compile-schemas "$SRC/schemas"
[ -L "$DST" ] && rm "$DST"
mkdir -p "$DST"
cp -r "$SRC/metadata.json" "$SRC/extension.js" "$SRC/prefs.js" "$SRC/stylesheet.css" "$SRC/lib" "$SRC/schemas" "$DST/"
echo "Installed to $DST"
echo "Log out and back in so GNOME Shell loads this version."
