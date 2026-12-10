import { describe, expect, test } from 'bun:test';

import { boardFingerprint, parseStamp, stampJson, stampKey, type BoardPlanInputs } from './plan-stamp';
import type { Pt, Rect } from './route';
import type { Endpoints } from './route-plan';

const rect = (x: number, y: number, width = 393, height = 852): Rect => ({ x, y, width, height });
const inputs: BoardPlanInputs = {
    gutter: 307,
    rowGap: 260,
    screens: [rect(0, 0), rect(700, 0)],
    groups: [{ box: rect(-100, -100, 1400, 1100), title: rect(-100, -180, 1400, 80) }],
    boxes: [{ ...rect(-100, -100, 1400, 1100), strokeWeight: 4 }],
    titles: [rect(-90, -170, 300, 50)],
};
const ends: Endpoints = { source: rect(0, 0), target: rect(700, 0), trigger: null, triggerMissing: false, exit: 'side' };
const points: Pt[] = [{ x: 393, y: 426 }, { x: 700, y: 426 }];
const dot: Pt = { x: 393, y: 426 };

describe('boardFingerprint', () => {
    test('is stable for the same board', () => {
        expect(boardFingerprint(inputs)).toBe(boardFingerprint({ ...inputs, screens: [...inputs.screens] }));
    });

    test('changes when a screen, a group, a stroke, a title or the spacing moves', () => {
        const base = boardFingerprint(inputs);
        expect(boardFingerprint({ ...inputs, screens: [rect(0, 0), rect(700, 1)] })).not.toBe(base);
        expect(boardFingerprint({ ...inputs, groups: [{ box: rect(-100, -100, 1401, 1100), title: rect(-100, -180, 1400, 80) }] })).not.toBe(base);
        expect(boardFingerprint({ ...inputs, boxes: [{ ...rect(-100, -100, 1400, 1100), strokeWeight: 6 }] })).not.toBe(base);
        expect(boardFingerprint({ ...inputs, titles: [rect(-90, -170, 301, 50)] })).not.toBe(base);
        expect(boardFingerprint({ ...inputs, gutter: 300 })).not.toBe(base);
    });

    test('ignores float noise below a tenth of a pixel', () => {
        expect(boardFingerprint({ ...inputs, screens: [rect(0.01, 0), rect(700, 0)] })).toBe(boardFingerprint(inputs));
    });
});

describe('stampKey', () => {
    const fp = boardFingerprint(inputs);
    const key = stampKey(fp, ends, undefined, points, dot);

    test('holds while nothing it depends on changes', () => {
        expect(stampKey(fp, { ...ends }, undefined, points.map((p) => ({ ...p })), { ...dot })).toBe(key);
    });

    test('goes stale when an end, the line, the dot, the limit or the board changes', () => {
        expect(stampKey(fp, { ...ends, target: rect(700, 12) }, undefined, points, dot)).not.toBe(key);
        expect(stampKey(fp, { ...ends, trigger: rect(10, 10, 50, 50) }, undefined, points, dot)).not.toBe(key);
        expect(stampKey(fp, { ...ends, exit: 'bottom' }, undefined, points, dot)).not.toBe(key);
        expect(stampKey(fp, ends, 900, points, dot)).not.toBe(key);
        expect(stampKey(fp, ends, undefined, [{ x: 393, y: 426 }, { x: 700, y: 430 }], dot)).not.toBe(key);
        expect(stampKey(fp, ends, undefined, points, { x: 393, y: 400 })).not.toBe(key);
        expect(stampKey(boardFingerprint({ ...inputs, gutter: 1 }), ends, undefined, points, dot)).not.toBe(key);
    });
});

describe('parseStamp', () => {
    test('round-trips a stamp with and without a warning', () => {
        expect(parseStamp(stampJson({ v: 1, key: 'abc' }))).toEqual({ v: 1, key: 'abc' });
        expect(parseStamp(stampJson({ v: 1, key: 'abc', warning: 'line crosses a screen' }))).toEqual({ v: 1, key: 'abc', warning: 'line crosses a screen' });
    });

    test('rejects empty, foreign and broken data', () => {
        expect(parseStamp('')).toBeNull();
        expect(parseStamp('not json')).toBeNull();
        expect(parseStamp('[]')).toBeNull();
        expect(parseStamp('{"v":2,"key":"a"}')).toBeNull();
        expect(parseStamp('{"v":1}')).toBeNull();
    });
});
