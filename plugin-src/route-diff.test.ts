import { describe, expect, test } from 'bun:test';

import { sameRoute } from './route-diff';

const planned = { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }], dot: { x: 5, y: 0 } };

describe('sameRoute', () => {
    test('same within tolerance', () => {
        expect(sameRoute({ points: [{ x: 0.4, y: -0.3 }, { x: 100, y: 0.5 }], dot: { x: 5, y: 0 } }, planned)).toBe(true);
    });
    test('a point beyond tolerance differs', () => {
        expect(sameRoute({ points: [{ x: 0, y: 0 }, { x: 100, y: 0.6 }], dot: { x: 5, y: 0 } }, planned)).toBe(false);
    });
    test('a moved dot differs', () => {
        expect(sameRoute({ points: planned.points, dot: { x: 5, y: 3 } }, planned)).toBe(false);
    });
    test('a different point count differs', () => {
        expect(sameRoute({ points: [{ x: 0, y: 0 }], dot: planned.dot }, planned)).toBe(false);
    });
    test('nothing drawn differs', () => {
        expect(sameRoute(null, planned)).toBe(false);
    });
});
