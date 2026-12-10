/**
 * Last-resort router for a line that still runs through a screen. Screens are hard obstacles; the search finds the cheapest
 * orthogonal path on a grid made of the lines just outside every screen and group box (the gaps between columns, rows and
 * groups) plus an outer ring around everything. Foreign group boxes cost extra to cross, a line may run left only outside
 * every group box, and the arrowhead keeps the direction of the route it replaces. Pure, no `figma` global.
 */
import { groupRectOf, groupsCrossed, screensCrossed, type GroupRect } from './route-avoid';
import type { Pt, Rect } from './route';

/** Distance a line keeps from a screen or box edge. */
export const CLEAR = 24;
/** How far outside everything the outer ring runs. */
export const RING = 120;
const BEND = 60;
const FOREIGN_GROUP = 12;
const LEFT = 1.5;
/** Most grid states the search may open before giving up. */
const MAX_STATES = 1_500_000;

type Dir = 0 | 1 | 2 | 3;
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

const dirOf = (a: Pt, b: Pt): Dir => (b.x > a.x ? 0 : b.y > a.y ? 1 : b.x < a.x ? 2 : 3);
const inside = (r: Rect, x: number, y: number): boolean => x > r.x + 1 && x < r.x + r.width - 1 && y > r.y + 1 && y < r.y + r.height - 1;

/** Sorted values, dropping any within 4 px of another; the `required` ones always stay. */
function uniqueSorted(values: number[], required: number[]): number[] {
    const out = [...required];
    for (const v of [...values].sort((a, b) => a - b)) {
        if (!out.some((o) => Math.abs(o - v) < 4)) out.push(v);
    }
    return [...new Set(out)].sort((a, b) => a - b);
}

class Heap {
    private keys: number[] = [];
    private vals: number[] = [];
    get size(): number {
        return this.keys.length;
    }
    push(key: number, val: number): void {
        let i = this.keys.length;
        this.keys.push(key);
        this.vals.push(val);
        while (i > 0) {
            const p = (i - 1) >> 1;
            if ((this.keys[p] as number) <= key) break;
            this.keys[i] = this.keys[p] as number;
            this.vals[i] = this.vals[p] as number;
            i = p;
        }
        this.keys[i] = key;
        this.vals[i] = val;
    }
    pop(): number {
        const top = this.vals[0] as number;
        const key = this.keys.pop() as number;
        const val = this.vals.pop() as number;
        const n = this.keys.length;
        if (n) {
            let i = 0;
            for (;;) {
                let c = 2 * i + 1;
                if (c >= n) break;
                if (c + 1 < n && (this.keys[c + 1] as number) < (this.keys[c] as number)) c++;
                if ((this.keys[c] as number) >= key) break;
                this.keys[i] = this.keys[c] as number;
                this.vals[i] = this.vals[c] as number;
                i = c;
            }
            this.keys[i] = key;
            this.vals[i] = val;
        }
        return top;
    }
}

export type ClearInput = {
    /** The route to repair, source dot first, arrowhead last. */
    points: readonly Pt[];
    source: Rect;
    target: Rect;
    /** Every screen on the board (the route's own two included; they are not obstacles). */
    screens: readonly Rect[];
    groups: readonly GroupRect[];
    /** Indexes in `groups` of the groups holding the source or the target: free to cross. */
    own: ReadonlySet<number>;
};

const same = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** The index of the first point not inside `r`, from `from` stepping by `step`. */
function pointOutside(points: readonly Pt[], r: Rect, from: number, step: 1 | -1): number {
    let i = from;
    while (i >= 0 && i < points.length && inside(r, (points[i] as Pt).x, (points[i] as Pt).y)) i += step;
    return Math.min(points.length - 1, Math.max(0, i));
}

/** Segments of `points` that run left strictly inside a group box. */
function leftRunsInBoxes(points: readonly Pt[], groupRects: readonly Rect[]): number {
    let n = 0;
    for (let i = 1; i < points.length; i++) {
        const a = points[i - 1] as Pt;
        const b = points[i] as Pt;
        if (b.x >= a.x || a.y !== b.y) continue;
        if (groupRects.some((g) => a.y > g.y + 1 && a.y < g.y + g.height - 1 && Math.min(a.x, b.x) < g.x + g.width - 1 && Math.max(a.x, b.x) > g.x + 1)) n++;
    }
    return n;
}

/** What is wrong with a line: screens it runs through (hard), foreign group boxes it crosses and leftward runs inside any box. */
export function routeViolations(points: readonly Pt[], input: Pick<ClearInput, 'source' | 'target' | 'screens' | 'groups' | 'own'>): { screens: number; groups: number; left: number } {
    return {
        screens: screensCrossed(points, input.screens, [input.source, input.target]),
        groups: input.groups.length ? groupsCrossed(points, input.groups, input.own) : 0,
        left: leftRunsInBoxes(points, input.groups.map(groupRectOf)),
    };
}

/**
 * Re-routes `points` around every screen but the route's own two. Keeps the part inside the source and the last segment into
 * the target, and replaces what lies between. Null when the route crosses no screen (group boxes and leftward runs are only weighed while repairing one), or when the search finds nothing better within its budget.
 */
export function routeClearOfScreens(input: ClearInput): Pt[] | null {
    const { points, source, target, screens, groups, own } = input;
    if (points.length < 2) return null;
    const except = [source, target];
    const before = routeViolations(points, input);
    if (before.screens === 0) return null;
    const obstacles = screens.filter((s) => !same(s, source) && !same(s, target));
    const groupRects = groups.map(groupRectOf);

    const startAt = Math.min(points.length - 2, pointOutside(points, source, 0, 1));
    const endAt = points.length - 1;
    const from = points[startAt] as Pt;
    const to = points[endAt] as Pt;
    const lead = startAt > 0 ? dirOf(points[startAt - 1] as Pt, from) : dirOf(from, points[startAt + 1] as Pt);
    const tail = dirOf(points[endAt - 1] as Pt, to);

    const bounds = [...obstacles, source, target, ...groupRects];
    const minX = Math.min(...bounds.map((r) => r.x)) - RING;
    const maxX = Math.max(...bounds.map((r) => r.x + r.width)) + RING;
    const minY = Math.min(...bounds.map((r) => r.y)) - RING;
    const maxY = Math.max(...bounds.map((r) => r.y + r.height)) + RING;
    const xs = uniqueSorted([minX, maxX, ...[...obstacles, ...groupRects].flatMap((r) => [r.x - CLEAR, r.x + r.width + CLEAR])], [from.x, to.x]);
    const ys = uniqueSorted([minY, maxY, ...[...obstacles, ...groupRects].flatMap((r) => [r.y - CLEAR, r.y + r.height + CLEAR])], [from.y, to.y]);
    const nx = xs.length;
    const ny = ys.length;
    const xi = (x: number): number => nearest(xs, x);
    const yi = (y: number): number => nearest(ys, y);
    if (nx * ny > MAX_STATES) return null;

    const rowScreens: Rect[][] = ys.map((y) => obstacles.filter((s) => y > s.y + 1 && y < s.y + s.height - 1));
    const colScreens: Rect[][] = xs.map((x) => obstacles.filter((s) => x > s.x + 1 && x < s.x + s.width - 1));
    const startNode = yi(from.y) * nx + xi(from.x);
    const goalNode = yi(to.y) * nx + xi(to.x);
    const state = (node: number, d: Dir): number => node * 4 + d;
    const g = new Float64Array(nx * ny * 4).fill(Infinity);
    const prev = new Int32Array(nx * ny * 4).fill(-1);
    const heap = new Heap();
    const goalX = xs[goalNode % nx] as number;
    const goalY = ys[Math.floor(goalNode / nx)] as number;
    const h = (node: number): number => Math.abs((xs[node % nx] as number) - goalX) + Math.abs((ys[Math.floor(node / nx)] as number) - goalY);
    const s0 = state(startNode, lead);
    g[s0] = 0;
    heap.push(h(startNode), s0);
    let opened = 0;
    let found = -1;
    while (heap.size) {
        const s = heap.pop();
        const node = s >> 2;
        const d = (s & 3) as Dir;
        const cost = g[s] as number;
        if (node === goalNode && d === tail) {
            found = s;
            break;
        }
        if (++opened > MAX_STATES) return null;
        const cx = node % nx;
        const cy = Math.floor(node / nx);
        for (const nd of [0, 1, 2, 3] as const) {
            if (nd === ((d + 2) % 4)) continue;
            const ax = cx + DX[nd];
            const ay = cy + DY[nd];
            if (ax < 0 || ay < 0 || ax >= nx || ay >= ny) continue;
            const x0 = xs[cx] as number;
            const y0 = ys[cy] as number;
            const x1 = xs[ax] as number;
            const y1 = ys[ay] as number;
            const len = Math.abs(x1 - x0) + Math.abs(y1 - y0);
            if (nd === 0 || nd === 2) {
                const lo = Math.min(x0, x1);
                const hi = Math.max(x0, x1);
                if ((rowScreens[cy] as Rect[]).some((r) => hi > r.x + 1 && lo < r.x + r.width - 1)) continue;
            } else {
                const lo = Math.min(y0, y1);
                const hi = Math.max(y0, y1);
                if ((colScreens[cx] as Rect[]).some((r) => hi > r.y + 1 && lo < r.y + r.height - 1)) continue;
            }
            const midX = (x0 + x1) / 2;
            const midY = (y0 + y1) / 2;
            let weight = 1;
            let inAny = false;
            for (let k = 0; k < groupRects.length; k++) {
                if (!inside(groupRects[k] as Rect, midX, midY)) continue;
                inAny = true;
                if (!own.has(k)) weight = Math.max(weight, FOREIGN_GROUP);
            }
            if (nd === 2) {
                if (inAny) continue;
                weight = Math.max(weight, LEFT);
            }
            const next = cost + len * weight + (nd === d ? 0 : BEND);
            const ns = state(ay * nx + ax, nd);
            if (next < (g[ns] as number)) {
                g[ns] = next;
                prev[ns] = s;
                heap.push(next + h(ay * nx + ax), ns);
            }
        }
    }
    if (found < 0) return null;
    const path: Pt[] = [];
    for (let s = found; s >= 0; s = prev[s] as number) {
        const node = s >> 2;
        path.push({ x: xs[node % nx] as number, y: ys[Math.floor(node / nx)] as number });
    }
    path.reverse();
    const merged: Pt[] = [];
    for (const p of [...points.slice(0, startAt), ...path]) {
        const last = merged[merged.length - 1];
        if (last && last.x === p.x && last.y === p.y) continue;
        merged.push(p);
    }
    const out = merged.filter((p, i) => {
        const a = merged[i - 1];
        const b = merged[i + 1];
        return !(a && b && ((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y)));
    });
    const after = routeViolations(out, input);
    const worse = after.screens > before.screens || (after.screens === before.screens && after.groups + after.left >= before.groups + before.left);
    return worse ? null : out;
}

function nearest(sorted: readonly number[], v: number): number {
    let lo = 0;
    let hi = sorted.length - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((sorted[mid] as number) < v) lo = mid + 1;
        else hi = mid;
    }
    if (lo > 0 && Math.abs((sorted[lo - 1] as number) - v) <= Math.abs((sorted[lo] as number) - v)) return lo - 1;
    return lo;
}
