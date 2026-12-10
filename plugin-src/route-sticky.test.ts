import { describe, expect, test } from 'bun:test';

import { LANE_STEP, type Pt, type Rect } from './route';
import { sharedRunLength } from './route-avoid';
import type { DrawnRoute } from './route-diff';
import { planRoutes, planRoutesSticky, type Endpoints, type PlanConfig } from './route-plan';

const W = 393;
const H = 852;
const PITCH_X = 1140;
const PITCH_Y = 1112;
const cellAt = (col: number, row: number): Rect => ({ x: 164 + col * PITCH_X, y: 2174 + row * PITCH_Y, width: W, height: H });
const ends = (source: Rect, target: Rect): Endpoints => ({ source, target, trigger: null, triggerMissing: false, exit: 'side' });

type Item = { id: string; ends: Endpoints };
const item = (id: string, s: Rect, t: Rect): Item => ({ id, ends: ends(s, t) });
const screens: Rect[] = [];
for (let c = 0; c <= 6; c++) for (let r = 0; r <= 5; r++) screens.push(cellAt(c, r));
const cfgFor = (items: Item[]): PlanConfig => ({ gutter: PITCH_X - W, limits: items.map(() => undefined), screens, rowGap: PITCH_Y - H });

const drawnOf = (items: Item[]): Map<string, DrawnRoute> => {
    const plans = planRoutes(cfgFor(items), items);
    return new Map(plans.flatMap((p) => (p.route ? [[p.id, { points: p.route.points, dot: p.route.dot }] as const] : [])));
};
const pointsOf = (plans: { id: string; route: { points: Pt[] } | null }[], id: string): Pt[] => plans.find((p) => p.id === id)?.route?.points ?? [];
const hintOf = (hints: Map<string, DrawnRoute>, id: string): DrawnRoute => {
    const h = hints.get(id);
    if (!h) throw new Error(`no hint ${id}`);
    return h;
};

describe('planRoutesSticky', () => {
    const a = item('a', cellAt(1, 0), cellAt(3, 1));
    const b = item('b', cellAt(1, 1), cellAt(3, 0));
    const c = item('c', cellAt(1, 0), cellAt(3, 2));

    test('without hints it is the plain plan and nothing rippled', () => {
        const items = [b, a];
        const sticky = planRoutesSticky(cfgFor(items), items, new Map());
        expect(sticky.plans).toEqual(planRoutes(cfgFor(items), items));
        expect(sticky.rippled).toEqual([]);
        expect(sticky.kept).toEqual([]);
    });

    test('hints equal to the plan keep every arrow verbatim', () => {
        const items = [a, b, c];
        const sticky = planRoutesSticky(cfgFor(items), items, drawnOf(items));
        expect([...sticky.kept].sort()).toEqual(['a', 'b', 'c']);
        expect(sticky.rippled).toEqual([]);
        const plain = planRoutes(cfgFor(items), items);
        for (const p of sticky.plans) expect({ points: p.route?.points, dot: p.route?.dot }).toEqual({ points: plain.find((q) => q.id === p.id)?.route?.points, dot: plain.find((q) => q.id === p.id)?.route?.dot });
    });

    test('a new arrow whose plain lane is taken by a drawn arrow lands in a free lane and leaves the drawn one alone', () => {
        const hints = drawnOf([a]);
        const items = [b, a];
        const fresh = planRoutes(cfgFor(items), items);
        expect(pointsOf(fresh, 'a')).not.toEqual(hintOf(hints, 'a').points);
        const sticky = planRoutesSticky(cfgFor(items), items, hints);
        expect(pointsOf(sticky.plans, 'a')).toEqual(hintOf(hints, 'a').points);
        expect(sharedRunLength(pointsOf(sticky.plans, 'b'), pointsOf(sticky.plans, 'a'))).toBe(0);
        expect(sticky.rippled).toEqual([]);
    });

    test('an arrow whose target moved is re-planned while the others stay', () => {
        const hints = drawnOf([a, b]);
        const moved = [a, item('b', cellAt(1, 1), cellAt(3, 3))];
        const sticky = planRoutesSticky(cfgFor(moved), moved, hints);
        expect(sticky.kept).toEqual(['a']);
        expect(pointsOf(sticky.plans, 'a')).toEqual(hintOf(hints, 'a').points);
        expect((pointsOf(sticky.plans, 'b').at(-1) as Pt).y).toBeGreaterThan((hintOf(hints, 'b').points.at(-1) as Pt).y);
    });

    test('a drawn route that now crosses a screen is not kept', () => {
        const hints = drawnOf([a]);
        const h = hintOf(hints, 'a');
        const first = h.points[0] as Pt;
        const bad: Pt[] = [first, { x: cellAt(2, 0).x + 100, y: first.y }, { x: cellAt(2, 0).x + 100, y: (h.points.at(-1) as Pt).y }, h.points.at(-1) as Pt];
        const sticky = planRoutesSticky(cfgFor([a]), [a], new Map([['a', { points: bad, dot: h.dot }]]));
        expect(sticky.kept).toEqual([]);
    });

    test('when no lane is free the drawn arrow in the way stays put and the new arrow takes its cheapest option', () => {
        const k = item('k', cellAt(1, 0), cellAt(2, 12));
        const n = item('n', cellAt(1, 11), cellAt(2, 0));
        const other = item('o', cellAt(2, 3), cellAt(3, 14));
        const wide: Rect[] = [];
        for (let c = 0; c <= 3; c++) for (let r = 0; r <= 22; r++) wide.push(cellAt(c, r));
        const cfg = (items: Item[]): PlanConfig => ({ gutter: PITCH_X - W, limits: items.map(() => undefined), screens: wide, rowGap: PITCH_Y - H });
        const plain = planRoutes(cfg([k, other]), [k, other]);
        const hints = new Map(plain.flatMap((p) => (p.route ? [[p.id, { points: p.route.points, dot: p.route.dot }] as const] : [])));
        const base = hintOf(hints, 'k').points;
        const first = base[0] as Pt;
        const last = base[base.length - 1] as Pt;
        const lo = first.y + 200;
        const hi = last.y - 200;
        const zig: Pt[] = [first];
        for (let x = first.x + 8, up = false; x <= last.x - 60; x += 0.5, up = !up) zig.push({ x, y: up ? hi : lo }, { x, y: up ? lo : hi });
        const turn = (last.x + (zig[zig.length - 1] as Pt).x) / 2;
        zig.push({ x: turn, y: (zig[zig.length - 1] as Pt).y }, { x: turn, y: last.y }, last);
        hints.set('k', { points: zig, dot: first });
        const items = [n, k, other];
        const sticky = planRoutesSticky(cfg(items), items, hints);
        expect(sticky.rippled).toEqual([]);
        expect([...sticky.kept].sort()).toEqual(['k', 'o']);
        expect(pointsOf(sticky.plans, 'k')).toEqual(hintOf(hints, 'k').points.map((p) => ({ x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100 })));
        expect(pointsOf(sticky.plans, 'o')).toEqual(hintOf(hints, 'o').points);
        expect(pointsOf(sticky.plans, 'n').length).toBeGreaterThanOrEqual(2);
    });
});

describe('planRoutesSticky plans only what changed', () => {
    const a = item('a', cellAt(1, 0), cellAt(3, 1));
    const b = item('b', cellAt(1, 1), cellAt(3, 0));
    const c = item('c', cellAt(1, 0), cellAt(3, 2));

    test('an arrow named in `changed` is planned again even when its drawn route is valid', () => {
        const items = [a, b, c];
        const hints = drawnOf(items);
        const shifted = new Map(hints);
        const h = hintOf(hints, 'c');
        shifted.set('c', { points: h.points.map((p, i) => (i === 0 || i === h.points.length - 1 ? p : { x: p.x + 2 * LANE_STEP, y: p.y })), dot: h.dot });
        const sticky = planRoutesSticky(cfgFor(items), items, shifted, new Set(['c']));
        expect(sticky.kept.sort()).toEqual(['a', 'b']);
        expect(pointsOf(sticky.plans, 'c')).not.toEqual(shifted.get('c')?.points);
    });

    test('arrows nobody touched keep their drawn route exactly, even where a full plan would draw another', () => {
        const items = [a, b, c];
        const hints = drawnOf(items);
        const h = hintOf(hints, 'b');
        const nudged: DrawnRoute = { points: h.points.map((p, i) => (i > 0 && i < h.points.length - 1 ? { x: p.x + LANE_STEP, y: p.y } : p)), dot: h.dot };
        const withNudge = new Map(hints).set('b', nudged);
        const sticky = planRoutesSticky(cfgFor(items), items, withNudge);
        expect(pointsOf(sticky.plans, 'b')).toEqual(nudged.points);
        expect(sticky.kept).toContain('b');
    });

    test('a moved target is planned alone and the untouched arrows are not re-planned', () => {
        const items = [a, b, c];
        const hints = drawnOf(items);
        const moved = [a, item('b', cellAt(1, 1), cellAt(3, 3)), c];
        const sticky = planRoutesSticky(cfgFor(moved), moved, hints);
        expect(sticky.kept.sort()).toEqual(['a', 'c']);
        expect(pointsOf(sticky.plans, 'a')).toEqual(hintOf(hints, 'a').points);
        expect(pointsOf(sticky.plans, 'c')).toEqual(hintOf(hints, 'c').points);
        expect(sharedRunLength(pointsOf(sticky.plans, 'b'), pointsOf(sticky.plans, 'a'))).toBe(0);
    });

    test('a drawn route that crosses a group box is replanned', () => {
        const items = [a];
        const hints = drawnOf(items);
        const h = hintOf(hints, 'a');
        const box = { x: cellAt(2, 0).x - 40, y: cellAt(2, 0).y - 200, width: 500, height: 2600 };
        const groups = [{ box, title: { x: box.x, y: box.y - 80, width: box.width, height: 80 } }];
        const sticky = planRoutesSticky({ ...cfgFor(items), groups }, items, hints);
        expect(sticky.kept).not.toContain('a');
        void h;
    });
});
