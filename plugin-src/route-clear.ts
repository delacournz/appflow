/**
 * Last-resort router for a line that still runs through a screen or a foreign group box. Screens are hard obstacles; the
 * search finds the cheapest orthogonal path on a grid made of the lines just outside every screen and group box (the gaps
 * between columns, rows and groups) plus an outer ring around everything. Foreign group boxes cost a lot to cross, a line
 * may run left only outside every group box, and the arrowhead keeps the direction of the route it replaces. When that
 * leaves no path, the constraints are relaxed in steps (leftward runs inside a box, then the arrival direction) rather than
 * leave a line through a screen. The grid edges are tabulated once, so a failed search stays cheap, and the search is a
 * cooperative task that yields every few thousand states. Pure, no `figma` global.
 */
import { drain, stage, type Task } from './chunked';
import { groupRectOf, groupsCrossed, screensCrossed, type GroupRect } from './route-avoid';
import type { Pt, Rect } from './route';

/** Distance a line keeps from a screen or box edge. */
export const CLEAR = 24;
/** How far outside everything the outer ring runs. */
export const RING = 120;
const BEND = 60;
/** Per-px cost of running inside a foreign group box: crossing one is worth a long detour. */
const FOREIGN_GROUP = 40;
const LEFT = 1.5;
/** Per-px cost of a leftward run inside a group box, once the search may use one. */
const LEFT_IN_BOX = 6;
/** States between yields of the search. */
const CHUNK = 2048;
/** Most grid states the search may open before giving up. */
const MAX_STATES = 1_500_000;

type Dir = 0 | 1 | 2 | 3;
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

const dirOf = (a: Pt, b: Pt): Dir => (b.x > a.x ? 0 : b.y > a.y ? 1 : b.x < a.x ? 2 : 3);
const inside = (r: Rect, x: number, y: number): boolean => x > r.x + 1 && x < r.x + r.width - 1 && y > r.y + 1 && y < r.y + r.height - 1;

/** Sorted values, dropping any within 4 px of another; the `required` ones always stay. */
function uniqueSorted(values: number[], required: number[]): number[] {
    const out = new Set(required);
    let last = -Infinity;
    for (const v of [...values].sort((x, y) => x - y)) {
        if (v - last < 4 || required.some((o) => Math.abs(o - v) < 4)) continue;
        out.add(v);
        last = v;
    }
    return [...out].sort((x, y) => x - y);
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

/** One number for how bad a line is: screens first, then foreign boxes, then leftward runs inside boxes. */
const badness = (v: { screens: number; groups: number; left: number }): number => v.screens * 1_000_000 + v.groups * 1_000 + v.left;

/** What a search step may do beyond the strict rules. */
type Mode = { leftInBoxes: boolean; anyArrival: boolean };
/** Strict first; then leftward runs inside boxes; last, any arrival direction. A line never keeps running through a screen while one of these finds a way. */
const MODES: readonly Mode[] = [
    { leftInBoxes: false, anyArrival: false },
    { leftInBoxes: true, anyArrival: false },
    { leftInBoxes: true, anyArrival: true },
];

/** First index with `sorted[i] > v` (`strict`) or `>= v`. */
function firstFrom(sorted: readonly number[], v: number, strict: boolean): number {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        const x = sorted[mid] as number;
        if (strict ? x > v : x >= v) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

/** The grid's edges, tabulated once: which are blocked by a screen, which run inside a box, and what a foreign box makes them cost. */
type Grid = {
    xs: number[];
    ys: number[];
    /** Edge (cx,cy)-(cx+1,cy) is at `cy * (nx - 1) + cx`; edge (cx,cy)-(cx,cy+1) at `cy * nx + cx`. */
    hBlocked: Uint8Array;
    vBlocked: Uint8Array;
    hBox: Uint8Array;
    hCost: Float32Array;
    vCost: Float32Array;
};

function* tabulate(xs: number[], ys: number[], obstacles: readonly Rect[], groupRects: readonly Rect[], own: ReadonlySet<number>): Task<Grid> {
    const nx = xs.length;
    const ny = ys.length;
    const hBlocked = new Uint8Array((nx - 1) * ny);
    const vBlocked = new Uint8Array(nx * (ny - 1));
    const hBox = new Uint8Array((nx - 1) * ny);
    const hCost = new Float32Array((nx - 1) * ny).fill(1);
    const vCost = new Float32Array(nx * (ny - 1)).fill(1);
    let n = 0;
    for (const r of obstacles) {
        if (++n % 16 === 0) yield;
        const cy0 = firstFrom(ys, r.y + 1, true);
        const cy1 = firstFrom(ys, r.y + r.height - 1, false);
        const cx0 = Math.max(0, firstFrom(xs, r.x + 1, true) - 1);
        const cx1 = Math.min(nx - 2, firstFrom(xs, r.x + r.width - 1, false) - 1);
        for (let cy = cy0; cy < cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) hBlocked[cy * (nx - 1) + cx] = 1;
        const vx0 = firstFrom(xs, r.x + 1, true);
        const vx1 = firstFrom(xs, r.x + r.width - 1, false);
        const vy0 = Math.max(0, firstFrom(ys, r.y + 1, true) - 1);
        const vy1 = Math.min(ny - 2, firstFrom(ys, r.y + r.height - 1, false) - 1);
        for (let cy = vy0; cy <= vy1; cy++) for (let cx = vx0; cx < vx1; cx++) vBlocked[cy * nx + cx] = 1;
    }
    for (const [k, g] of groupRects.entries()) {
        yield;
        const foreign = !own.has(k);
        const cy0 = firstFrom(ys, g.y + 1, true);
        const cy1 = firstFrom(ys, g.y + g.height - 1, false);
        const cx0 = Math.max(0, firstFrom(xs, g.x + 1, true) - 1);
        const cx1 = Math.min(nx - 2, firstFrom(xs, g.x + g.width - 1, false));
        for (let cy = cy0; cy < cy1; cy++) {
            for (let cx = cx0; cx <= cx1; cx++) {
                const mid = ((xs[cx] as number) + (xs[cx + 1] as number)) / 2;
                if (!(mid > g.x + 1 && mid < g.x + g.width - 1)) continue;
                const at = cy * (nx - 1) + cx;
                hBox[at] = 1;
                if (foreign) hCost[at] = FOREIGN_GROUP;
            }
        }
        const vx0 = firstFrom(xs, g.x + 1, true);
        const vx1 = firstFrom(xs, g.x + g.width - 1, false);
        const vy0 = Math.max(0, firstFrom(ys, g.y + 1, true) - 1);
        const vy1 = Math.min(ny - 2, firstFrom(ys, g.y + g.height - 1, false));
        if (!foreign) continue;
        for (let cy = vy0; cy <= vy1; cy++) {
            const mid = ((ys[cy] as number) + (ys[cy + 1] as number)) / 2;
            if (!(mid > g.y + 1 && mid < g.y + g.height - 1)) continue;
            for (let cx = vx0; cx < vx1; cx++) vCost[cy * nx + cx] = FOREIGN_GROUP;
        }
    }
    return { xs, ys, hBlocked, vBlocked, hBox, hCost, vCost };
}

/**
 * Re-routes `points` around every screen but the route's own two. Keeps the part inside the source and the last segment into
 * the target, and replaces what lies between. Null when the route crosses no screen and no foreign group box, or when no search finds
 * a line that is better than the one it replaces (a line that crosses only group boxes is replaced only by one that crosses fewer).
 */
export function routeClearOfScreens(input: ClearInput): Pt[] | null {
    return drain(routeClearTask(input));
}

/** `routeClearOfScreens` as a cooperative task: it yields every `CHUNK` grid states. */
export function* routeClearTask(input: ClearInput): Task<Pt[] | null> {
    const { points, source, target, screens, groups, own } = input;
    if (points.length < 2) return null;
    const before = routeViolations(points, input);
    if (before.screens === 0 && before.groups === 0) return null;
    const obstacles = screens.filter((s) => !same(s, source) && !same(s, target));
    const groupRects = groups.map(groupRectOf);

    const startAt = Math.min(points.length - 2, pointOutside(points, source, 0, 1));
    const endAt = points.length - 1;
    const from = points[startAt] as Pt;
    const to = points[endAt] as Pt;
    const lead = startAt > 0 ? dirOf(points[startAt - 1] as Pt, from) : dirOf(from, points[startAt + 1] as Pt);
    const tail = dirOf(points[endAt - 1] as Pt, to);
    const exits = exitsOf(points[0] as Pt, source, obstacles);

    stage('clearSetup');
    const bounds = [...obstacles, source, target, ...groupRects];
    const minX = Math.min(...bounds.map((r) => r.x)) - RING;
    const maxX = Math.max(...bounds.map((r) => r.x + r.width)) + RING;
    const minY = Math.min(...bounds.map((r) => r.y)) - RING;
    const maxY = Math.max(...bounds.map((r) => r.y + r.height)) + RING;
    const xs = uniqueSorted([minX, maxX, ...[...obstacles, ...groupRects].flatMap((r) => [r.x - CLEAR, r.x + r.width + CLEAR])], [from.x, to.x, ...exits.map((e) => e.at.x)]);
    const ys = uniqueSorted([minY, maxY, ...[...obstacles, ...groupRects].flatMap((r) => [r.y - CLEAR, r.y + r.height + CLEAR])], [from.y, to.y, ...exits.map((e) => e.at.y)]);
    const nx = xs.length;
    const ny = ys.length;
    if (nx * ny > MAX_STATES) return null;
    yield;
    stage('clearTabulate');
    const grid = yield* tabulate(xs, ys, obstacles, groupRects, own);
    yield;

    const nodeOf = (p: Pt): number => nearest(ys, p.y) * nx + nearest(xs, p.x);
    const startNode = nodeOf(from);
    const goalNode = nodeOf(to);
    stage('clearReach');
    const starts: Start[] = [];
    const leadClear = screensCrossed(points.slice(0, startAt + 1), screens, [source, target]) === 0;
    if (leadClear && (yield* reachable(grid, nx, ny, startNode, goalNode))) starts.push({ node: startNode, lead, prefix: points.slice(0, startAt) });
    else {
        for (const e of exits) {
            const node = nodeOf(e.at);
            if (yield* reachable(grid, nx, ny, node, goalNode)) starts.push({ node, lead: e.lead, prefix: [points[0] as Pt] });
        }
    }
    if (!starts.length) return null;
    yield;
    const g = new Float64Array(nx * ny * 4);
    const prev = new Int32Array(nx * ny * 4);
    const goalX = xs[goalNode % nx] as number;
    const goalY = ys[Math.floor(goalNode / nx)] as number;
    const h = (node: number): number => Math.abs((xs[node % nx] as number) - goalX) + Math.abs((ys[Math.floor(node / nx)] as number) - goalY);

    function* search(mode: Mode): Task<Pt[] | null> {
        g.fill(Infinity);
        prev.fill(-1);
        const heap = new Heap();
        starts.forEach((st, i) => {
            const s0 = st.node * 4 + st.lead;
            g[s0] = i;
            heap.push(i + h(st.node), s0);
        });
        let opened = 0;
        let found = -1;
        while (heap.size) {
            const s = heap.pop();
            const node = s >> 2;
            const d = (s & 3) as Dir;
            const cost = g[s] as number;
            if (node === goalNode && (mode.anyArrival || d === tail)) {
                found = s;
                break;
            }
            if (++opened > MAX_STATES) return null;
            if (opened % CHUNK === 0) yield;
            const cx = node % nx;
            const cy = (node - cx) / nx;
            for (let nd: Dir = 0; nd < 4; nd = (nd + 1) as Dir) {
                if (nd === (d + 2) % 4) continue;
                const ax = cx + DX[nd];
                const ay = cy + DY[nd];
                if (ax < 0 || ay < 0 || ax >= nx || ay >= ny) continue;
                let edge: number;
                let weight: number;
                if (nd === 0 || nd === 2) {
                    edge = cy * (nx - 1) + (nd === 0 ? cx : cx - 1);
                    if (grid.hBlocked[edge]) continue;
                    weight = grid.hCost[edge] as number;
                    if (nd === 2) {
                        if (grid.hBox[edge]) {
                            if (!mode.leftInBoxes) continue;
                            weight = Math.max(weight, LEFT_IN_BOX);
                        } else weight = Math.max(weight, LEFT);
                    }
                } else {
                    edge = (nd === 1 ? cy : cy - 1) * nx + cx;
                    if (grid.vBlocked[edge]) continue;
                    weight = grid.vCost[edge] as number;
                }
                const len = Math.abs((xs[ax] as number) - (xs[cx] as number)) + Math.abs((ys[ay] as number) - (ys[cy] as number));
                const next = cost + len * weight + (nd === d ? 0 : BEND);
                const an = ay * nx + ax;
                const ns = an * 4 + nd;
                if (next < (g[ns] as number)) {
                    g[ns] = next;
                    prev[ns] = s;
                    heap.push(next + h(an), ns);
                }
            }
        }
        if (found < 0) return null;
        const path: Pt[] = [];
        let first = found;
        for (let s = found; s >= 0; s = prev[s] as number) {
            first = s;
            const node = s >> 2;
            path.push({ x: xs[node % nx] as number, y: ys[Math.floor(node / nx)] as number });
        }
        path.reverse();
        const merged: Pt[] = [];
        const start = starts.find((st) => st.node === first >> 2) as Start;
        for (const p of [...start.prefix, ...path]) {
            const last = merged[merged.length - 1];
            if (last && last.x === p.x && last.y === p.y) continue;
            merged.push(p);
        }
        return merged.filter((p, i) => {
            const a = merged[i - 1];
            const b = merged[i + 1];
            return !(a && b && ((a.x === p.x && p.x === b.x) || (a.y === p.y && p.y === b.y)));
        });
    }

    stage('clearSearch');
    for (const mode of MODES) {
        const out = yield* search(mode);
        if (!out || out.length < 2) continue;
        const after = routeViolations(out, input);
        const better = before.screens > 0 ? badness(after) < badness(before) : after.screens === 0 && after.groups < before.groups;
        if (better) return out;
    }
    return null;
}

type Start = { node: number; lead: Dir; prefix: Pt[] };

/**
 * Other places to leave the source from: just outside each side, in line with the source dot. A route whose first point
 * outside the source runs on through another screen (an arrow dragged down through the screen below) has no usable start
 * there, so the search begins at one of these instead.
 */
function exitsOf(dot: Pt, source: Rect, obstacles: readonly Rect[]): { at: Pt; lead: Dir }[] {
    if (!inside(source, dot.x, dot.y)) return [];
    const all: { at: Pt; lead: Dir }[] = [
        { at: { x: source.x + source.width + CLEAR, y: dot.y }, lead: 0 },
        { at: { x: dot.x, y: source.y + source.height + CLEAR }, lead: 1 },
        { at: { x: dot.x, y: source.y - CLEAR }, lead: 3 },
        { at: { x: source.x - CLEAR, y: dot.y }, lead: 2 },
    ];
    return all.filter((e) => !obstacles.some((o) => inside(o, e.at.x, e.at.y)));
}

/** Whether the goal can be reached from the start at all, ignoring directions and costs: only screens block. A walled-in target fails here in a flat sweep instead of three exhausted searches. */
function* reachable(grid: Grid, nx: number, ny: number, start: number, goal: number): Task<boolean> {
    if (start === goal) return true;
    const seen = new Uint8Array(nx * ny);
    const queue = new Int32Array(nx * ny);
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    seen[start] = 1;
    while (head < tail) {
        if ((head & 16383) === 16383) yield;
        const node = queue[head++] as number;
        const cx = node % nx;
        const cy = (node - cx) / nx;
        const visit = (to: number, blocked: number): boolean => {
            if (blocked || seen[to]) return false;
            seen[to] = 1;
            queue[tail++] = to;
            return to === goal;
        };
        if (cx + 1 < nx && visit(node + 1, grid.hBlocked[cy * (nx - 1) + cx] as number)) return true;
        if (cx > 0 && visit(node - 1, grid.hBlocked[cy * (nx - 1) + cx - 1] as number)) return true;
        if (cy + 1 < ny && visit(node + nx, grid.vBlocked[cy * nx + cx] as number)) return true;
        if (cy > 0 && visit(node - nx, grid.vBlocked[(cy - 1) * nx + cx] as number)) return true;
    }
    return false;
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
