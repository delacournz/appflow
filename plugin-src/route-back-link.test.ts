import { describe, expect, test } from 'bun:test';

import { planRoutes, type Endpoints } from './route-plan';
import type { Pt, Rect, Route } from './route';
import { screensCrossed, type GroupRect } from './route-avoid';

/**
 * A long link back to the left across a row of groups (a verification step that returns to an earlier flow). Every screen is a hard
 * obstacle: the line may run left only in the gutters outside the group boxes, and never through a screen that is not an end.
 */
const W = 393;
const H = 852;
const cell = (col: number, row: number): Rect => ({ x: col * 700, y: row * 1500, width: W, height: H });
const ends = (source: Rect, target: Rect): Endpoints => ({ source, target, trigger: null, triggerMissing: false, exit: 'side' });
const box = (cols: [number, number], row: number): GroupRect => {
    const x = cols[0] * 700 - 120;
    const width = (cols[1] - cols[0]) * 700 + W + 240;
    const y = row * 1500 - 160;
    return { box: { x, y, width, height: H + 320 }, title: { x, y: y - 56, width, height: 56 } };
};

describe('a link back across a row of groups', () => {
    const rows = [0, 1];
    const gutter: Rect[] = [0, 1, 2, 3, 4, 5, 6, 7].map((c) => ({ x: c * 700 + (c > 3 ? 700 : 0), y: 900, width: W, height: 200 }));
    const screens: Rect[] = rows.flatMap((r) => [0, 1, 2, 3, 4, 5, 6, 7].map((c) => cell(c + (c > 3 ? 1 : 0), r))).concat(gutter);
    const groups = rows.flatMap((r) => [box([0, 3], r), box([5, 8], r)]);

    test('the planned line crosses no screen and runs left only outside the boxes', () => {
        const source = cell(8, 0);
        const target = cell(0, 0);
        const [plan] = planRoutes({ gutter: 307, limits: [undefined], screens, rowGap: 260, groups, boxes: groups.map((g) => g.box), titles: groups.map((g) => g.title) }, [{ id: 'back', ends: ends(source, target) }]);
        const route = plan?.route as Route;
        expect(route).not.toBeNull();
        if (process.env.DBG) console.log(JSON.stringify(route.points), route.kind);
        expect(screensCrossed(route.points, screens, [source, target])).toBe(0);
        const pts: Pt[] = route.points;
        for (const [i, p] of pts.entries()) {
            const q = pts[i - 1];
            if (!q || p.x >= q.x) continue;
            const y = p.y;
            const inBox = groups.some((g) => y > g.box.y + 1 && y < g.box.y + g.box.height - 1 && Math.min(p.x, q.x) < g.box.x + g.box.width && Math.max(p.x, q.x) > g.box.x);
            expect(inBox).toBe(false);
        }
    });
});
