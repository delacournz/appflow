import { describe, expect, test } from 'bun:test';

import { LANE_STEP, type Pt, type Rect, type Route } from './route';
import { boxEdges, crowdedRunLength, groupRectOf, laneConflicts, groupsCrossed, ownGroups, screensCrossed, sharedRunLength, type GroupRect } from './route-avoid';
import { planRoutes, type Endpoints, type Plan, type PlanConfig } from './route-plan';

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const TITLE_BAR = 80;
const group = (box: Rect): GroupRect => ({ box, title: rect(box.x, box.y - TITLE_BAR, box.width, TITLE_BAR) });
const ends = (source: Rect, target: Rect, trigger: Rect | null = null): Endpoints => ({ source, target, trigger, triggerMissing: false, exit: 'side' });

const SCREEN_W = 393;
const SCREEN_H = 852;
const screenAt = (x: number, y: number): Rect => rect(x, y, SCREEN_W, SCREEN_H);

const tabs = group(rect(9930, 2424, 793, 1252));
const groupA = group(rect(11020, 7912, 4237, 4632));
const groupB = group(rect(7780, 13472, 11237, 7968));
const groupC = group(rect(16180, 7912, 2137, 2408));
const groupD = group(rect(18980, 2339, 7037, 5757));
const payments = group(rect(19508, 9792, 4581, 7372));
const flow2 = group(rect(19680, 10136, 3537, 3520));
const flow1 = group(rect(19680, 14584, 4237, 2408));
const GROUPS: GroupRect[] = [tabs, groupA, groupB, groupC, groupD, payments, flow2, flow1];

const tab = rect(10130, 2624, 393, 852);
const target2 = rect(19852, 11520, 393, 852);
const target1 = rect(19852, 14856, 393, 852);
const SCREENS: Rect[] = [tab, target2, target1, screenAt(11200, 8200), screenAt(11800, 9400), screenAt(16400, 8200), screenAt(19200, 2900), screenAt(8200, 14000)];

const cfgOf = (count: number, extra: Partial<PlanConfig> = {}): PlanConfig => ({ gutter: 307, limits: Array.from({ length: count }, () => undefined), screens: SCREENS, rowGap: 260, ...extra });
const routeOf = (plans: readonly Plan[], id: string): Route => {
    const found = plans.find((p) => p.id === id)?.route;
    if (!found) throw new Error(`no route for ${id}`);
    return found;
};
const crossed = (r: Route, e: Endpoints, groups: readonly GroupRect[]): number => groupsCrossed(r.points, groups, ownGroups(e.source, e.target, groups));
const screensHit = (r: Route, e: Endpoints): number => screensCrossed(r.points, SCREENS, [e.source, e.target]);
const forwardOnly = (pts: readonly Pt[]): boolean => pts.slice(1).every((p, i) => p.x >= (pts[i] as Pt).x && p.y >= (pts[i] as Pt).y);
const horizontalRuns = (pts: readonly Pt[]) => pts.slice(1).flatMap((p, i) => ((pts[i] as Pt).y === p.y && (pts[i] as Pt).x !== p.x ? [{ y: p.y, len: Math.abs(p.x - (pts[i] as Pt).x) }] : []));
const verticalRuns = (pts: readonly Pt[]) => pts.slice(1).flatMap((p, i) => ((pts[i] as Pt).x === p.x && (pts[i] as Pt).y !== p.y ? [{ x: p.x, len: Math.abs(p.y - (pts[i] as Pt).y) }] : []));

const E2 = ends(tab, target2);
const E1 = ends(tab, target1);
const A_ITEMS = [
    { id: 'flow2', ends: E2 },
    { id: 'flow1', ends: E1 },
];

describe('case A: a long arrow travels between foreign groups', () => {
    const plans = planRoutes(cfgOf(2, { groups: GROUPS }), A_ITEMS);

    test('both arrows cross no foreign group and no screen, and never run left or up', () => {
        for (const [id, e] of [['flow2', E2], ['flow1', E1]] as const) {
            const r = routeOf(plans, id);
            expect(crossed(r, e, GROUPS)).toBe(0);
            expect(screensHit(r, e)).toBe(0);
            expect(forwardOnly(r.points)).toBe(true);
        }
        expect(plans.every((p) => p.warning === undefined)).toBe(true);
    });

    test('without groups the same arrows do cross foreign groups (the fixture is meaningful)', () => {
        const plain = planRoutes(cfgOf(2), A_ITEMS);
        expect(crossed(routeOf(plain, 'flow1'), E1, GROUPS)).toBeGreaterThan(0);
    });
});

describe('case B: band and drop positions', () => {
    const plans = planRoutes(cfgOf(2, { groups: GROUPS }), A_ITEMS);
    const pts = routeOf(plans, 'flow1').points;

    test('the long band runs between group A bottom and group B title top', () => {
        const band = horizontalRuns(pts).reduce((a, b) => (b.len > a.len ? b : a));
        expect(band.y).toBeGreaterThan(groupA.box.y + groupA.box.height);
        expect(band.y).toBeLessThan(groupB.title.y);
    });

    test('the drop runs between group B right edge and the payments group', () => {
        const drop = verticalRuns(pts).reduce((a, b) => (b.x > a.x ? b : a));
        expect(drop.x).toBeGreaterThan(groupB.box.x + groupB.box.width);
        expect(drop.x).toBeLessThan(payments.box.x);
    });
});

describe('case C: a fork off one dot plus a trigger arrow', () => {
    const tabIcon = rect(10250, 2700, 100, 100);
    const button = rect(10160, 3300, 333, 100);
    const items = [
        { id: 'a', ends: ends(tab, target2, tabIcon) },
        { id: 'b', ends: ends(tab, target1, tabIcon) },
        { id: 'c', ends: ends(tab, target1, button) },
    ];
    const plans = planRoutes(cfgOf(3, { groups: GROUPS }), items);

    test('all three avoid groups and screens', () => {
        for (const it of items) {
            const r = routeOf(plans, it.id);
            expect(crossed(r, it.ends, GROUPS)).toBe(0);
            expect(screensHit(r, it.ends)).toBe(0);
        }
    });

    test('the two arrows from one dot fork, and share no line beyond the stub', () => {
        const [a, b, c] = ['a', 'b', 'c'].map((id) => routeOf(plans, id)) as [Route, Route, Route];
        expect(a.points[0]).toEqual(b.points[0]);
        expect([a, b].some((r) => r.lead === 2)).toBe(true);
        expect(sharedRunLength(a.points, b.points)).toBeLessThanOrEqual(1);
        expect(sharedRunLength(a.points, c.points)).toBeLessThanOrEqual(1);
    });

    test('the two arrows into one target merge on a trunk, and their labels stay off it', () => {
        const [b, c] = ['b', 'c'].map((id) => routeOf(plans, id)) as [Route, Route];
        expect(b.points.at(-1)).toEqual(c.points.at(-1));
        for (const r of [b, c]) {
            const trunk = r.points[r.trunkFrom ?? -1];
            expect(trunk).toBeDefined();
            expect((trunk as Pt).x).toBe(target1.x - 48);
            expect(r.trunkFrom).toBeGreaterThan(1);
        }
    });
});

describe('case G: arrows sharing a corridor keep a lane step apart', () => {
    const button = rect(10160, 3300, 333, 100);
    const codeTarget = rect(20552, 14856, 393, 852);
    const items = [
        { id: 'flow2', ends: ends(tab, target2) },
        { id: 'flow1', ends: ends(tab, target1) },
        { id: 'code', ends: ends(tab, codeTarget, button) },
        { id: 'merchant', ends: ends(target1, codeTarget) },
    ];
    const plans = planRoutes(cfgOf(4, { groups: GROUPS, screens: [...SCREENS, codeTarget] }), items);

    test('no two long arrows share a line or run side by side closer than a lane step', () => {
        const long = ['flow2', 'flow1', 'code'].map((id) => routeOf(plans, id));
        for (let i = 0; i < long.length; i++) {
            for (let j = i + 1; j < long.length; j++) {
                const [a, b] = [(long[i] as Route).points, (long[j] as Route).points];
                expect(sharedRunLength(a, b)).toBeLessThanOrEqual(1);
                expect(crowdedRunLength(a, b, LANE_STEP)).toBe(0);
            }
        }
    });

    test('all of them still avoid foreign groups', () => {
        for (const it of items) expect(crossed(routeOf(plans, it.id), it.ends, GROUPS)).toBe(0);
    });

    test('no corridor rides along a group stroke', () => {
        const edges = GROUPS.flatMap((g) => boxEdges(g.box));
        for (const id of ['flow2', 'flow1', 'code']) expect(laneConflicts(routeOf(plans, id).points, edges)).toBe(false);
    });

    test('no arrow runs through a screen that is not its own end', () => {
        for (const it of items) expect(screensCrossed(routeOf(plans, it.id).points, [...SCREENS, codeTarget], [it.ends.source, it.ends.target])).toBe(0);
    });
});

describe('case H: an entry band blocked only far from the target still serves', () => {
    const button = rect(10160, 3300, 333, 100);
    const flow1Low = group(rect(19680, 14988, 4237, 2408));
    const paymentsTall = group(rect(19508, 9792, 4581, 7776));
    const groups = [tabs, groupA, groupB, groupC, groupD, paymentsTall, flow2, flow1Low];
    const merchant = rect(19852, 15260, 393, 852);
    const codeTarget = rect(20552, 15260, 393, 852);
    const farAbove = rect(12000, 14980, 393, 852);
    const farBelow = rect(12000, 16000, 393, 852);
    const screens = [tab, target2, merchant, codeTarget, farAbove, farBelow];
    const items = [
        { id: 'flow1', ends: ends(tab, merchant) },
        { id: 'code', ends: ends(tab, codeTarget, button) },
        { id: 'merchant', ends: ends(merchant, codeTarget) },
    ];
    const plans = planRoutes(cfgOf(3, { groups, screens }), items);

    test('the code arrow goes over the screen in front of its target, not through it', () => {
        const it = items[1] as (typeof items)[number];
        const r = routeOf(plans, 'code');
        expect(screensCrossed(r.points, screens, [it.ends.source, it.ends.target])).toBe(0);
        expect(plans.find((p) => p.id === 'code')?.warning).toBeUndefined();
    });

    test('it does not share the flow1 arrow line', () => {
        expect(sharedRunLength(routeOf(plans, 'code').points, routeOf(plans, 'flow1').points)).toBeLessThanOrEqual(1);
    });
});

describe('case I: a target two rows down its column inside a group, with a screen between', () => {
    const top = screenAt(20552, 10336);
    const between = screenAt(20552, 11520);
    const bottomTarget = screenAt(20552, 12704);
    const leftTop = screenAt(19852, 10336);
    const button = rect(20582, 11000, 333, 100);
    const screens = [...SCREENS, top, between, bottomTarget, leftTop];
    const e = ends(top, bottomTarget, button);
    const plans = planRoutes(cfgOf(1, { groups: GROUPS, screens }), [{ id: 'down', ends: e }]);

    test('the line goes around the screen between, crossing no screen or foreign group, with no warning', () => {
        const r = routeOf(plans, 'down');
        expect(screensCrossed(r.points, screens, [top, bottomTarget])).toBe(0);
        expect(crossed(r, e, GROUPS)).toBe(0);
        expect(plans[0]?.warning).toBeUndefined();
    });
});

describe('case D: an arrow inside one group never detours', () => {
    test('source and target in the same group keep the plain route', () => {
        const home = group(rect(0, 0, 3000, 1400));
        const near = group(rect(3300, 0, 1500, 1400));
        const source = screenAt(200, 200);
        const target = screenAt(2200, 600);
        const items = [{ id: 'in', ends: ends(source, target) }];
        const base = { gutter: 307, limits: [undefined], screens: [source, target] };
        const withGroups = planRoutes({ ...base, groups: [home, near] }, items);
        expect(withGroups).toEqual(planRoutes(base, items));
        expect(withGroups[0]?.warning).toBeUndefined();
    });
});

describe('case E: groups absent changes nothing', () => {
    test('absent and empty groups give identical plans', () => {
        const items = [...A_ITEMS, { id: 'back', ends: ends(target1, tab) }];
        expect(planRoutes(cfgOf(3, { groups: [] }), items)).toEqual(planRoutes(cfgOf(3), items));
    });
});

describe('case F: an unavoidable crossing keeps the cheapest route and warns', () => {
    test('a target walled in by foreign groups returns a route plus a warning', () => {
        const ring = [group(rect(4000, 3000, 400, 5000)), group(rect(4000, 3000, 2000, 400)), group(rect(4000, 7600, 2000, 400)), group(rect(5600, 3000, 400, 5000))];
        const source = screenAt(0, 5000);
        const target = screenAt(4800, 5000);
        const e = ends(source, target);
        const plans = planRoutes({ gutter: 307, limits: [undefined], screens: [source, target], groups: ring }, [{ id: 'walled', ends: e }]);
        const plan = plans[0] as Plan;
        expect(plan.route).not.toBeNull();
        expect(plan.error).toBeNull();
        expect(plan.warning).toMatch(/group/);
        expect(ring.map(groupRectOf).length).toBe(4);
        expect(crossed(plan.route as Route, e, ring)).toBeGreaterThan(0);
    });
});

describe('performance', () => {
    test('24 long arrows across 20 groups and 200 screens plan in under 200 ms', () => {
        const groups: GroupRect[] = [];
        const screens: Rect[] = [];
        const cell = (col: number, row: number, k: number): Rect => screenAt(col * 3600 + 200 + (k % 5) * 600, row * 3200 + 300 + Math.floor(k / 5) * 1000);
        for (let row = 0; row < 4; row++) {
            for (let col = 0; col < 5; col++) {
                groups.push(group(rect(col * 3600, row * 3200, 3400, 2400)));
                for (let k = 0; k < 10; k++) screens.push(cell(col, row, k));
            }
        }
        expect(screens.length).toBe(200);
        const pairs: [Rect, Rect][] = [];
        for (let row = 0; row < 4; row++) for (let col = 0; col < 3; col++) for (let k = 0; k < 2; k++) pairs.push([cell(col, row, 4 + k), cell(col + 2, (row + 2) % 4, k)]);
        const items = pairs.map(([s, t], i) => ({ id: `p${i}`, ends: ends(s, t) }));
        const cfg: PlanConfig = { gutter: 207, limits: items.map(() => undefined), screens, rowGap: 260, groups };
        const start = performance.now();
        const plans = planRoutes(cfg, items);
        const ms = performance.now() - start;
        console.log(`perf: ${items.length} arrows, 20 groups, 200 screens planned in ${ms.toFixed(1)} ms`);
        expect(plans.every((p) => p.route !== null)).toBe(true);
        const stillCrossing = plans.filter((p, i) => crossed(p.route as Route, (items[i] as (typeof items)[number]).ends, groups) > 0 && p.warning === undefined);
        expect(stillCrossing).toEqual([]);
        expect(ms).toBeLessThan(200);
    });
});
