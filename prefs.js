// Tlingly — preferences. By FWcreations.

import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const CURVES = [
    ['easeOutQuint', 'easeOutQuint (domyślna Hyprland)'],
    ['overshot', 'overshot (z odbiciem)'],
    ['easeOutExpo', 'easeOutExpo'],
    ['easeInOutCubic', 'easeInOutCubic'],
    ['linear', 'linear'],
];

const SHORTCUTS = [
    ['Super + strzałki', 'Zmień fokus'],
    ['Super + Shift + strzałki', 'Zamień / przenieś okno'],
    ['Super + Ctrl + strzałki', 'Zmień rozmiar'],
    ['Super + przeciągnij', 'Przenieś okno (upuść na inne okno)'],
    ['Super + V', 'Okno pływające'],
    ['Super + J', 'Przełącz kierunek podziału'],
    ['Super + F', 'Maksymalizuj (monocle)'],
    ['Super + Shift + F', 'Pełny ekran'],
    ['Super + Q', 'Zamknij okno'],
    ['Super + Enter', 'Terminal'],
    ['Super + Shift + B', 'Wyrównaj proporcje'],
    ['Super + 1…9', 'Obszar roboczy'],
    ['Super + Shift + 1…9', 'Przenieś okno na obszar'],
];

function spinRow(settings, key, title, subtitle, min, max, step = 1, digits = 0) {
    const row = new Adw.SpinRow({
        title, subtitle,
        digits,
        adjustment: new Gtk.Adjustment({lower: min, upper: max, step_increment: step, page_increment: step * 10}),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function switchRow(settings, key, title, subtitle = '') {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function colorRow(settings, key, title) {
    const row = new Adw.ActionRow({title});
    const button = new Gtk.ColorDialogButton({
        dialog: new Gtk.ColorDialog({with_alpha: true}),
        valign: Gtk.Align.CENTER,
    });
    const load = () => {
        const rgba = new Gdk.RGBA();
        if (rgba.parse(settings.get_string(key)))
            button.set_rgba(rgba);
    };
    load();
    button.connect('notify::rgba', () => {
        const s = button.get_rgba().to_string();
        if (s !== settings.get_string(key))
            settings.set_string(key, s);
    });
    settings.connect(`changed::${key}`, load);
    row.add_suffix(button);
    row.activatable_widget = button;
    return row;
}

export default class TlinglyPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(640, 780);

        // ---------------------------------------------------------- General
        const general = new Adw.PreferencesPage({title: 'Układ', icon_name: 'view-grid-symbolic'});
        window.add(general);

        const about = new Adw.PreferencesGroup({
            title: 'Tlingly',
            description: 'Kafelkowanie w stylu Hyprland (dwindle) dla GNOME — by FWcreations',
        });
        general.add(about);

        const gaps = new Adw.PreferencesGroup({title: 'Odstępy'});
        gaps.add(spinRow(settings, 'gaps-in', 'Odstęp wewnętrzny', 'gaps_in — połowa przerwy między oknami', 0, 60));
        gaps.add(spinRow(settings, 'gaps-out', 'Odstęp zewnętrzny', 'gaps_out — od krawędzi ekranu', 0, 120));
        gaps.add(switchRow(settings, 'smart-gaps', 'Inteligentne odstępy', 'Brak odstępów i ramki, gdy na ekranie jest jedno okno'));
        general.add(gaps);

        const split = new Adw.PreferencesGroup({title: 'Podział (dwindle)'});
        const forceRow = new Adw.ComboRow({
            title: 'Gdzie trafia nowe okno',
            subtitle: 'force_split',
            model: Gtk.StringList.new(['Za kursorem myszy', 'Zawsze lewo / góra', 'Zawsze prawo / dół']),
        });
        settings.bind('force-split', forceRow, 'selected', Gio.SettingsBindFlags.DEFAULT);
        split.add(forceRow);
        split.add(spinRow(settings, 'split-width-multiplier', 'Mnożnik szerokości', 'split_width_multiplier', 0.1, 3.0, 0.1, 1));
        split.add(spinRow(settings, 'resize-step', 'Krok zmiany rozmiaru', 'Piksele na jedno naciśnięcie Super+Ctrl+strzałka', 10, 400, 10));
        general.add(split);

        // ---------------------------------------------------------- Borders
        const look = new Adw.PreferencesPage({title: 'Wygląd', icon_name: 'applications-graphics-symbolic'});
        window.add(look);
        const borders = new Adw.PreferencesGroup({title: 'Obramowanie'});
        borders.add(switchRow(settings, 'show-borders', 'Pokazuj obramowanie'));
        borders.add(spinRow(settings, 'border-width', 'Grubość', 'border_size', 0, 12));
        borders.add(spinRow(settings, 'border-radius', 'Zaokrąglenie', 'rounding (12 pasuje do okien libadwaita)', 0, 40));
        borders.add(colorRow(settings, 'active-color-1', 'Aktywne — kolor 1'));
        borders.add(colorRow(settings, 'active-color-2', 'Aktywne — kolor 2'));
        borders.add(spinRow(settings, 'gradient-angle', 'Kąt gradientu', 'stopnie', 0, 360, 5));
        borders.add(colorRow(settings, 'inactive-color', 'Nieaktywne'));
        look.add(borders);

        // ------------------------------------------------------- Animations
        const anim = new Adw.PreferencesPage({title: 'Animacje', icon_name: 'media-playback-start-symbolic'});
        window.add(anim);
        const ag = new Adw.PreferencesGroup({title: 'Animacje okien'});
        ag.add(switchRow(settings, 'animations', 'Włącz animacje'));
        ag.add(switchRow(settings, 'open-animation', 'Animacja otwierania', 'popin — okno wyrasta ze środka'));
        ag.add(spinRow(settings, 'animation-duration', 'Czas trwania', 'milisekundy', 50, 2000, 10));
        ag.add(spinRow(settings, 'popin-scale', 'Skala popin', 'od jakiego rozmiaru startuje nowe okno', 0.1, 1.0, 0.05, 2));
        const curveRow = new Adw.ComboRow({
            title: 'Krzywa Béziera',
            model: Gtk.StringList.new(CURVES.map(c => c[1])),
        });
        const syncCurve = () => {
            const i = CURVES.findIndex(c => c[0] === settings.get_string('animation-curve'));
            curveRow.selected = Math.max(0, i);
        };
        syncCurve();
        curveRow.connect('notify::selected', () =>
            settings.set_string('animation-curve', CURVES[curveRow.selected][0]));
        ag.add(curveRow);
        anim.add(ag);

        // ------------------------------------------------------------ Rules
        const rules = new Adw.PreferencesPage({title: 'Reguły', icon_name: 'emblem-system-symbolic'});
        window.add(rules);
        const rg = new Adw.PreferencesGroup({
            title: 'Okna pływające',
            description: 'Jedna reguła na linię: WM_CLASS / app id (np. org.gnome.Calculator) albo title:fragment tytułu',
        });
        const buffer = new Gtk.TextBuffer({text: settings.get_strv('float-rules').join('\n')});
        const view = new Gtk.TextView({
            buffer, monospace: true,
            top_margin: 8, bottom_margin: 8, left_margin: 8, right_margin: 8,
        });
        view.add_css_class('card');
        const scroller = new Gtk.ScrolledWindow({child: view, min_content_height: 200});
        buffer.connect('changed', () => {
            const lines = buffer.text.split('\n').map(l => l.trim()).filter(l => l);
            settings.set_strv('float-rules', lines);
        });
        rg.add(scroller);
        rules.add(rg);

        const tg = new Adw.PreferencesGroup({title: 'Terminal'});
        const term = new Adw.EntryRow({title: 'Polecenie (puste = wykryj automatycznie)'});
        settings.bind('terminal', term, 'text', Gio.SettingsBindFlags.DEFAULT);
        tg.add(term);
        tg.add(switchRow(settings, 'manage-conflicts', 'Zwalniaj kolidujące skróty GNOME',
            'Np. Super+strzałki, Super+1…9, Super+V. Przywracane po wyłączeniu Tlingly.'));
        rules.add(tg);

        // --------------------------------------------------------- Shortcuts
        const keys = new Adw.PreferencesPage({title: 'Skróty', icon_name: 'input-keyboard-symbolic'});
        window.add(keys);
        const kg = new Adw.PreferencesGroup({
            title: 'Skróty klawiszowe',
            description: 'Zmienisz je przez dconf: /org/gnome/shell/extensions/tlingly/kb-*',
        });
        for (const [k, d] of SHORTCUTS) {
            const row = new Adw.ActionRow({title: d});
            row.add_suffix(new Gtk.Label({label: k, css_classes: ['dim-label']}));
            kg.add(row);
        }
        keys.add(kg);
    }
}
