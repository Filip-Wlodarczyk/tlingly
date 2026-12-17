// Tlingly — dwindle layout tree (Hyprland-style binary space partitioning).

export class Leaf {
    constructor(win) {
        this.win = win;
        this.parent = null;
        this.box = null;
    }

    get isLeaf() {
        return true;
    }
}

export class Split {
    constructor(a, b) {
        this.a = a;
        this.b = b;
        a.parent = this;
        b.parent = this;
        this.parent = null;
        this.ratio = 0.5;
        // null = choose automatically from the box aspect ratio
        // (Hyprland preserve_split = false); 'h' or 'v' once the user
        // toggled the split explicitly.
        this.lockedDir = null;
        this.dir = 'h';
        this.box = null;
    }

    get isLeaf() {
        return false;
    }

    replaceChild(oldChild, newChild) {
        if (this.a === oldChild)
            this.a = newChild;
        else if (this.b === oldChild)
            this.b = newChild;
        newChild.parent = this;
    }
}

export class DwindleTree {
    constructor(workspace, monitor) {
        this.workspace = workspace;
        this.monitor = monitor;
        this.root = null;
        this.leaves = new Map();
        this.lastFocused = null;
    }

    get size() {
        return this.leaves.size;
    }

    has(win) {
        return this.leaves.has(win);
    }

    windows() {
        const out = [];
        const walk = n => {
            if (!n)
                return;
            if (n.isLeaf)
                out.push(n.win);
            else {
                walk(n.a);
                walk(n.b);
            }
        };
        walk(this.root);
        return out;
    }

    // Pick the leaf a new window should split.
    _pickTarget(preferred) {
        if (preferred && this.leaves.has(preferred))
            return this.leaves.get(preferred);
        if (this.lastFocused && this.leaves.has(this.lastFocused))
            return this.leaves.get(this.lastFocused);
        let best = null, bestArea = -1;
        for (const leaf of this.leaves.values()) {
            const area = leaf.box ? leaf.box.width * leaf.box.height : 0;
            if (area > bestArea) {
                best = leaf;
                bestArea = area;
            }
        }
        return best;
    }

    // first: true  -> new window goes to the left/top half of the target
    insert(win, {preferred = null, decideFirst = null} = {}) {
        if (this.leaves.has(win))
            return;
        const leaf = new Leaf(win);
        this.leaves.set(win, leaf);

        if (!this.root) {
            this.root = leaf;
            return;
        }

        const target = this._pickTarget(preferred) ?? this.root;
        const parent = target.parent;
        const first = decideFirst ? decideFirst(target) : false;
        const split = first ? new Split(leaf, target) : new Split(target, leaf);
        if (target.box)
            split.box = target.box;

        if (parent)
            parent.replaceChild(target, split);
        else
            this.root = split;
        split.parent = parent;
        leaf.box = target.box;
    }

    remove(win) {
        const leaf = this.leaves.get(win);
        if (!leaf)
            return;
        this.leaves.delete(win);
        if (this.lastFocused === win)
            this.lastFocused = null;

        const parent = leaf.parent;
        if (!parent) {
            this.root = null;
            return;
        }
        const sibling = parent.a === leaf ? parent.b : parent.a;
        const grand = parent.parent;
        if (grand)
            grand.replaceChild(parent, sibling);
        else {
            this.root = sibling;
            sibling.parent = null;
        }
    }

    leafOf(win) {
        return this.leaves.get(win) ?? null;
    }

    // Replace a window in place (used for swapping across trees).
    replaceWindow(oldWin, newWin) {
        const leaf = this.leaves.get(oldWin);
        if (!leaf)
            return;
        this.leaves.delete(oldWin);
        leaf.win = newWin;
        this.leaves.set(newWin, leaf);
        if (this.lastFocused === oldWin)
            this.lastFocused = newWin;
    }

    swap(w1, w2) {
        const l1 = this.leaves.get(w1), l2 = this.leaves.get(w2);
        if (!l1 || !l2)
            return;
        l1.win = w2;
        l2.win = w1;
        this.leaves.set(w1, l2);
        this.leaves.set(w2, l1);
    }

    toggleSplit(win) {
        const leaf = this.leaves.get(win);
        const split = leaf?.parent;
        if (!split)
            return false;
        split.lockedDir = split.dir === 'h' ? 'v' : 'h';
        return true;
    }

    balance() {
        const walk = n => {
            if (!n || n.isLeaf)
                return;
            n.ratio = 0.5;
            walk(n.a);
            walk(n.b);
        };
        walk(this.root);
    }

    // Compute layout boxes. `area` is the usable rectangle (already inset by
    // gaps_out), `gap` the full spacing between two neighbours.
    layout(area, gap, widthMultiplier = 1.0) {
        const result = new Map();
        const walk = (node, box) => {
            node.box = box;
            if (node.isLeaf) {
                result.set(node.win, box);
                return;
            }
            node.dir = node.lockedDir ??
                (box.width * widthMultiplier >= box.height ? 'h' : 'v');
            const r = Math.min(0.9, Math.max(0.1, node.ratio));
            if (node.dir === 'h') {
                const usable = Math.max(0, box.width - gap);
                const wa = Math.round(usable * r);
                walk(node.a, {x: box.x, y: box.y, width: wa, height: box.height});
                walk(node.b, {
                    x: box.x + wa + gap, y: box.y,
                    width: usable - wa, height: box.height,
                });
            } else {
                const usable = Math.max(0, box.height - gap);
                const ha = Math.round(usable * r);
                walk(node.a, {x: box.x, y: box.y, width: box.width, height: ha});
                walk(node.b, {
                    x: box.x, y: box.y + ha + gap,
                    width: box.width, height: usable - ha,
                });
            }
        };
        if (this.root)
            walk(this.root, area);
        return result;
    }

    // Adjust the split that controls the given edge of `win` so that the edge
    // lands on `pos` (stage coordinate). edge: 'left'|'right'|'top'|'bottom'.
    moveEdge(win, edge, pos, gap) {
        const leaf = this.leaves.get(win);
        if (!leaf)
            return false;
        const wantDir = edge === 'left' || edge === 'right' ? 'h' : 'v';
        const wantSide = edge === 'right' || edge === 'bottom' ? 'a' : 'b';
        let child = leaf, node = leaf.parent;
        while (node) {
            if (node.dir === wantDir && node[wantSide] === child && node.box) {
                const start = wantDir === 'h' ? node.box.x : node.box.y;
                const len = wantDir === 'h' ? node.box.width : node.box.height;
                const usable = len - gap;
                if (usable <= 0)
                    return false;
                // For side 'a' pos is a's far edge; for 'b' pos is b's near edge.
                const aLen = wantSide === 'a' ? pos - start : pos - gap - start;
                node.ratio = Math.min(0.9, Math.max(0.1, aLen / usable));
                return true;
            }
            child = node;
            node = node.parent;
        }
        return false;
    }

    // Grow/shrink the window by `delta` px along an axis (keyboard resize).
    resizeBy(win, axis, delta, gap) {
        const leaf = this.leaves.get(win);
        if (!leaf || !leaf.box)
            return false;
        const wantDir = axis === 'x' ? 'h' : 'v';
        let child = leaf, node = leaf.parent;
        while (node) {
            if (node.dir === wantDir && node.box) {
                const len = (wantDir === 'h' ? node.box.width : node.box.height) - gap;
                if (len <= 0)
                    return false;
                const d = delta / len;
                node.ratio += node.a === child ? d : -d;
                node.ratio = Math.min(0.9, Math.max(0.1, node.ratio));
                return true;
            }
            child = node;
            node = node.parent;
        }
        return false;
    }
}
