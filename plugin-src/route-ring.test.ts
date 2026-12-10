import { describe, expect, test } from 'bun:test';

import type { Rect } from './route';
import { groupsCrossed, ownGroups, screensCrossed, type GroupRect } from './route-avoid';
import { planRoutes, planRoutesSticky, type Endpoints, type PlanConfig } from './route-plan';

const rect = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height });
const group = (box: Rect): GroupRect => ({ box, title: rect(box.x, box.y - 80, box.width, 80) });
const screenAt = (x: number, y: number): Rect => rect(x, y, 393, 852);
const ends = (source: Rect, target: Rect): Endpoints => ({ source, target, trigger: null, triggerMissing: false, exit: 'side' });

/** Four groups in a row, packed so the gaps between boxes are narrower than a lane: a link from the last to the first has no corridor between them. */
function board() {
    const groups: GroupRect[] = [];
    const screens: Rect[] = [];
    const cols = [0, 1, 2, 3];
    for (const c of cols) {
        const x = c * 1700;
        groups.push(group(rect(x, 100, 1500, 2400)));
        for (const col of [0, 1]) for (const row of [0, 1, 2]) screens.push(screenAt(x + 100 + col * 700, 200 + row * 1000 + (c === 1 ? 40 : 0)));
    }
    return { groups, screens };
}

const configOf = (screens: Rect[], groups: GroupRect[], count: number): PlanConfig => ({
    gutter: 307,
    limits: Array.from({ length: count }, () => undefined),
    screens,
    rowGap: 260,
    boxes: groups.map((g) => g.box),
    titles: groups.map((g) => g.title),
    groups,
});

describe('a long link to the left across foreign groups', () => {
    const { groups, screens } = board();
    const source = screens[18] as Rect;
    const target = screens[0] as Rect;
    const item = { id: 'back', ends: ends(source, target) };

    test('crosses no foreign group box and no screen, with no warning', () => {
        const [plan] = planRoutes(configOf(screens, groups, 1), [item]);
        const route = plan?.route;
        expect(route).not.toBeNull();
        const points = route?.points ?? [];
        expect(screensCrossed(points, screens, [source, target])).toBe(0);
        expect(groupsCrossed(points, groups, ownGroups(source, target, groups))).toBe(0);
        expect(plan?.warning).toBeUndefined();
    });

    test('a sticky pass that re-plans it gives the same clear route', () => {
        const { plans } = planRoutesSticky(configOf(screens, groups, 1), [item], new Map(), new Set(['back']));
        const points = plans[0]?.route?.points ?? [];
        expect(screensCrossed(points, screens, [source, target])).toBe(0);
        expect(groupsCrossed(points, groups, ownGroups(source, target, groups))).toBe(0);
    });
});

describe('an arrow nothing can route clear', () => {
    const walls = [group(rect(560, -400, 80, 2100)), group(rect(1160, -400, 80, 2100)), group(rect(560, -400, 680, 80)), group(rect(560, 1620, 680, 80))];
    const screens = [screenAt(0, 200), screenAt(700, 200)];
    const [source, target] = screens as [Rect, Rect];
    const item = { id: 'stuck', ends: ends(source, target) };
    const cfg = { ...configOf(screens, walls, 1) };
    const drawn = { points: [{ x: 393, y: 626 }, { x: 700, y: 626 }], dot: { x: 393, y: 626 } };
    const hints = new Map([['stuck', drawn]]);
    const warning = 'line crosses a flow group box and no corridor avoids it';

    test('is reported as crossing so a stamp can be written', () => {
        const plan = planRoutesSticky(cfg, [item], hints, new Set(['stuck']));
        expect(plan.crossing).toEqual(['stuck']);
    });

    test('a settled arrow keeps its drawn line without being planned, and repeats its warning', () => {
        const plan = planRoutesSticky(cfg, [item], hints, new Set(), new Map([['stuck', warning]]));
        expect(plan.kept).toEqual(['stuck']);
        expect(plan.crossing).toEqual([]);
        expect(plan.plans[0]?.route?.points).toEqual(drawn.points);
        expect(plan.plans[0]?.warning).toBe(warning);
    });

    test('naming it as changed plans it again even when settled', () => {
        const plan = planRoutesSticky(cfg, [item], hints, new Set(['stuck']), new Map([['stuck', warning]]));
        expect(plan.kept).toEqual([]);
    });

    test('without a stamp a crossing arrow is planned again every pass', () => {
        const plan = planRoutesSticky(cfg, [item], hints);
        expect(plan.kept).toEqual([]);
    });
});
