import { describe, expect, test } from 'bun:test';

import type { Pt, Rect } from './route';
import { routeClearOfScreens } from './route-clear';
import { screensCrossed, type GroupRect } from './route-avoid';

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
