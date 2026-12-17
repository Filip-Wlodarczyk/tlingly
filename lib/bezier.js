// Tlingly — cubic bezier easing, same model as Hyprland's `bezier = name, x1, y1, x2, y2`.

export const CURVES = {
    easeOutQuint: [0.23, 1, 0.32, 1],
    overshot: [0.05, 0.9, 0.1, 1.05],
    smoothOut: [0.36, 0, 0.66, -0.56],
    easeInOutCubic: [0.65, 0.05, 0.36, 1],
    easeOutExpo: [0.16, 1, 0.3, 1],
    linear: [0, 0, 1, 1],
};

export function makeBezier([x1, y1, x2, y2]) {
    const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
    const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
    const sx = t => ((ax * t + bx) * t + cx) * t;
    const sy = t => ((ay * t + by) * t + cy) * t;
    const dsx = t => (3 * ax * t + 2 * bx) * t + cx;

    const solveX = x => {
        let t = x;
        for (let i = 0; i < 8; i++) {
            const err = sx(t) - x;
            if (Math.abs(err) < 1e-5)
                return t;
            const d = dsx(t);
            if (Math.abs(d) < 1e-6)
                break;
            t -= err / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 30; i++) {
            const v = sx(t);
            if (Math.abs(v - x) < 1e-5)
                break;
            if (v < x)
                lo = t;
            else
                hi = t;
            t = (lo + hi) / 2;
        }
        return t;
    };

    return p => {
        if (p <= 0)
            return 0;
        if (p >= 1)
            return 1;
        return sy(solveX(p));
    };
}

export function curve(name) {
    return makeBezier(CURVES[name] ?? CURVES.easeOutQuint);
}
