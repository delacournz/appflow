import { describe, expect, test } from 'bun:test';

import { findOverlaps, resolveDelta } from './move-group-plan';

const at = { x: 1000, y: 2000 };

describe('resolveDelta', () => {
    test('absolute x and y give the distance from the current top-left', () => {
        expect(resolveDelta({ x: 1500, y: 1000 }, at)).toEqual({ ok: true, dx: 500, dy: -1000 });
    });
    test('one absolute axis leaves the other where it is', () => {
        expect(resolveDelta({ x: 1500 }, at)).toEqual({ ok: true, dx: 500, dy: 0 });
        expect(resolveDelta({ y: 2100 }, at)).toEqual({ ok: true, dx: 0, dy: 100 });
    });
    test('dx and dy are taken as they are', () => {
        expect(resolveDelta({ dx: -40, dy: 8 }, at)).toEqual({ ok: true, dx: -40, dy: 8 });
        expect(resolveDelta({ dy: 8 }, at)).toEqual({ ok: true, dx: 0, dy: 8 });
    });
    test('absolute and relative cannot be mixed', () => {
        const r = resolveDelta({ x: 1, dy: 2 }, at);
        expect(r.ok).toBe(false);
    });
    test('a call with no target is refused', () => {
        expect(resolveDelta({}, at).ok).toBe(false);
    });
});

describe('findOverlaps', () => {
    const moved = [{ x: 0, y: 0, width: 100, height: 100 }];
    test('reports groups whose footprint intersects the moved one', () => {
        const hits = findOverlaps(moved, [
            { id: 'near', name: 'Near', rect: { x: 50, y: 50, width: 100, height: 100 } },
            { id: 'far', name: 'Far', rect: { x: 500, y: 500, width: 10, height: 10 } },
        ], []);
        expect(hits).toEqual([{ id: 'near', name: 'Near', kind: 'overlaps' }]);
    });
    test('touching edges are not an overlap', () => {
        expect(findOverlaps(moved, [{ id: 'edge', name: 'Edge', rect: { x: 100, y: 0, width: 50, height: 50 } }], [])).toEqual([]);
    });
    test('a group that leaves an ancestor box is reported against it', () => {
        const hits = findOverlaps(moved, [], [{ id: 'p', name: 'Parent', rect: { x: -10, y: -10, width: 50, height: 500 } }]);
        expect(hits).toEqual([{ id: 'p', name: 'Parent', kind: 'outside-parent' }]);
    });
    test('a group inside every ancestor box is fine', () => {
        expect(findOverlaps(moved, [], [{ id: 'p', name: 'Parent', rect: { x: -10, y: -10, width: 500, height: 500 } }])).toEqual([]);
    });
});
