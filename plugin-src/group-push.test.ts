import { describe, expect, test } from 'bun:test';

import { beyondCap, planGroupPush, type PushGroup } from './group-push';
import { unionRect, type Rect } from './rect';

const metrics = { padding: 40, strokeWeight: 2, titleSize: 20 };
const r = (x: number, y: number, width = 100, height = 100): Rect => ({ x, y, width, height });
const g = (id: string, screenIds: string[], parentId?: string): PushGroup => ({ id, screenIds, metrics, layout: { originX: 0, originY: 0 }, ...(parentId ? { parentId } : {}) });
const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const whole = (p: ReturnType<typeof planGroupPush>, id: string): Rect => {
    const b = p.boxes.get(id)!;
    return unionRect([b.box, b.title]) as Rect;
};
const noOverlap = (p: ReturnType<typeof planGroupPush>, ids: string[]): boolean => ids.every((a, i) => ids.slice(i + 1).every((b) => !hit(whole(p, a), whole(p, b))));

describe('planGroupPush', () => {
    test('moves nothing when no box touches another', () => {
        const p = planGroupPush([g('a', ['a1']), g('b', ['b1'])], new Map([['a1', r(0, 0)], ['b1', r(1000, 0)]]), []);
        expect(p.screens.size).toBe(0);
        expect(p.settled).toBe(true);
    });

    test('a child that widens its parent pushes the parent sibling right, cascading into the next one', () => {
        const groups = [g('p', ['p1']), g('k', ['k1', 'k2'], 'p'), g('s', ['s1']), g('t', ['t1'])];
        const contents = new Map([['p1', r(0, 0)], ['k1', r(0, 400)], ['k2', r(300, 400)], ['s1', r(450, 0)], ['t1', r(700, 0)]]);
        const p = planGroupPush(groups, contents, []);
        expect(p.settled).toBe(true);
        expect(noOverlap(p, ['p', 's', 't'])).toBe(true);
        expect(p.screens.get('s1')?.dx).toBeGreaterThan(0);
        expect(p.screens.get('t1')?.dx).toBeGreaterThan(0);
        expect(p.layouts.has('s')).toBe(true);
    });

    test('a push that overlaps on both axes goes the shorter way and nothing moves up or left', () => {
        const groups = [g('a', ['a1', 'a2']), g('b', ['b1'])];
        const contents = new Map([['a1', r(0, 0)], ['a2', r(0, 300)], ['b1', r(80, 250)]]);
        const p = planGroupPush(groups, contents, []);
        expect(noOverlap(p, ['a', 'b'])).toBe(true);
        for (const d of [...p.screens.values()]) expect(d.dx >= 0 && d.dy >= 0).toBe(true);
    });

    test('arrows between pushed screens move with them: the box stays tight instead of stretching back over the old line', () => {
        const groups = [g('a', ['a1', 'a2']), g('b', ['b1', 'b2'])];
        const contents = new Map([['a1', r(0, 0)], ['a2', r(150, 0)], ['b1', r(250, 0)], ['b2', r(400, 0)]]);
        const arrows = [{ from: 'b1', to: 'b2', rects: [r(350, 40, 50, 20)] }];
        const p = planGroupPush(groups, contents, arrows);
        expect(p.settled).toBe(true);
        expect(p.passes).toBeLessThanOrEqual(2);
        const a = whole(p, 'a');
        const b = whole(p, 'b');
        expect(b.x - (a.x + a.width)).toBeLessThan(60);
    });

    test('a grandchild that widens its parent and grandparent pushes the grandparent sibling, and the whole subtree stays inside', () => {
        const groups = [g('gp', ['gp1']), g('p', ['p1'], 'gp'), g('c', ['c1', 'c2'], 'p'), g('s', ['s1'])];
        const contents = new Map([['gp1', r(0, 0)], ['p1', r(0, 400)], ['c1', r(0, 800)], ['c2', r(300, 800)], ['s1', r(500, 0)]]);
        const p = planGroupPush(groups, contents, []);
        expect(p.settled).toBe(true);
        expect(noOverlap(p, ['gp', 's'])).toBe(true);
        expect(p.screens.get('s1')?.dx).toBeGreaterThan(0);
        const [gp, pp, c] = ['gp', 'p', 'c'].map((id) => whole(p, id));
        const inside = (o: Rect, i: Rect) => i.x >= o.x && i.y >= o.y && i.x + i.width <= o.x + o.width && i.y + i.height <= o.y + o.height;
        expect(inside(gp as Rect, pp as Rect) && inside(pp as Rect, c as Rect)).toBe(true);
    });

    test('a pushed middle group carries every descendant and their grid origins', () => {
        const groups = [g('a', ['a1', 'a2']), g('m', ['m1'], undefined), g('k', ['k1'], 'm'), g('kk', ['kk1'], 'k')];
        const contents = new Map([['a1', r(0, 0)], ['a2', r(300, 0)], ['m1', r(200, 0)], ['k1', r(200, 300)], ['kk1', r(200, 600)]]);
        const p = planGroupPush(groups, contents, []);
        expect(p.settled).toBe(true);
        const d = p.screens.get('m1');
        expect((d?.dx ?? 0) + (d?.dy ?? 0)).toBeGreaterThan(0);
        expect(p.screens.get('k1')).toEqual(d);
        expect(p.screens.get('kk1')).toEqual(d);
        expect([...p.groupIds].sort()).toEqual(['k', 'kk', 'm']);
        expect(p.screens.has('a1')).toBe(false);
    });
});

describe('beyondCap', () => {
    test('counts both axes against the limit', () => {
        expect(beyondCap({ dx: 1000, dy: 400 })).toBe(false);
        expect(beyondCap({ dx: 1000, dy: 600 })).toBe(true);
        expect(beyondCap({ dx: -900, dy: 700 }, 1500)).toBe(true);
        expect(beyondCap({ dx: 0, dy: 0 }, 0)).toBe(false);
    });
});
