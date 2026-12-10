import { describe, expect, test } from 'bun:test';

import { sameNetwork, sameRoute } from './route-diff';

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

describe('sameNetwork', () => {
    const vertex = (x: number, y: number, strokeCap: string = 'NONE') => ({ x, y, strokeCap, strokeJoin: 'MITER', cornerRadius: 20 });
    const net = { vertices: [vertex(0, 0), vertex(100, 0, 'ARROW_LINES'), vertex(40, -4, 'ROUND'), vertex(48, 0, 'ROUND'), vertex(40, 4, 'ROUND')], segments: [{ start: 0, end: 1 }, { start: 2, end: 3 }, { start: 3, end: 4 }] };

    test('an identical network, chevrons included, is the same', () => {
        expect(sameNetwork(net, JSON.parse(JSON.stringify(net)))).toBe(true);
    });
    test('float noise inside the tolerance is the same', () => {
        expect(sameNetwork({ ...net, vertices: net.vertices.map((v) => ({ ...v, x: v.x + 0.3 })) }, net)).toBe(true);
    });
    test('a moved vertex differs', () => {
        expect(sameNetwork({ ...net, vertices: net.vertices.map((v, i) => (i === 1 ? { ...v, y: 3 } : v)) }, net)).toBe(false);
    });
    test('a moved chevron differs', () => {
        expect(sameNetwork({ ...net, vertices: net.vertices.map((v, i) => (i === 3 ? { ...v, x: 60 } : v)) }, net)).toBe(false);
    });
    test('a different cap, vertex count or segment differs', () => {
        expect(sameNetwork({ ...net, vertices: net.vertices.map((v, i) => (i === 1 ? { ...v, strokeCap: 'NONE' } : v)) }, net)).toBe(false);
        expect(sameNetwork({ ...net, vertices: net.vertices.slice(0, 4) }, net)).toBe(false);
        expect(sameNetwork({ ...net, segments: [{ start: 0, end: 1 }, { start: 2, end: 3 }, { start: 4, end: 3 }] }, net)).toBe(false);
    });
    test('a network with regions never matches', () => {
        expect(sameNetwork({ ...net, regions: [{ loops: [[0, 1]] }] } as never, net)).toBe(false);
    });
});
