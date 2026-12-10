/** Pure arrow planning: lanes, fans, label placement and group-stroke avoidance. No `figma` global, so it runs under bun test. */
import { drain, stage, type Task } from './chunked';
import { routeClearTask } from './route-clear';
import { boxEdges, crowdedRunLength, groupRectOf, groupsCrossed, laneConflicts, ownGroups, screensCrossed, sharedRunLength, titleHitCount, type Edge, type GroupRect, type StrokedBox } from './route-avoid';
import { SAME_TOLERANCE, type DrawnRoute } from './route-diff';
import { BACKWARDS_DROP, bandsFor, corridorCandidates, EDGE_MARGIN, FAN_EDGE, FORK_ROW, FORK_STEP, FORK_X0, LANE_STEP, assignLanes, clearOfLanes, fanIndex, gutterKey, routeArrow, relation, routeJoin, routeJoinViaCorridor, routeViaBand, routeViaCorridor, routeViaGap, TRUNK_GAP, triggerDot, type CorridorOptions, type Exit, type Pt, type Rect, type Route } from './route';

export type Endpoints = { source: Rect; target: Rect; trigger: Rect | null; triggerMissing: boolean; exit: Exit };
/** `warning` is set when a line could not be kept off a group title's text. */
export type Plan = { id: string; route: Route | null; error: string | null; warning?: string };
export type PlanConfig = {
    gutter: number;
    /** Per item (same order as `items`): the absolute x past which its label must not sit; see `RouteInput.labelLimitX`. */
    limits: readonly (number | undefined)[];
    /** Group boxes on the board. Lanes running alongside a stroke step to the next lane. Empty or absent leaves the plan unchanged. */
    boxes?: readonly StrokedBox[];
    /** Text rects of the group titles (`titleTextRect`). Straight vertical arrows shift sideways off them when they can. */
    titles?: readonly Rect[];
    /** Every screen on the board. A line that would pass through a screen other than its own ends detours through a row gap. */
    screens?: readonly Rect[];
    /** Space between a row's bottom and the next row's top (rowHeight - screenH); default 260. */
    rowGap?: number;
    /** Every group box with its title bar. A line may cross only the groups that hold its source or target; otherwise it runs through the gaps between groups. Empty or absent leaves the plan unchanged. */
    groups?: readonly GroupRect[];
};

/** Clear space kept between a vertical line and the end of a title's text. */
const TITLE_MARGIN = 8;

/** Builder lanes from here up mean "gutter lane hugging the target" (`NEAR_EDGE` from its left edge, then one step further each), for gap routes. */
const NEAR_LANE = 100;
const NEAR_EDGE = 24;

/** How many lane steps a conflicting lane may move before the original is kept. */
const MAX_NUDGE = 8;

type Routed = ReturnType<typeof routeArrow>;

/** Routes arrows in the order given, giving each its own lane when it shares a corridor with an earlier one. */
export function planRoutes(cfg: PlanConfig, items: { id: string; ends: Endpoints }[]): Plan[] {
    return drain(planRoutesTask(cfg, items));
}

/** `planRoutes` as a cooperative task: it yields between stages and inside the stages whose cost grows with the board (`chunked.ts`). */
export function* planRoutesTask(cfg: PlanConfig, items: { id: string; ends: Endpoints }[]): Task<Plan[]> {
    stage('setup');
    const { gutter, limits } = cfg;
    const edges: Edge[] = (cfg.boxes ?? []).flatMap(boxEdges);
    const groupList = cfg.groups ?? [];
    const grp: GroupCtx = groupList.length ? { groups: groupList, owns: items.map((it) => ownGroups(it.ends.source, it.ends.target, groupList)) } : NO_GROUPS;
    const withLimit = <T extends object>(i: number, input: T): T & { labelLimitX?: number } => {
        const labelLimitX = limits[i];
        return labelLimitX === undefined ? input : { ...input, labelLimitX };
    };
    const first = items.map((it, i) => routeArrow(withLimit(i, { ...it.ends, gutter, lane: 0 })));
    const fanGroupOf = new Map<string, string>();
    const fans = fanIndex(
        items.flatMap((it, i) => {
            const r = first[i] as Routed;
            if (!r.ok) return [];
            const s = it.ends.source;
            if (r.kind === 'elbow') {
                const group = `bottom:${s.x}:${s.y}`;
                fanGroupOf.set(it.id, group);
                return [{ id: it.id, group, targetY: it.ends.target.y + it.ends.target.height / 2 }];
            }
            if (r.kind !== 'trigger' && r.kind !== 'gutter') return [];
            const startY = (r.points[0] as Pt).y;
            const targetY = it.ends.target.y + it.ends.target.height / 2;
            if (targetY < startY) return [];
            const group = `${s.x}:${s.y}:${gutterKey(s, it.ends.target)}`;
            fanGroupOf.set(it.id, group);
            return [{ id: it.id, group, targetY }];
        }),
    );
    const lanes = assignLanes(
        items.map((it, i) => {
            const r = first[i] as Routed;
            const ys = r.ok ? r.points.map((p) => p.y) : [0];
            const shared = r.ok && r.kind !== 'straight' && r.kind !== 'elbow' && !fans.has(it.id);
            return { key: shared ? gutterKey(it.ends.source, it.ends.target) : `solo:${it.id}`, yMin: Math.min(...ys), yMax: Math.max(...ys) };
        }),
    );
    const shifts = new Map<string, number>();
    if (edges.length) {
        const byGroup = new Map<string, number[]>();
        items.forEach((it, i) => {
            const g = fanGroupOf.get(it.id);
            if (g && fans.has(it.id) && (first[i] as Routed).ok && ((first[i] as Extract<Routed, { ok: true }>).kind !== 'elbow')) byGroup.set(g, [...(byGroup.get(g) ?? []), i]);
        });
        for (const [g, idx] of byGroup) {
            for (let k = 0; k <= MAX_NUDGE; k++) {
                yield;
                const clean = idx.every((i) => {
                    const r = routeArrow(withLimit(i, { ...(items[i] as (typeof items)[number]).ends, gutter, lane: 0, fan: fans.get((items[i] as (typeof items)[number]).id), fanShift: k * LANE_STEP }));
                    return r.ok && !laneConflicts(r.points, edges);
                });
                if (clean) {
                    shifts.set(g, k * LANE_STEP);
                    break;
                }
            }
        }
    }
    const routes: Routed[] = items.map((it, i) => {
        const lane = lanes[i] as number;
        const fan = fans.get(it.id);
        if (fan) return routeArrow(withLimit(i, { ...it.ends, gutter, lane: 0, fan, fanShift: shifts.get(fanGroupOf.get(it.id) ?? '') ?? 0 }));
        return lane === 0 ? (first[i] as Routed) : routeArrow(withLimit(i, { ...it.ends, gutter, lane }));
    });
    if (edges.length) {
        const keys = items.map((it, i) => ((first[i] as Routed).ok && (first[i] as Extract<Routed, { ok: true }>).kind !== 'straight' && (first[i] as Extract<Routed, { ok: true }>).kind !== 'elbow' && !fans.has(it.id) ? gutterKey(it.ends.source, it.ends.target) : `solo:${it.id}`));
        const finalLane = [...lanes];
        const ranges = new WeakMap<Routed, [number, number]>();
        const yRange = (r: Routed): [number, number] => {
            if (!r.ok) return [0, 0];
            const hit = ranges.get(r);
            if (hit) return hit;
            let lo = Infinity;
            let hi = -Infinity;
            for (const p of r.points) {
                if (p.y < lo) lo = p.y;
                if (p.y > hi) hi = p.y;
            }
            const out: [number, number] = [lo, hi];
            ranges.set(r, out);
            return out;
        };
        for (const [i, it] of items.entries()) {
            yield;
            const r = routes[i] as Routed;
            if (!r.ok || fans.has(it.id) || !laneConflicts(r.points, edges)) continue;
            for (let k = 1; k <= MAX_NUDGE; k++) {
                const lane = (lanes[i] as number) + k;
                const cand = routeArrow(withLimit(i, { ...it.ends, gutter, lane }));
                if (!cand.ok || laneConflicts(cand.points, edges)) continue;
                const [lo, hi] = yRange(cand);
                const shared = !(keys[i]?.startsWith('solo:') ?? false);
                const taken = shared && items.some((_, j) => {
                    if (j === i || keys[j] !== keys[i]) return false;
                    const [a, b] = yRange(routes[j] as Routed);
                    return finalLane[j] === lane && a <= hi && lo <= b;
                });
                if (taken) continue;
                routes[i] = cand;
                finalLane[i] = lane;
                break;
            }
        }
    }
    stage('separateFans');
    yield* separateFans(routes, items, fans, fanGroupOf, shifts, edges, cfg.titles ?? [], grp, (i, extra) => routeArrow(withLimit(i, { ...(items[i] as (typeof items)[number]).ends, gutter, lane: 0, fan: fans.get((items[i] as (typeof items)[number]).id), fanShift: extra })));
    const edgeOf = (e: Endpoints) => `${e.source.x}:${e.source.y}:${gutterKey(e.source, e.target)}`;
    const fanLanes = new Map<string, number[]>();
    items.forEach((it, i) => {
        const r = routes[i] as Routed;
        if (r.ok && fans.has(it.id)) fanLanes.set(edgeOf(it.ends), [...(fanLanes.get(edgeOf(it.ends)) ?? []), (r.points[1] as Pt).x]);
    });
    const final: Routed[] = routes.map((r, i) => (r.ok && r.kind === 'straight' ? clearOfLanes(r, fanLanes.get(edgeOf((items[i] as (typeof items)[number]).ends)) ?? [], limits[i]) : r));
    const titles = cfg.titles ?? [];
    const builders: (((lane: number) => Routed) | null)[] = items.map((it, i) => {
        const r = final[i] as Routed;
        if (!r.ok || r.kind === 'straight' || fans.has(it.id)) return null;
        const around = r.kind === 'around' || r.kind === 'backwards';
        const { source, target, trigger } = it.ends;
        return (lane: number) => {
            if (lane < NEAR_LANE) return routeArrow(withLimit(i, { ...it.ends, gutter, lane }));
            if (!around) return { ok: false, error: 'no near-column lane' };
            return routeViaGap(source, target, trigger, gutter, 0, { laneX: target.x - NEAR_EDGE - (lane - NEAR_LANE) * LANE_STEP, kind: r.kind, backwards: r.backwards });
        };
    });
    yield;
    stage('joinTargets');
    yield* joinTargets(final, items, cfg.screens ?? [], cfg.rowGap ?? 260, titles, edges, builders, gutter, grp);
    stage('detourScreens');
    yield* detourAroundScreens(final, items, cfg.screens ?? [], cfg.rowGap ?? 260, titles, edges, builders, grp);
    stage('detourGroups');
    const groupWarnings = yield* detourAroundGroups(final, items, cfg.screens ?? [], cfg.rowGap ?? 260, titles, edges, builders, grp);
    stage('gapRuns');
    yield* clearGapRuns(final, items, cfg.screens ?? [], titles, edges, builders, gutter, grp);
    yield;
    stage('shiftTitles');
    const warnings = titles.length ? yield* shiftOffTitles(final, items, titles, gutter, edges, builders, grp) : new Map<number, string>();
    yield;
    stage('separateLines');
    yield* separateLines(final, builders, titles, edges, grp);
    yield;
    stage('forkStarts');
    yield* forkStarts(final, items, grp);
    yield;
    stage('repair');
    yield* repairCrossings(final, items, cfg.screens ?? [], grp);
    for (const [i, text] of groupWarnings) {
        const r = final[i] as Routed;
        if (r.ok && text.includes('flow group box') && groupsCrossed(r.points, grp.groups, grp.owns[i] as ReadonlySet<number>) === 0) groupWarnings.delete(i);
    }
    const screenWarnings = crossingWarnings(final, items, cfg.screens ?? [], groupWarnings);
    return items.map((it, i) => {
        const r = final[i] as Routed;
        if (!r.ok) return { id: it.id, route: null, error: r.error };
        const warning = [warnings.get(i), groupWarnings.get(i), screenWarnings.get(i)].filter((w): w is string => !!w).join('; ');
        return { id: it.id, route: { ...r, edge: it.ends.source.x + it.ends.source.width, bottomEdge: it.ends.source.y + it.ends.source.height }, error: null, ...(warning ? { warning } : {}) };
    });
}

/**
 * A screen is a hard obstacle: a line still running through one (or through a foreign group box) after every detour is re-routed by `routeClearTask`
 * (the gaps between columns, rows and groups, the outer ring when it must). Mutates `routes`; a line with no clear path stays and is warned about.
 */
function* repairCrossings(routes: Routed[], items: { id: string; ends: Endpoints }[], screens: readonly Rect[], grp: GroupCtx): Task<void> {
    if (!screens.length) return;
    for (const [i, r] of routes.entries()) {
        if (!r.ok) continue;
        const { source, target } = (items[i] as (typeof items)[number]).ends;
        const points = yield* routeClearTask({ points: r.points, source, target, screens, groups: grp.groups, own: grp.owns[i] ?? new Set<number>() });
        if (points) routes[i] = withPoints(r, points);
        yield;
    }
}

/** A warning for every final line that still runs through a screen other than its own two, unless one is already recorded. */
function crossingWarnings(routes: readonly Routed[], items: { id: string; ends: Endpoints }[], screens: readonly Rect[], already: ReadonlyMap<number, string>): Map<number, string> {
    const out = new Map<number, string>();
    if (!screens.length) return out;
    routes.forEach((r, i) => {
        if (!r.ok || already.get(i)?.includes('crosses a screen')) return;
        const { source, target } = (items[i] as (typeof items)[number]).ends;
        if (screensCrossed(r.points, screens, [source, target]) > 0) out.set(i, 'line crosses a screen and no route avoids it');
    });
    return out;
}

/**
 * Arrows that leave one dot for different targets would share their first horizontal run and their labels would sit side
 * by side on one line. Each of them instead keeps a short stub from the dot, turns to a row of its own (rows `FORK_ROW`
 * apart, above the centre for arrows that then go up, below it for arrows that go down) and runs along that row to its
 * lane. Within a side the arrow whose lane is furthest out takes the outermost row and turns first, so no branch crosses
 * another. A straight arrow keeps the centre row. Labels go on the branch row (`lead`). Mutates `routes`.
 */
function* forkStarts(routes: Routed[], items: { id: string; ends: Endpoints }[], grp: GroupCtx): Task<void> {
    const groups = new Map<string, number[]>();
    routes.forEach((r, i) => {
        if (!r.ok) return;
        const p0 = r.points[0] as Pt;
        const key = `${p0.x}:${p0.y}`;
        groups.set(key, [...(groups.get(key) ?? []), i]);
    });
    for (const idx of groups.values()) {
        yield;
        const members = idx.filter((i) => {
            const r = routes[i] as Routed;
            const t = (items[i] as (typeof items)[number]).ends.target;
            return r.ok && idx.some((j) => j !== i && (items[j] as (typeof items)[number]).ends.target !== t);
        });
        if (members.length < 2) continue;
        const forkable = (i: number): { dir: 1 | -1; laneX: number } | null => {
            const r = routes[i] as Routed;
            if (!r.ok || r.points.length < 4) return null;
            const [p0, p1, p2] = r.points as [Pt, Pt, Pt];
            if (p1.y !== p0.y || p1.x <= p0.x || p2.x !== p1.x || p2.y === p1.y) return null;
            return { dir: p2.y > p1.y ? 1 : -1, laneX: p1.x };
        };
        const straight = members.some((i) => (routes[i] as Routed).ok && (routes[i] as Extract<Routed, { ok: true }>).points.length === 2);
        const sides = { 1: [] as number[], '-1': [] as number[] };
        for (const i of members) {
            const f = forkable(i);
            if (f) sides[f.dir === 1 ? 1 : '-1'].push(i);
        }
        const both = sides[1].length > 0 && sides['-1'].length > 0;
        for (const dir of [1, -1] as const) {
            const list = [...sides[dir === 1 ? 1 : '-1']].sort((a, b) => (forkable(b)?.laneX ?? 0) - (forkable(a)?.laneX ?? 0));
            list.forEach((i, rank) => {
                const r = routes[i] as Extract<Routed, { ok: true }>;
                const [p0, p1, p2] = r.points as [Pt, Pt, Pt];
                const row = straight ? FORK_ROW * (rank + 1) : both ? FORK_ROW / 2 + FORK_ROW * rank : FORK_ROW * rank;
                if (row === 0) return;
                const y = p0.y + dir * row;
                const fx = right((items[i] as (typeof items)[number]).ends.source) + FORK_X0 + FORK_STEP * (list.length - 1 - rank);
                if ((p2.y - y) * dir < EDGE_MARGIN || p1.x - fx < EDGE_MARGIN) return;
                const points: Pt[] = [p0, { x: fx, y: p0.y }, { x: fx, y }, { x: p1.x, y }, ...r.points.slice(2)];
                if (grp.groups.length && groupsCrossed(points, grp.groups, grp.owns[i] as ReadonlySet<number>) > groupsCrossed(r.points, grp.groups, grp.owns[i] as ReadonlySet<number>)) return;
                routes[i] = { ...r, points, labelAnchor: { x: (fx + p1.x) / 2, y }, lead: 2, ...(r.trunkFrom !== undefined ? { trunkFrom: r.trunkFrom + 2 } : {}) };
            });
        }
        forkBottomStarts(routes, items, members, grp);
    }
}

/**
 * Bottom-exit arrows that leave one dot (a drop, then a run along the row gap, then a lane) would share both the drop and
 * the run. The arrow whose lane is furthest out keeps the dot and the top row. Each one further in moves its dot
 * `LANE_STEP` away from the turn and its run `FORK_ROW` lower, so the branches nest without crossing. Every forked
 * arrow puts its label on its own run, so the labels sit a row apart. A move that would leave the source's bottom edge,
 * reach the lane's next turn, or cross more groups is skipped. Mutates `routes`.
 */
function forkBottomStarts(routes: Routed[], items: { id: string; ends: Endpoints }[], members: readonly number[], grp: GroupCtx): void {
    const drop = (i: number): { dir: 1 | -1; reach: number } | null => {
        const r = routes[i] as Routed;
        if (!r.ok || r.points.length < 4) return null;
        const [p0, p1, p2, p3] = r.points as [Pt, Pt, Pt, Pt];
        if (p1.x !== p0.x || p1.y <= p0.y || p2.y !== p1.y || p2.x === p1.x || p3.x !== p2.x || p3.y <= p2.y) return null;
        return { dir: p2.x < p1.x ? -1 : 1, reach: Math.abs(p2.x - p1.x) };
    };
    for (const dir of [-1, 1] as const) {
        const list = members.filter((i) => drop(i)?.dir === dir).sort((a, b) => (drop(b)?.reach ?? 0) - (drop(a)?.reach ?? 0));
        if (list.length < 2) continue;
        list.forEach((i, rank) => {
            const r = routes[i] as Extract<Routed, { ok: true }>;
            if (rank === 0) {
                const [, q1, q2] = r.points as [Pt, Pt, Pt];
                routes[i] = { ...r, labelAnchor: { x: (q1.x + q2.x) / 2, y: q1.y } };
                return;
            }
            const { source } = (items[i] as (typeof items)[number]).ends;
            const [p0, p1, p2, p3] = r.points as [Pt, Pt, Pt, Pt];
            const x = p0.x - dir * LANE_STEP * rank;
            const y = p1.y + FORK_ROW * rank;
            if (x < source.x + EDGE_MARGIN || x > right(source) - EDGE_MARGIN || p3.y - y < EDGE_MARGIN) return;
            const points: Pt[] = [{ x, y: p0.y }, { x, y }, { x: p2.x, y }, ...r.points.slice(3)];
            const own = grp.owns[i] as ReadonlySet<number>;
            if (grp.groups.length && groupsCrossed(points, grp.groups, own) > groupsCrossed(r.points, grp.groups, own)) return;
            routes[i] = { ...r, points, dot: { ...r.dot, x }, labelAnchor: { x: (x + p2.x) / 2, y } };
        });
    }
}

const right = (r: Rect) => r.x + r.width;

const overlap1d = (a0: number, a1: number, b0: number, b1: number) => Math.min(a1, b1) - Math.max(a0, b0) > 0;

/** The single vertical leg of a straight 'below'/'above' route, or null. */
function verticalLeg(r: Routed): { x: number; y0: number; y1: number } | null {
    if (!r.ok || (r.kind !== 'below' && r.kind !== 'above')) return null;
    const [a, b] = r.points as [Pt, Pt];
    return { x: a.x, y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
}

/**
 * Moves each straight vertical arrow whose line runs through a title's text to the nearest x just outside it, within
 * the x range both screens allow and at least a lane step from other vertical lines that share its y range. When no x
 * qualifies the line stays and a warning is recorded for its index. Mutates `routes`.
 */
function* shiftOffTitles(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    titles: readonly Rect[],
    gutter: number,
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    grp: GroupCtx,
): Task<Map<number, string>> {
    const warnings = new Map<number, string>();
    const crossings = (i: number, pts: readonly Pt[]): number => (grp.groups.length ? groupsCrossed(pts, grp.groups, grp.owns[i] as ReadonlySet<number>) : 0);
    const crosses = (x: number, y0: number, y1: number, t: Rect) => x > t.x - TITLE_MARGIN && x < t.x + t.width + TITLE_MARGIN && overlap1d(y0, y1, t.y, t.y + t.height);
    next: for (const [i, r] of routes.entries()) {
        yield;
        const leg = verticalLeg(r);
        if (!leg || !r.ok) continue;
        if (!titles.some((t) => crosses(leg.x, leg.y0, leg.y1, t))) continue;
        const { source, target, trigger } = (items[i] as (typeof items)[number]).ends;
        const lo = Math.max(source.x, target.x) + EDGE_MARGIN;
        const hi = Math.min(source.x + source.width, target.x + target.width) - EDGE_MARGIN;
        const free = (x: number) =>
            x >= lo && x <= hi && !titles.some((t) => crosses(x, leg.y0, leg.y1, t)) && !routes.some((o, j) => {
                const ol = j === i ? null : verticalLeg(o);
                return !!ol && overlap1d(leg.y0, leg.y1, ol.y0, ol.y1) && Math.abs(ol.x - x) < LANE_STEP;
            });
        const cands = titles.flatMap((t) => [t.x - TITLE_MARGIN, t.x + t.width + TITLE_MARGIN]).filter((x) => free(x) && crossings(i, r.points.map((p) => ({ ...p, x }))) <= crossings(i, r.points));
        if (!cands.length) {
            // No x inside both screens works: leave the source's bottom, run along the row gap into the left gutter and enter the target's left edge.
            for (let k = 0; k <= MAX_NUDGE; k++) {
                const dx = k === 0 ? 0 : (k % 2 === 1 ? 1 : -1) * Math.ceil(k / 2) * LANE_STEP;
                const side = routeViaGap(source, target, trigger, gutter, 0, { dx });
                if (side.ok && titleHitCount(side.points, titles) === 0 && !laneConflicts(side.points, edges) && crossings(i, side.points) <= crossings(i, r.points)) {
                    routes[i] = side;
                    builders[i] = (lane) => routeViaGap(source, target, trigger, gutter, lane, { dx });
                    continue next;
                }
            }
            warnings.set(i, `line crosses a group title's text and no lane within both screens avoids it`);
            continue;
        }
        const x = cands.reduce((best, c) => (Math.abs(c - leg.x) < Math.abs(best - leg.x) ? c : best));
        routes[i] = { ...r, points: r.points.map((p) => ({ ...p, x })), dot: { ...r.dot, x }, labelAnchor: { ...r.labelAnchor, x } };
    }
    return warnings;
}

/**
 * Last pass over every route: a line that shares a collinear stretch with another arrow (`lines-overlap`), runs through
 * a title's text, or runs along a group stroke tries the next lanes of its own builder and keeps the cheapest. Lines
 * that cannot move (straight, fanned, title-shifted) stay; the arrow they collide with moves instead. Mutates `routes`.
 */
function* separateLines(routes: Routed[], builders: (((lane: number) => Routed) | null)[], titles: readonly Rect[], edges: readonly Edge[], grp: GroupCtx): Task<void> {
    const cost = (i: number, pts: readonly Pt[]): number => lineCost(pts, { screens: [], except: [], titles, edges, ...groupTerms(grp, i) }, othersOf(routes, i));
    for (let pass = 0; pass < 3; pass++) {
        let moved = false;
        for (const [i, r] of routes.entries()) {
            yield;
            const build = builders[i];
            if (!r.ok || !build) continue;
            const current = cost(i, r.points);
            if (current < 1) continue;
            let best: { route: Routed; c: number } | null = null;
            for (const lane of [...Array.from({ length: MAX_NUDGE + 1 }, (_, n) => n), ...Array.from({ length: 5 }, (_, n) => NEAR_LANE + n)]) {
                const cand = build(lane);
                if (!cand.ok) continue;
                const c = cost(i, cand.points);
                if (c < current && (!best || c < best.c)) best = { route: cand, c };
                if (best && best.c < 1) break;
            }
            if (best) {
                routes[i] = best.route;
                moved = true;
            }
        }
        if (!moved) break;
    }
}

/**
 * Fan lanes of two different sources in one gutter start at the same x and would share a vertical line wherever their
 * y ranges overlap. Each fan group, the one reaching the shallowest target first so the deepest ends outermost (no crossings), moves out by whole lane steps (all its arrows together, so the
 * fan keeps its order) until no line of it shares a collinear stretch with another arrow, runs through a title or
 * along a group stroke. Mutates `routes`.
 */
function* separateFans(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    fans: ReadonlyMap<string, unknown>,
    fanGroupOf: ReadonlyMap<string, string>,
    shifts: ReadonlyMap<string, number>,
    edges: readonly Edge[],
    titles: readonly Rect[],
    grp: GroupCtx,
    reroute: (i: number, fanShift: number) => Routed,
): Task<void> {
    const groups = new Map<string, number[]>();
    items.forEach((it, i) => {
        const g = fanGroupOf.get(it.id);
        const r = routes[i] as Routed;
        if (g && fans.has(it.id) && r.ok && r.kind !== 'elbow') groups.set(g, [...(groups.get(g) ?? []), i]);
    });
    const deepest = (idx: number[]) => Math.max(...idx.map((i) => (items[i] as (typeof items)[number]).ends.target.y));
    const pending = new Set([...groups.values()].flat());
    const ordered = [...groups].sort((a, b) => deepest(a[1]) - deepest(b[1]));
    for (const [g, idx] of ordered) {
        const members = new Set(idx);
        for (const i of idx) pending.delete(i);
        const outside = routes.flatMap((o, j): CostOther[] => (members.has(j) || pending.has(j) ? [] : [{ route: o }]));
        const costOf = (rs: Routed[]): number => rs.reduce((sum, r, n) => sum + (r.ok ? lineCost(r.points, { screens: [], except: [], titles, edges, ...groupTerms(grp, idx[n] as number) }, outside) : 0), 0);
        const base = shifts.get(g) ?? 0;
        let best: { rs: Routed[]; c: number } | null = null;
        for (let k = 0; k <= MAX_NUDGE; k++) {
            yield;
            const rs = idx.map((i) => reroute(i, base + k * LANE_STEP));
            const c = costOf(rs);
            if (!best || c < best.c) best = { rs, c };
            if (c < 1) break;
        }
        if (best) idx.forEach((i, n) => (routes[i] = (best as { rs: Routed[] }).rs[n] as Routed));
    }
}

const SCREEN_COST = 10_000;
/** A crossed foreign group costs exactly as much as a crossed screen: neither should ever happen. */
const GROUP_COST = SCREEN_COST;

/** The group boxes of the board and, per item, the groups its arrow may cross (those holding its source or target). */
type GroupCtx = { groups: readonly GroupRect[]; owns: readonly ReadonlySet<number>[] };
const NO_GROUPS: GroupCtx = { groups: [], owns: [] };
const groupTerms = (grp: GroupCtx, i: number): { groups: readonly GroupRect[]; own: ReadonlySet<number> } => ({ groups: grp.groups, own: grp.owns[i] ?? new Set<number>() });

/** What a planner pass weighs a candidate line against; see `lineCost`. `groups` and `own` are optional: without them no group term is added. */
type CostTerms = { screens: readonly Rect[]; except: readonly Rect[]; titles: readonly Rect[]; edges: readonly Edge[]; groups?: readonly GroupRect[]; own?: ReadonlySet<number> };
type CostOther = { route: Routed; ignore?: { v?: number; h?: number } };

type Bounds = { x0: number; y0: number; x1: number; y1: number };
const boundsCache = new WeakMap<readonly Pt[], Bounds>();

/** The bounding box of a polyline, cached per array (route points are never mutated once built). */
function boundsOf(points: readonly Pt[]): Bounds {
    const hit = boundsCache.get(points);
    if (hit) return hit;
    const b: Bounds = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
    for (const p of points) {
        if (p.x < b.x0) b.x0 = p.x;
        if (p.x > b.x1) b.x1 = p.x;
        if (p.y < b.y0) b.y0 = p.y;
        if (p.y > b.y1) b.y1 = p.y;
    }
    boundsCache.set(points, b);
    return b;
}

/** Whether two boxes come within `gap` of each other. Lines further apart than that can neither share a run nor crowd one. */
const near = (a: Bounds, b: Bounds, gap: number): boolean => !(b.x1 + gap < a.x0 || a.x1 + gap < b.x0 || b.y1 + gap < a.y0 || a.y1 + gap < b.y0);

/**
 * The one cost every planner pass scores a candidate line `pts` with, highest weight first: a screen crossed (other than
 * `except`) or a foreign group crossed (equal weight), a shared collinear run with another line, a title hit, a lane along a group stroke, crowding. `others` are the
 * lines it is weighed against; `ignore` leaves out a deliberately merged trunk and final run.
 */
function lineCost(pts: readonly Pt[], terms: CostTerms, others: Iterable<CostOther>): number {
    let c = SCREEN_COST * screensCrossed(pts, terms.screens, terms.except) + 100 * titleHitCount(pts, terms.titles) + (terms.edges.length && laneConflicts(pts, terms.edges) ? 50 : 0);
    if (terms.groups?.length) c += GROUP_COST * groupsCrossed(pts, terms.groups, terms.own ?? new Set<number>());
    const mine = boundsOf(pts);
    for (const { route: o, ignore } of others) {
        if (!o.ok || !near(mine, boundsOf(o.points), LANE_STEP)) continue;
        if (sharedRunLength(pts, o.points, ignore ?? {}) > 1) c += 1000;
        else if (crowdedRunLength(pts, o.points, LANE_STEP) > 0) c += 0.5;
    }
    return c;
}

/** Every route except index `i`, as cost partners. */
function* othersOf(routes: readonly Routed[], i: number): Iterable<CostOther> {
    for (let j = 0; j < routes.length; j++) if (j !== i) yield { route: routes[j] as Routed };
}

/** Heights (above the target's row first, then below) a detour band may run at, nearest first, inside the row gaps around `target`. */
function detourBands(target: Rect, rowGap: number): number[] {
    const bands: number[] = [];
    for (let k = 0; k <= 8; k++) bands.push(target.y - 72 - 32 - k * LANE_STEP);
    for (let k = 0; k <= 8; k++) bands.push(target.y + target.height + 24 + k * LANE_STEP);
    const lo = target.y - rowGap + 8;
    const hi = target.y + target.height + rowGap - 8;
    return bands.filter((y) => y >= lo && y <= hi);
}

/**
 * A line that passes through a screen other than its source and target (a straight run across occupied cells, or a long
 * final leg along a row) is redrawn through a row gap: out of the source's right edge, into a band above or below the
 * target's row that no screen occupies, along it, and into the target's left edge. The band is the nearest height
 * that keeps clear of screens, other lines, titles and strokes. Replaces the route and its lane builder; mutates `routes`.
 */
function* detourAroundScreens(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    screens: readonly Rect[],
    rowGap: number,
    titles: readonly Rect[],
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    grp: GroupCtx,
): Task<void> {
    if (!screens.length) return;
    for (const [i, r] of routes.entries()) {
        yield;
        if (!r.ok) continue;
        const { source, target, trigger } = (items[i] as (typeof items)[number]).ends;
        if (target.x < source.x + source.width) continue;
        if (screensCrossed(r.points, screens, [source, target]) === 0) continue;
        const terms: CostTerms = { screens, except: [source, target], titles, edges, ...groupTerms(grp, i) };
        const cost = (pts: readonly Pt[]): number => lineCost(pts, terms, othersOf(routes, i));
        const bands = detourBands(target, rowGap);
        let best: { route: Routed; c: number; y: number; lane: number } | null = null;
        for (let lane = 0; lane <= 4 && (!best || best.c >= 1); lane++) {
            for (const y of bands) {
                yield;
                const cand = routeViaBand(source, target, trigger, y, lane);
                const c = cost(cand.points);
                if (!best || c < best.c) best = { route: cand, c, y, lane };
            }
        }
        const chosen = best as { route: Routed; c: number; y: number; lane: number } | null;
        if (!chosen || chosen.c >= cost(r.points)) continue;
        routes[i] = chosen.route;
        builders[i] = (lane) => routeViaBand(source, target, trigger, chosen.y, lane);
    }
}

/** Candidate corridors built and scored in full per lane and phase: the planner's cap on the search (8 bands x 8 drops). */
const CORRIDOR_POOL = 64;
/** Lead-in lanes tried: the lane moves the first vertical leg `LANE_STEP` further from the source. */
const CORRIDOR_LANES = 5;
/** Most candidates scored in full for one arrow over all lanes, entry variants and phases. */
const CORRIDOR_BUDGET = 192;

type CorridorSearch = {
    source: Rect;
    target: Rect;
    trigger: Rect | null;
    groups: readonly GroupRect[];
    own: ReadonlySet<number>;
    screens: readonly Rect[];
    rowGap: number;
    /** Full cost of a candidate line (screens, groups, titles, strokes, other lines). */
    score: (pts: readonly Pt[]) => number;
    build: (opts: CorridorOptions) => Route;
    /** `only`: every candidate leaves the drop at an entry band and runs to `x` (a merged trunk) before turning to the target. Otherwise entry bands are tried after the plain corridors. `x` defaults to the gutter in front of the target. */
    entry?: { x: number; only: boolean };
    /** Drops must lie strictly left of this x (default: the target's left edge). */
    maxDrop?: number;
    /** Stroke lines of every group box; a refined corridor never runs along one (`laneConflicts`). */
    edges: readonly Edge[];
};
type CorridorPick = { route: Route; c: number; opts: CorridorOptions };

const sameRect = (a: Rect, b: Rect): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** True when the values never run against `dir` (+1 rising, -1 falling). */
const monotone = (ys: readonly number[], dir: number): boolean => ys.slice(1).every((y, k) => (y - (ys[k] as number)) * dir >= 0);

/** The raw corner points `routeViaCorridor` builds (before zero-length legs are dropped), for cheap crossing counts. */
const cornersOf = (start: Pt, x1: number, ey: number, targetX: number, o: CorridorOptions): Pt[] => [
    start,
    { x: x1, y: start.y },
    { x: x1, y: o.bandY },
    { x: o.dropX, y: o.bandY },
    ...(o.entryBandY === undefined || o.entryX === undefined ? [] : [{ x: o.dropX, y: o.entryBandY }, { x: o.entryX, y: o.entryBandY }, { x: o.entryX, y: ey }]),
    { x: o.dropX, y: ey },
    { x: targetX, y: ey },
];

/**
 * Searches lanes 0..4 x bands x drops x (no entry band, then each entry band) for the corridor that costs least.
 * Candidates that cross no foreign group are found with cheap geometry only (how far each band runs before a group blocks
 * it, then the drop and the entry leg); the `CORRIDOR_POOL` nearest the straight-line midpoint are built and scored in full.
 * Monotone candidates (no run against the arrow's overall direction) are tried over every lane first; the rest only when
 * none of them costs under 1. When no corridor at all avoids the groups, the nearest 8 bands x 8 drops are counted on lane 0
 * and the cheapest of the least-crossing ones is returned. Null when nothing could be built.
 */
function* searchCorridors(q: CorridorSearch): Task<CorridorPick | null> {
    const { source, target, trigger, groups, own } = q;
    const rects = groups.map(groupRectOf);
    const foreign = rects.filter((_, i) => !own.has(i));
    const cand = corridorCandidates(source, target, rects, q.rowGap);
    const start = trigger ? triggerDot(trigger, source) : { x: source.x + source.width, y: source.y + source.height / 2 };
    const ey = Math.min(Math.max(target.y + target.height / 2, target.y + EDGE_MARGIN), target.y + target.height - EDGE_MARGIN);
    const dir = ey >= start.y ? 1 : -1;
    const midX = (source.x + source.width + target.x) / 2;
    const midY = (start.y + ey) / 2;
    const maxDrop = q.maxDrop ?? target.x;
    const entryX = q.entry?.x ?? target.x - FAN_EDGE;
    const nearest = (xs: readonly number[], to: number, n: number): number[] => [...xs].sort((a, b) => Math.abs(a - to) - Math.abs(b - to)).slice(0, n);
    /** The furthest x a line may run right along height `y` from `fromX` before it enters a foreign group. */
    const reach = (y: number, fromX: number): number => foreign.reduce((lim, r) => (y > r.y + 1 && y < r.y + r.height - 1 && r.x + r.width - 1 > fromX ? Math.min(lim, r.x + 1) : lim), Infinity);
    const found: { best: CorridorPick | null; scored: number } = { best: null, scored: 0 };
    const consider = function* (rows: readonly { opts: CorridorOptions; d: number }[]): Task<void> {
        for (const row of [...rows].sort((a, b) => a.d - b.d).slice(0, CORRIDOR_POOL)) {
            yield;
            const route = q.build(row.opts);
            const c = q.score(route.points);
            found.scored++;
            if (!found.best || c < found.best.c) found.best = { route, c, opts: row.opts };
            if (found.best.c < 1) return;
        }
    };
    /** The least drop x whose entry leg along height `y` (from the drop to `entryX`) passes no screen but the source or target. */
    const entryFrom = new Map<number, number>();
    const clearFrom = (y: number): number => {
        const known = entryFrom.get(y);
        if (known !== undefined) return known;
        let from = -Infinity;
        for (const r of q.screens) {
            if (sameRect(r, source) || sameRect(r, target)) continue;
            if (y > r.y + 1 && y < r.y + r.height - 1 && r.x + 1 < entryX) from = Math.max(from, r.x + r.width - 1);
        }
        entryFrom.set(y, from);
        return from;
    };
    const entryTail = new Map<number, boolean>();
    const entryClear = (entryBandY: number): boolean => {
        const known = entryTail.get(entryBandY);
        if (known !== undefined) return known;
        const clear = groupsCrossed([{ x: entryX, y: entryBandY }, { x: entryX, y: ey }, { x: target.x, y: ey }], groups, own) === 0;
        entryTail.set(entryBandY, clear);
        return clear;
    };
    for (const upright of [true, false]) {
        for (let lane = 0; lane < CORRIDOR_LANES && (!found.best || found.best.c >= 1) && found.scored < CORRIDOR_BUDGET; lane++) {
            const x1 = source.x + source.width + FAN_EDGE + lane * LANE_STEP;
            const entries: (number | undefined)[][] = q.entry?.only ? [cand.entryBands.filter(entryClear)] : [[undefined], cand.entryBands.filter(entryClear)];
            for (const entryBands of entries) {
                if ((found.best && found.best.c < 1) || found.scored >= CORRIDOR_BUDGET) break;
                const rows: { opts: CorridorOptions; d: number }[] = [];
                let built = 0;
                for (const bandY of cand.bands) {
                    yield;
                    if (groupsCrossed([start, { x: x1, y: start.y }, { x: x1, y: bandY }], groups, own) > 0) continue;
                    const limit = reach(bandY, x1);
                    for (const dropX of cand.drops) {
                        if (dropX <= x1 || dropX >= maxDrop || dropX > limit) continue;
                        if (++built % 64 === 0) yield;
                        for (const entryBandY of entryBands) {
                            if (entryBandY !== undefined && (dropX >= entryX || dropX < clearFrom(entryBandY))) continue;
                            const ys = entryBandY === undefined ? [start.y, bandY, ey] : [start.y, bandY, entryBandY, ey];
                            if (monotone(ys, dir) !== upright) continue;
                            const opts: CorridorOptions = entryBandY === undefined ? { bandY, dropX, lane } : { bandY, dropX, lane, entryBandY, entryX };
                            const tail = entryBandY === undefined ? cornersOf(start, x1, ey, target.x, opts).slice(3) : [{ x: dropX, y: bandY }, { x: dropX, y: entryBandY }, { x: entryX, y: entryBandY }];
                            if (groupsCrossed(tail, groups, own) > 0) continue;
                            rows.push({ opts, d: Math.abs(bandY - midY) + Math.abs(dropX - midX) });
                        }
                    }
                }
                yield* consider(rows);
            }
        }
        if (found.best && found.best.c < 1) break;
    }
    if (found.best) return yield* refineCorridor(q, found.best);
    const x1 = source.x + source.width + FAN_EDGE;
    const counted: { opts: CorridorOptions; d: number; n: number }[] = [];
    for (const bandY of nearest(cand.bands, midY, 8)) {
        yield;
        for (const dropX of nearest(cand.drops.filter((x) => x > x1 && x < maxDrop), midX, 8)) {
            const opts: CorridorOptions = { bandY, dropX, lane: 0 };
            counted.push({ opts, d: Math.abs(bandY - midY) + Math.abs(dropX - midX), n: groupsCrossed(cornersOf(start, x1, ey, target.x, opts), groups, own) });
        }
    }
    const fewest = Math.min(...counted.map((r) => r.n));
    if (!Number.isFinite(fewest)) return null;
    yield* consider(counted.filter((r) => r.n === fewest));
    return found.best ? yield* refineCorridor(q, found.best) : null;
}

/** Lane steps a refined corridor's band and drop may move each way. */
const REFINE_STEPS = 4;

/**
 * A corridor that still collides (cost 1 or more: most often another arrow already took the same band or drop, which a lead-in
 * lane alone cannot leave because band and drop are absolute) tries its band and drop moved up to `REFINE_STEPS` lane steps
 * each way, on every lead-in lane, and keeps the cheapest. Clean picks are returned as they are.
 */
function* refineCorridor(q: CorridorSearch, pick: CorridorPick): Task<CorridorPick> {
    if (pick.c < 1) return pick;
    const maxDrop = q.maxDrop ?? q.target.x;
    const entryX = pick.opts.entryX;
    let best = pick;
    for (let lane = 0; lane < CORRIDOR_LANES && best.c >= 1; lane++) {
        const x1 = q.source.x + q.source.width + FAN_EDGE + lane * LANE_STEP;
        for (let db = -REFINE_STEPS; db <= REFINE_STEPS && best.c >= 1; db++) {
            for (let dd = -REFINE_STEPS; dd <= REFINE_STEPS && best.c >= 1; dd++) {
                yield;
                const opts: CorridorOptions = { ...pick.opts, lane, bandY: pick.opts.bandY + db * LANE_STEP, dropX: pick.opts.dropX + dd * LANE_STEP };
                if (opts.dropX <= x1 || opts.dropX >= maxDrop || (entryX !== undefined && opts.dropX >= entryX)) continue;
                const route = q.build(opts);
                if (laneConflicts(route.points, q.edges)) continue;
                const c = q.score(route.points);
                if (c < best.c) best = { route, c, opts };
            }
        }
    }
    return best;
}

/** Score added per other line a corridor runs beside closer than a lane step: enough to count as a collision (cost 1 or more). */
const CROWD_BLOCK = 2;

/** How many other routes (all but `i`) run beside `pts` closer than a lane step without sharing its line. */
function crowdedPartners(pts: readonly Pt[], routes: readonly Routed[], i: number): number {
    let n = 0;
    routes.forEach((o, j) => {
        if (j !== i && o.ok && sharedRunLength(pts, o.points) <= 1 && crowdedRunLength(pts, o.points, LANE_STEP) > 0) n++;
    });
    return n;
}

/**
 * A line that passes through a group other than the ones holding its source or target (a straight run across the board)
 * is redrawn as a corridor: out of the source's right edge, down the gutter beside it to a band through a gap between
 * groups, along the band, down a channel between groups and into the target's left edge (`routeViaCorridor`). Only
 * targets right of the source are searched; the replacement must be strictly cheaper than the current line. When even the
 * best line still crosses a group or a screen, it is kept and a warning is returned for its index. Replaces the route and its
 * lane builder; mutates `routes`.
 */
function* detourAroundGroups(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    screens: readonly Rect[],
    rowGap: number,
    titles: readonly Rect[],
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    grp: GroupCtx,
): Task<Map<number, string>> {
    const warnings = new Map<number, string>();
    if (!grp.groups.length) return warnings;
    for (const [i, r] of routes.entries()) {
        yield;
        if (!r.ok) continue;
        const { source, target, trigger } = (items[i] as (typeof items)[number]).ends;
        const own = grp.owns[i] as ReadonlySet<number>;
        if (groupsCrossed(r.points, grp.groups, own) === 0) continue;
        if (target.x < right(source)) continue;
        const terms: CostTerms = { screens, except: [source, target], titles, edges, ...groupTerms(grp, i) };
        const cost = (pts: readonly Pt[]): number => lineCost(pts, terms, othersOf(routes, i)) + CROWD_BLOCK * crowdedPartners(pts, routes, i);
        const found = yield* searchCorridors({ source, target, trigger, groups: grp.groups, own, screens, rowGap, edges: grp.groups.flatMap((g) => boxEdges(g.box)), score: cost, build: (o) => routeViaCorridor(source, target, trigger, o) });
        if (found && found.c < cost(r.points)) {
            routes[i] = found.route;
            builders[i] = (lane) => (lane < NEAR_LANE ? routeViaCorridor(source, target, trigger, { ...found.opts, lane }) : { ok: false, error: 'no near-column lane' });
        }
        const kept = routes[i] as Routed;
        if (!kept.ok) continue;
        if (groupsCrossed(kept.points, grp.groups, own) > 0) warnings.set(i, 'line crosses a flow group box and no corridor avoids it');
        else if (screensCrossed(kept.points, screens, [source, target]) > 0) warnings.set(i, 'line crosses a screen and no corridor avoids it');
    }
    return warnings;
}

const GAP_RUN_STEPS = 48;
/** Kinds `clearGapRuns` redraws: gap runs, and straight lines down a column that would pass through a screen in between. */
const GAP_KINDS: ReadonlySet<string> = new Set(['around', 'backwards', 'below']);

/**
 * Backwards and around routes drop below the source and run left along a gap. A straight line down a column that
 * passes through a screen between source and target is redrawn the same way (as an 'around' route into the target's left edge). With rows that every screen shares that gap
 * is always clear; with groups laid out on grids of their own the screens below the source can sit anywhere. When the run
 * crosses a screen, it moves down in lane steps to the first height that is clear of screens, titles, strokes and other lines.
 * Replaces the route and its lane builder; mutates `routes`.
 */
function* clearGapRuns(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    screens: readonly Rect[],
    titles: readonly Rect[],
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    gutter: number,
    grp: GroupCtx,
): Task<void> {
    if (!screens.length) return;
    for (const [i, r] of routes.entries()) {
        yield;
        if (!r.ok || !GAP_KINDS.has(r.kind)) continue;
        const { source, target, trigger } = (items[i] as (typeof items)[number]).ends;
        if (screensCrossed(r.points, screens, [source, target]) === 0) continue;
        const kind = r.kind === 'backwards' ? 'backwards' : 'around';
        const terms: CostTerms = { screens, except: [source, target], titles, edges, ...groupTerms(grp, i) };
        const cost = (pts: readonly Pt[]): number => lineCost(pts, terms, othersOf(routes, i));
        let best: { route: Routed; c: number; gapY: number } | null = null;
        const base = source.y + source.height + BACKWARDS_DROP;
        for (let k = 0; k <= GAP_RUN_STEPS && (!best || best.c >= 1); k++) {
            yield;
            const gapY = base + k * LANE_STEP;
            const cand = routeViaGap(source, target, trigger, gutter, 0, { gapY, kind, backwards: r.backwards });
            const c = cost(cand.points);
            if (!best || c < best.c) best = { route: cand, c, gapY };
        }
        const chosen = best as { route: Routed; c: number; gapY: number } | null;
        if (!chosen || chosen.c >= cost(r.points)) continue;
        routes[i] = chosen.route;
        builders[i] = (lane) => (lane < NEAR_LANE ? routeViaGap(source, target, trigger, gutter, lane, { gapY: chosen.gapY, kind, backwards: r.backwards }) : { ok: false, error: 'no near-column lane' });
    }
}

/**
 * Arrows entering the same target from the left merge: each runs from its dot to one trunk lane in the gutter in front
 * of the target, along it to the entry height, and into the target on a final run they all share, so heads coincide.
 * A branch whose straight run to the trunk would cross a screen leaves through its source's gutter into a row-gap band
 * instead. The trunk moves out lane by lane until the whole group is clear of screens, titles, strokes and other lines
 * (the shared trunk and final run themselves are deliberate). Groups are handled lowest target first, so the lower
 * target's trunk sits nearest the column and the trunks of higher targets stack further out without crossing it. Merged routes have no lane builder: they stay put and
 * other arrows move around them. Replaces routes of arrows entering a target together with at least one other.
 */
function* joinPass(
    order: 'lower' | 'upper',
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    screens: readonly Rect[],
    rowGap: number,
    titles: readonly Rect[],
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    gutter: number,
    grp: GroupCtx,
    repair = false,
): Task<{ total: number; members: number[] }> {
    const groups = new Map<string, number[]>();
    items.forEach((it, i) => {
        const r = routes[i] as Routed;
        const { source, target, exit } = it.ends;
        const rel = relation(source, target);
        if (!r.ok || exit === 'bottom' || (rel !== 'right' && rel !== 'above' && rel !== 'left')) return;
        const key = `${target.x}:${target.y}`;
        groups.set(key, [...(groups.get(key) ?? []), i]);
    });
    const startY = (i: number) => {
        const { source, trigger } = (items[i] as (typeof items)[number]).ends;
        return trigger ? trigger.y + trigger.height / 2 : source.y + source.height / 2;
    };
    const joined = [...groups.values()].filter((g) => g.length >= 2);
    const pending = new Set(repair ? [] : joined.flat());
    const lowerFirst = (g: number[]) => (items[g[0] as number] as (typeof items)[number]).ends.target.y;
    let grand = 0;
    const done: number[] = [];
    for (const idx of [...joined].sort((p, q) => (order === 'lower' ? lowerFirst(q) - lowerFirst(p) : lowerFirst(p) - lowerFirst(q)))) {
        const ordered = [...idx].sort((a, b) => startY(a) - startY(b));
        const members = new Set(idx);
        for (const i of idx) pending.delete(i);
        const target = (items[idx[0] as number] as (typeof items)[number]).ends.target;
        const ey = target.y + target.height / 2;
        let best: { total: number; chosen: Routed[] } | null = null;
        for (let k = 0; k <= MAX_NUDGE; k++) {
            const trunkX = target.x - TRUNK_GAP - k * LANE_STEP;
            const trial = new Map<number, Routed>();
            let total = 0;
            for (const i of ordered) {
                yield;
                const { source, trigger } = (items[i] as (typeof items)[number]).ends;
                const terms: CostTerms = { screens, except: [source, target], titles, edges, ...groupTerms(grp, i) };
                const cost = (pts: readonly Pt[]): number => {
                    const against: CostOther[] = [];
                    routes.forEach((o, j) => {
                        if (j !== i && !members.has(j) && !pending.has(j)) against.push({ route: o });
                    });
                    for (const [j, o] of trial) if (j !== i) against.push({ route: o, ignore: { v: trunkX, h: ey } });
                    return lineCost(pts, terms, against);
                };
                const around = relation(source, target) !== 'right';
                const plain = around ? routeViaGap(source, target, trigger, gutter, 0, { laneX: trunkX, shared: true, ...(relation(source, target) === 'left' ? { kind: 'backwards' as const, backwards: true } : {}) }) : routeJoin(source, target, trigger, trunkX, null);
                let pick: { route: Routed; c: number } = { route: plain, c: cost(plain.points) };
                if (pick.c >= 1 && around) {
                    for (let lane = 1; lane <= 4 && pick.c >= 1; lane++) {
                        yield;
                        const cand = routeViaGap(source, target, trigger, gutter, lane, { laneX: trunkX, shared: true, ...(relation(source, target) === 'left' ? { kind: 'backwards' as const, backwards: true } : {}) });
                        const c = cost(cand.points);
                        if (c < pick.c) pick = { route: cand, c };
                    }
                }
                if (pick.c >= SCREEN_COST && !around) {
                    for (let lane = 0; lane <= 4; lane++) {
                        for (const y of bandsFor(target, rowGap)) {
                            yield;
                            const cand = routeJoin(source, target, trigger, trunkX, y, lane);
                            const c = cost(cand.points);
                            if (c < pick.c) pick = { route: cand, c };
                        }
                        if (pick.c < 1) break;
                    }
                }
                if (grp.groups.length && pick.c >= GROUP_COST && relation(source, target) === 'right') {
                    const found = yield* searchCorridors({
                        source,
                        target,
                        trigger,
                        groups: grp.groups,
                        own: grp.owns[i] as ReadonlySet<number>,
                        screens,
                        rowGap,
                        edges: grp.groups.flatMap((g) => boxEdges(g.box)),
                        score: cost,
                        build: (o) => routeJoinViaCorridor(source, target, trigger, trunkX, o),
                        entry: { x: trunkX, only: true },
                        maxDrop: trunkX,
                    });
                    if (found && found.c < pick.c) pick = { route: found.route, c: found.c };
                }
                trial.set(i, pick.route);
                total += pick.c;
            }
            if (!best || total < best.total) best = { total, chosen: ordered.map((i) => trial.get(i) as Routed) };
            if (total < 1) break;
        }
        const chosen = best as { total: number; chosen: Routed[] };
        grand += chosen.total;
        ordered.forEach((i, n) => {
            routes[i] = chosen.chosen[n] as Routed;
            done.push(i);
        });
    }
    return { total: grand, members: done };
}

/**
 * Runs `joinPass` with the lower targets first (their trunks nearest the column) and with the higher targets first, on
 * copies, and keeps the cheaper outcome, so groups whose trunks would collide in one column settle whichever way leaves
 * no shared line. The global choice can trade one group's collision for another's, so each group is then placed again
 * with every other route fixed (`repair`), which moves a group off a line a later group's trunk ended up on. Merged
 * routes get no lane builder. Mutates `routes` and `builders`.
 */
function* joinTargets(
    routes: Routed[],
    items: { id: string; ends: Endpoints }[],
    screens: readonly Rect[],
    rowGap: number,
    titles: readonly Rect[],
    edges: readonly Edge[],
    builders: (((lane: number) => Routed) | null)[],
    gutter: number,
    grp: GroupCtx,
): Task<void> {
    const lower = routes.slice();
    const upper = routes.slice();
    const a = yield* joinPass('lower', lower, items, screens, rowGap, titles, edges, builders, gutter, grp);
    const b = yield* joinPass('upper', upper, items, screens, rowGap, titles, edges, builders, gutter, grp);
    const best = b.total < a.total ? { routes: upper, ...b } : { routes: lower, ...a };
    for (const i of best.members) {
        routes[i] = best.routes[i] as Routed;
        builders[i] = null;
    }
    for (let pass = 0; pass < 2; pass++) {
        const before = routes.slice();
        const r = yield* joinPass('lower', routes, items, screens, rowGap, titles, edges, builders, gutter, grp, true);
        if (r.total === 0 || routes.every((x, i) => x === before[i])) break;
    }
}

/**
 * `route` redrawn along other `points`. The indexes (`lead`, `trunkFrom`) and the label anchor described the old line, so they
 * go; the label then starts on the first segment, like any route without them.
 */
function withPoints(route: Route, points: Pt[]): Route {
    const { lead: _lead, trunkFrom: _trunk, ...rest } = route;
    const a = points[0] as Pt;
    const b = points[1] ?? a;
    return { ...rest, points, labelAnchor: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
}

/** A planned line's warning with the parts that no longer hold removed: a crossing warning stays only while the final line still crosses that kind of thing. */
function staleWarningsDropped(warning: string, points: readonly Pt[], ends: Endpoints, screens: readonly Rect[], groups: readonly GroupRect[], own: ReadonlySet<number>): string | undefined {
    const keep = warning.split('; ').filter((part) => {
        if (part.includes('flow group box')) return groups.length > 0 && groupsCrossed(points, groups, own) > 0;
        if (part.includes('crosses a screen')) return screensCrossed(points, screens, [ends.source, ends.target]) > 0;
        return true;
    });
    return keep.length ? keep.join('; ') : undefined;
}

/** Ids of the planned (not `skip`ped) arrows whose route runs through a screen other than its ends or a group box that holds neither end. */
function crossingIds(cfg: PlanConfig, items: readonly { id: string; ends: Endpoints }[], plans: readonly Plan[], skip: readonly boolean[] = []): string[] {
    const screens = cfg.screens ?? [];
    const groups = cfg.groups ?? [];
    return items.flatMap((it, i) => {
        const route = plans[i]?.route;
        if (!route || skip[i]) return [];
        const own = ownGroups(it.ends.source, it.ends.target, groups);
        return screensCrossed(route.points, screens, [it.ends.source, it.ends.target]) > 0 || (groups.length > 0 && groupsCrossed(route.points, groups, own) > 0) ? [it.id] : [];
    });
}

/** Result of `planRoutesSticky`: the plans plus which arrows kept their drawn route and which valid arrows were re-planned to make room. */
export type StickyPlan = {
    plans: Plan[];
    rippled: string[];
    kept: string[];
    /** Arrows planned this time whose final line still runs through a screen or a foreign group box: nothing avoided it. They are what a stamp (`plan-stamp.ts`) is for. */
    crossing: string[];
};

const round2 = (n: number): number => Math.round(n * 100) / 100;
/**
 * How far along its screen's edge a drawn end may sit from the plain plan's: lanes and fans shift the start and entry points
 * up or down by a few steps, so the ends of a still-valid drawing differ from a fresh plan by that much. A moved screen differs by a row.
 */
const ENDPOINT_SLACK = 5 * LANE_STEP;
const atEnd = (drawn: Pt, planned: Pt, slackY: number): boolean => Math.abs(drawn.x - planned.x) <= SAME_TOLERANCE && Math.abs(drawn.y - planned.y) <= slackY;
const runsLeft = (pts: readonly Pt[]): boolean => pts.some((p, i) => i > 0 && p.x < (pts[i - 1] as Pt).x - SAME_TOLERANCE);

/**
 * Like `planRoutes`, but arrows that are still drawn validly keep that drawn route exactly (`hints`: arrow id to its drawn
 * points and start dot). A drawn arrow is fixed when nobody named it in `changed`, its drawn ends still sit where the plain
 * plan puts them, and it crosses no screen, foreign group or title. Fixed arrows are never planned and never moved to make room:
 * the others are planned alone (`planRoutes` on that subset) and placed around them, each taking the plain plan's route if it
 * is clean against everything already placed (`lineCost`), else the nearest free lane of `routeArrow`, else the cheapest option
 * even when it shares a line with a fixed arrow (`lint_flow_layout` reports that). Without hints it returns the plain plan of
 * every arrow. `settled` lists arrows whose drawn line is already the best the planner found for exactly these ends and obstacles
 * (a stamp that still holds, `plan-stamp.ts`), with the warning to repeat: they are kept as drawn even though they cross something,
 * unless named in `changed`.
 */
export function planRoutesSticky(cfg: PlanConfig, items: { id: string; ends: Endpoints }[], hints: ReadonlyMap<string, DrawnRoute>, changed: ReadonlySet<string> = new Set(), settled: ReadonlyMap<string, string | undefined> = new Map()): StickyPlan {
    return drain(planRoutesStickyTask(cfg, items, hints, changed, settled));
}

/** `planRoutesSticky` as a cooperative task (`chunked.ts`): the same plans, but it yields between arrows and inside the searches. */
export function* planRoutesStickyTask(cfg: PlanConfig, items: { id: string; ends: Endpoints }[], hints: ReadonlyMap<string, DrawnRoute>, changed: ReadonlySet<string> = new Set(), settled: ReadonlyMap<string, string | undefined> = new Map()): Task<StickyPlan> {
    if (!hints.size) {
        const plans = yield* planRoutesTask(cfg, items);
        return { plans, rippled: [], kept: [], crossing: crossingIds(cfg, items, plans) };
    }
    const screens = cfg.screens ?? [];
    const groupList = cfg.groups ?? [];
    const titles = cfg.titles ?? [];
    const edges: Edge[] = (cfg.boxes ?? []).flatMap(boxEdges);
    const grp: GroupCtx = groupList.length ? { groups: groupList, owns: items.map((it) => ownGroups(it.ends.source, it.ends.target, groupList)) } : NO_GROUPS;
    const at = <T>(xs: readonly T[], i: number): T => xs[i] as T;
    const drawn = items.map((it) => {
        const h = hints.get(it.id);
        return h ? { points: h.points.map((p) => ({ x: round2(p.x), y: round2(p.y) })), dot: h.dot } : null;
    });
    const plain: Routed[] = [];
    for (const [i, it] of items.entries()) {
        const limit = cfg.limits[i];
        plain.push(routeArrow({ ...it.ends, gutter: cfg.gutter, lane: 0, ...(limit === undefined ? {} : { labelLimitX: limit }) }));
        if (i % 16 === 15) yield;
    }
    const isFixed = (it: { id: string; ends: Endpoints }, i: number): boolean => {
        const h = drawn[i];
        const p = plain[i];
        if (!h || !p || !p.ok || changed.has(it.id) || h.points.length < 2) return false;
        if (settled.has(it.id)) return true;
        const startSlack = it.ends.trigger ? SAME_TOLERANCE : ENDPOINT_SLACK;
        if (!atEnd(h.points[0] as Pt, p.points[0] as Pt, startSlack) || !atEnd(h.points[h.points.length - 1] as Pt, p.points[p.points.length - 1] as Pt, ENDPOINT_SLACK) || !atEnd(h.dot, p.dot, startSlack)) return false;
        if (runsLeft(h.points) && !runsLeft(p.points)) return false;
        if (screensCrossed(h.points, screens, [it.ends.source, it.ends.target]) > 0 || titleHitCount(h.points, titles) > 0) return false;
        return !groupList.length || groupsCrossed(h.points, groupList, grp.owns[i] ?? new Set<number>()) === 0;
    };
    const fixed: boolean[] = [];
    for (const [i, it] of items.entries()) {
        fixed.push(isFixed(it, i));
        if (i % 8 === 7) yield;
    }
    const loose = items.flatMap((_, i) => (fixed[i] ? [] : [i]));
    stage('sticky');
    const planned = yield* planRoutesTask({ ...cfg, limits: loose.map((i) => cfg.limits[i]) }, loose.map((i) => at(items, i)));
    const fresh: Plan[] = items.map((it, i) => {
        const h = drawn[i];
        const p = plain[i];
        if (fixed[i] && h && p && p.ok) {
            const warning = settled.get(it.id);
            return { id: it.id, route: { ...p, points: h.points, dot: h.dot, edge: it.ends.source.x + it.ends.source.width, bottomEdge: it.ends.source.y + it.ends.source.height }, error: null, ...(warning ? { warning } : {}) };
        }
        return at(planned, loose.indexOf(i));
    });

    stage('stickyPlace');
    const terms = (i: number): CostTerms => ({ screens, except: [at(items, i).ends.source, at(items, i).ends.target], titles, edges, ...groupTerms(grp, i) });
    const crossings = (i: number, pts: readonly Pt[]): number => screensCrossed(pts, screens, [at(items, i).ends.source, at(items, i).ends.target]) + (groupList.length ? groupsCrossed(pts, groupList, grp.owns[i] ?? new Set<number>()) : 0);
    const chosen: (Route | null)[] = items.map((_, i) => (fixed[i] ? at(fresh, i).route : null));
    const placedOthers = (i: number): CostOther[] => chosen.flatMap((r, j) => (r && j !== i ? [{ route: r }] : []));
    for (const i of loose) {
        yield;
        const f = at(fresh, i).route;
        if (!f) continue;
        const { source, target, trigger } = at(items, i).ends;
        const limit = at(cfg.limits, i);
        const withEdges = (r: Route): Route => ({ ...r, edge: source.x + source.width, bottomEdge: source.y + source.height });
        const alternatives: Route[] = [];
        for (let lane = 1; lane <= MAX_NUDGE; lane++) {
            const cand = routeArrow({ ...at(items, i).ends, gutter: cfg.gutter, lane, ...(limit === undefined ? {} : { labelLimitX: limit }) });
            if (cand.ok) alternatives.push(withEdges(cand));
        }
        if (target.x >= source.x + source.width) {
            for (let lane = 0; lane <= 4; lane++) for (const y of detourBands(target, cfg.rowGap ?? 260)) alternatives.push(withEdges(routeViaBand(source, target, trigger, y, lane)));
        }
        const budget = crossings(i, f.points);
        const scored: { o: Route; c: number }[] = [];
        const scoring = terms(i);
        const against = placedOthers(i);
        for (const o of [f, ...alternatives]) {
            yield;
            scored.push({ o, c: lineCost(o.points, scoring, against) - SCREEN_COST * budget });
        }
        const first = scored[0] as { o: Route; c: number };
        const pick = first.c < 1000 ? first : scored.reduce((best, s) => (s.c < best.c ? s : best), first);
        chosen[i] = pick.o;
    }
    stage('stickyClear');
    for (const i of loose) {
        const r = chosen[i];
        if (!r) continue;
        const { source, target } = at(items, i).ends;
        if (r === at(fresh, i).route) continue;
        const points = yield* routeClearTask({ points: r.points, source, target, screens, groups: groupList, own: grp.owns[i] ?? new Set<number>() });
        if (points) chosen[i] = withPoints(r, points);
    }
    const plans = fresh.map((p, i): Plan => {
        const r = chosen[i];
        if (!r) return p;
        const warning = p.warning === undefined || fixed[i] ? p.warning : staleWarningsDropped(p.warning, r.points, at(items, i).ends, screens, groupList, grp.owns[i] ?? new Set<number>());
        const { warning: _old, ...rest } = p;
        return { ...rest, route: r, ...(warning ? { warning } : {}) };
    });
    return { plans, rippled: [], kept: items.flatMap((it, i) => (fixed[i] ? [it.id] : [])), crossing: crossingIds(cfg, items, plans, fixed) };
}
