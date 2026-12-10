import { describe, expect, test } from 'bun:test';

import type { Pt, Rect } from './route';
import { routeClearOfScreens, routeClearTask } from './route-clear';
import { drain } from './chunked';
import { groupsCrossed, screensCrossed, type GroupRect } from './route-avoid';

const r = (x: number, y: number, width = 393, height = 852): Rect => ({ x, y, width, height });
const pts = (...xy: number[]): Pt[] => xy.flatMap((v, i) => (i % 2 ? [] : [{ x: v, y: xy[i + 1] as number }]));
const orthogonal = (p: readonly Pt[]): boolean => p.every((q, i) => i === 0 || q.x === (p[i - 1] as Pt).x || q.y === (p[i - 1] as Pt).y);

describe('routeClearOfScreens', () => {
    const source = r(0, 0);
    const target = r(2800, 0);
    const blockers = [r(700, 0), r(1400, 0), r(2100, 0)];
    const screens = [source, target, ...blockers];
    const straight = pts(403, 426, 2790, 426);

    test('leaves a clear route alone', () => {
        const clear = pts(403, 426, 600, 426, 600, 1200, 2790, 1200, 2790, 426);
        expect(routeClearOfScreens({ points: clear, source, target, screens, groups: [], own: new Set() })).toBeNull();
    });

    test('routes a straight line around the screens in its way, orthogonally, keeping both ends', () => {
        const out = routeClearOfScreens({ points: straight, source, target, screens, groups: [], own: new Set() });
        expect(out).not.toBeNull();
        const route = out as Pt[];
        expect(route[0]).toEqual({ x: 403, y: 426 });
        expect(route[route.length - 1]).toEqual({ x: 2790, y: 426 });
        expect(orthogonal(route)).toBe(true);
        expect(screensCrossed(route, screens, [source, target])).toBe(0);
    });

    test('a link to a screen on the left runs left only outside every group box', () => {
        const groupA: GroupRect = { box: r(-100, -100, 1300, 1050), title: r(-100, -150, 1300, 50) };
        const groupB: GroupRect = { box: r(1300, -100, 1300, 1050), title: r(1300, -150, 1300, 50) };
        const src = r(1500, 0);
        const dst = r(0, 0);
        const all = [src, dst, r(700, 0), r(2200, 0)];
        const back = pts(1893, 426, 1950, 426, 1950, 500, -60, 500, -60, 426, 0, 426);
        const out = routeClearOfScreens({ points: back, source: src, target: dst, screens: all, groups: [groupA, groupB], own: new Set([0, 1]) });
        expect(out).not.toBeNull();
        const route = out as Pt[];
        for (const [i, p] of route.entries()) {
            const q = route[i - 1];
            if (q && p.x < q.x) {
                const y = p.y;
                expect(y < -150 || y > 950).toBe(true);
            }
        }
        expect(route[route.length - 2]?.x).toBeLessThan(0);
        expect(screensCrossed(route, all, [src, dst])).toBe(0);
        expect(orthogonal(route)).toBe(true);
    });

    test('gives up on a screen walled in on every side', () => {
        const wall = [r(-300, -300, 1000, 200), r(-300, 1000, 1000, 200), r(-300, -100, 200, 1100), r(500, -100, 200, 1100)];
        const inner = r(0, 0, 400, 400);
        const out = routeClearOfScreens({ points: pts(-250, 200, 5000, 200), source: r(-350, 100, 100, 200), target: r(5000, 100, 100, 200), screens: [...wall, inner], groups: [], own: new Set() });
        expect(out === null || screensCrossed(out, [...wall, inner], [r(-350, 100, 100, 200), r(5000, 100, 100, 200)]) === 0).toBe(true);
    });
});

describe('a line that cannot arrive the strict way', () => {
    const groupBox: GroupRect = { box: r(-100, -100, 1600, 1050), title: r(-100, -150, 1600, 50) };
    const src = r(3000, 0);
    const dst = r(0, 0);
    const wall = [r(700, 0), r(1400, 0), r(2100, 0), r(2500, 0)];
    const all = [src, dst, ...wall];
    const enterFromRight = pts(3393, 426, 450, 426, 393, 426);

    test('its head enters the right edge moving left inside the target group: still takes a clear route', () => {
        const out = routeClearOfScreens({ points: enterFromRight, source: src, target: dst, screens: all, groups: [groupBox], own: new Set([0]) });
        expect(out).not.toBeNull();
        const route = out as Pt[];
        expect(screensCrossed(route, all, [src, dst])).toBe(0);
        expect(orthogonal(route)).toBe(true);
        expect(route[route.length - 1]).toEqual({ x: 393, y: 426 });
    });

    test('a target with no way in at all keeps screens out of the way or gives up', () => {
        const walled = [r(-300, -300, 1000, 200), r(-300, 1000, 1000, 200), r(-300, -100, 200, 1100), r(500, -100, 200, 1100)];
        const inner = r(0, 0, 400, 400);
        const out = routeClearOfScreens({ points: pts(-250, 200, 5000, 200), source: r(-350, 100, 100, 200), target: r(5000, 100, 100, 200), screens: [...walled, inner], groups: [], own: new Set() });
        expect(out === null || screensCrossed(out, [...walled, inner], [r(-350, 100, 100, 200), r(5000, 100, 100, 200)]) === 0).toBe(true);
    });
});

describe('a line that crosses only group boxes', () => {
    const boxA: GroupRect = { box: r(-100, -100, 600, 1050), title: r(-100, -150, 600, 50) };
    const boxB: GroupRect = { box: r(1200, -100, 600, 1050), title: r(1200, -150, 600, 50) };
    const boxC: GroupRect = { box: r(2600, -100, 600, 1050), title: r(2600, -150, 600, 50) };
    const src = r(0, 0);
    const dst = r(2700, 0);
    const mid = r(1300, 0);
    const all = [src, dst, mid];
    const through = pts(403, 426, 2690, 426);

    test('is redrawn through the gutters around the foreign box, clear of every screen', () => {
        const groups = [boxA, boxB, boxC];
        const own = new Set([0, 2]);
        expect(screensCrossed(through, all, [src, dst])).toBe(1);
        const lineOnly = [r(1300, 4000)];
        expect(groupsCrossed(through, groups, own)).toBe(1);
        const out = routeClearOfScreens({ points: through, source: src, target: dst, screens: [src, dst, ...lineOnly], groups, own });
        expect(out).not.toBeNull();
        expect(groupsCrossed(out as Pt[], groups, own)).toBe(0);
    });

    test('is left alone when no route crosses fewer boxes', () => {
        const groups = [boxA, { box: r(-5000, -5000, 20000, 20000), title: r(-5000, -5050, 20000, 50) }];
        const out = routeClearOfScreens({ points: through, source: src, target: dst, screens: [src, dst], groups, own: new Set([0]) });
        expect(out).toBeNull();
    });
});

describe('routeClearTask', () => {
    function irregularBoard(): { screens: Rect[]; src: Rect; dst: Rect } {
        let seed = 7;
        const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
        const screens: Rect[] = [];
        for (let i = 0; i < 211; i++) {
            const x = Math.round(rnd() * 22000);
            const y = Math.round(rnd() * 12000);
            if (x > 20500 && y > 10500) continue;
            screens.push(r(x, y));
        }
        for (let k = 0; k < 36; k++) screens.push(r(3000 + k * 500 + Math.round(rnd() * 50), 11700 + Math.round(rnd() * 80)));
        const src = r(22000, 11800);
        const dst = r(952, 12000);
        screens.push(src, dst);
        return { screens, src, dst };
    }

    test('yields between chunks and ends with the same line a synchronous run gives', () => {
        const { screens, src, dst } = irregularBoard();
        const pointsIn = pts(22393, 12200, 892, 12200, 892, 12400, 952, 12400);
        const input = { points: pointsIn, source: src, target: dst, screens, groups: [], own: new Set<number>() };
        const task = routeClearTask(input);
        let yields = 0;
        let step = task.next();
        while (!step.done) {
            yields++;
            step = task.next();
        }
        expect(yields).toBeGreaterThan(10);
        expect(step.value).toEqual(drain(routeClearTask(input)));
    });

    test('a failed strict search on a 211-screen board stays cheap and still ends clear', () => {
        const { screens, src, dst } = irregularBoard();
        const box: GroupRect = { box: r(700, 11800, 1500, 1300), title: r(700, 11760, 300, 40) };
        const pointsIn = pts(22393, 12200, 1400, 12200, 1400, 12400, 1345, 12400);
        const start = performance.now();
        const out = routeClearOfScreens({ points: pointsIn, source: src, target: dst, screens, groups: [box], own: new Set([0]) });
        expect(performance.now() - start).toBeLessThan(2000);
        expect(out).not.toBeNull();
        expect(screensCrossed(out as Pt[], screens, [src, dst])).toBe(0);
    });
});

describe('a line whose first point outside the source sits inside another screen', () => {
    const source = r(3000, 0);
    const below = r(3000, 1112);
    const target = r(0, 0);
    const screens = [source, below, target, r(3700, 0), r(3700, 1112)];
    const through = pts(3300, 300, 3300, 1500, -50, 1500, -50, 426, 0, 426);

    test('leaves the source by another side and avoids every screen', () => {
        const out = routeClearOfScreens({ points: through, source, target, screens, groups: [], own: new Set() });
        expect(out).not.toBeNull();
        const route = out as Pt[];
        expect(route[0]).toEqual({ x: 3300, y: 300 });
        expect(orthogonal(route)).toBe(true);
        expect(screensCrossed(route, screens, [source, target])).toBe(0);
    });
});

describe('a line that runs through the screen below before it leaves the source column', () => {
    const source = r(3000, 0);
    const target = r(0, 0);
    const screens = [source, r(3000, 1112), target, r(3700, 0), r(3700, 1112)];
    const through = pts(3300, 300, 3300, 2200, -50, 2200, -50, 426, 0, 426);

    test('does not keep the stretch through that screen', () => {
        const out = routeClearOfScreens({ points: through, source, target, screens, groups: [], own: new Set() });
        expect(out).not.toBeNull();
        expect(screensCrossed(out as Pt[], screens, [source, target])).toBe(0);
    });
});
