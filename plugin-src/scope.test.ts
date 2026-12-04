import { describe, expect, test } from 'bun:test';
import { DEFERRED_TAG, SCOPE_COLORS, badgeSpecFor, deferredGroupIds, effectiveScope, parseScope, scopeFromInput, scopeLook } from './scope';
import { BADGE_SPECS } from './screen-status';

const STYLE = { color: '#FFFFFF', strokeWeight: 12 };
const NOW = '2026-12-04T00:00:00.000Z';

describe('parseScope', () => {
    test('reads in-scope and deferred', () => {
        expect(parseScope({ kind: 'in-scope' })).toEqual({ kind: 'in-scope' });
        expect(parseScope({ kind: 'deferred', milestone: 'M3', note: 'next year' })).toEqual({ kind: 'deferred', milestone: 'M3', note: 'next year' });
        expect(parseScope({ kind: 'deferred' })).toEqual({ kind: 'deferred', milestone: null, note: null });
    });
    test('rejects junk', () => {
        expect(parseScope(undefined)).toBeNull();
        expect(parseScope({ kind: 'later' })).toBeNull();
        expect(parseScope('deferred')).toBeNull();
        expect(parseScope({ kind: 'deferred', milestone: 3 })).toBeNull();
    });
});

describe('scopeFromInput', () => {
    test('absent leaves the scope alone, null clears it', () => {
        expect(scopeFromInput(undefined)).toEqual({ ok: true, value: undefined });
        expect(scopeFromInput(null)).toEqual({ ok: true, value: null });
    });
    test('takes a kind string or an object, trimming text', () => {
        expect(scopeFromInput('in-scope')).toEqual({ ok: true, value: { kind: 'in-scope' } });
        expect(scopeFromInput('deferred')).toEqual({ ok: true, value: { kind: 'deferred', milestone: null, note: null } });
        expect(scopeFromInput({ kind: 'deferred', milestone: ' M3 ', note: '  ' })).toEqual({ ok: true, value: { kind: 'deferred', milestone: 'M3', note: null } });
    });
    test('refuses an unknown kind or a long milestone', () => {
        expect(scopeFromInput('soon').ok).toBe(false);
        expect(scopeFromInput({ kind: 'deferred', milestone: 'x'.repeat(41) }).ok).toBe(false);
        expect(scopeFromInput({ kind: 'in-scope', milestone: 'M3' }).ok).toBe(false);
    });
});

describe('effectiveScope', () => {
    const groups = new Map([
        ['p', { scope: { kind: 'deferred' as const, milestone: 'M3', note: null } }],
        ['q', {}],
    ]);
    test('own scope wins', () => {
        expect(effectiveScope({ scope: { kind: 'in-scope' }, parentId: 'p' }, groups)).toEqual({ kind: 'in-scope' });
    });
    test('a child without one inherits its parent', () => {
        expect(effectiveScope({ parentId: 'p' }, groups)).toEqual({ kind: 'deferred', milestone: 'M3', note: null });
    });
    test('none anywhere is undefined', () => {
        expect(effectiveScope({ parentId: 'q' }, groups)).toBeUndefined();
        expect(effectiveScope({}, groups)).toBeUndefined();
    });
});

describe('deferredGroupIds', () => {
    test('deferred groups and the children that inherit it', () => {
        const d = { kind: 'deferred' as const, milestone: null, note: null };
        const ids = deferredGroupIds([
            { id: 'a', scope: d },
            { id: 'b', parentId: 'a' },
            { id: 'c', parentId: 'a', scope: { kind: 'in-scope' } },
            { id: 'e' },
        ]);
        expect([...ids].sort()).toEqual(['a', 'b']);
    });
});

describe('scopeLook', () => {
    test('no scope keeps the style colour, solid, no tag', () => {
        expect(scopeLook(undefined, STYLE)).toEqual({ stroke: '#FFFFFF', dash: [], tag: null });
    });
    test('in scope is a solid green line', () => {
        expect(scopeLook({ kind: 'in-scope' }, STYLE)).toEqual({ stroke: SCOPE_COLORS['in-scope'], dash: [], tag: null });
    });
    test('deferred is a dashed orange line with a Deferred tag', () => {
        expect(scopeLook({ kind: 'deferred', milestone: 'M3', note: null }, STYLE)).toEqual({ stroke: SCOPE_COLORS.deferred, dash: [48, 24], tag: DEFERRED_TAG });
        expect(DEFERRED_TAG).toBe('Deferred');
    });
});

describe('badgeSpecFor', () => {
    const built = { status: 'built' as const, verifiedAt: NOW, commit: null, confidence: 'static' as const, notes: null };
    test('not deferred is the plain spec', () => {
        expect(badgeSpecFor({ status: 'not-built' }, false)).toEqual(BADGE_SPECS['not-built']);
        expect(badgeSpecFor(built, false)).toEqual(BADGE_SPECS.built);
    });
    test('deferred and not built reads Deferred in orange', () => {
        const s = badgeSpecFor({ status: 'not-built' }, true);
        expect(s.text).toBe('Deferred');
        expect(s.fill).toEqual({ r: 0xf9 / 255, g: 0x73 / 255, b: 0x16 / 255 });
    });
    test('built or drift keeps its colours and gains a suffix', () => {
        expect(badgeSpecFor(built, true)).toEqual({ ...BADGE_SPECS.built, text: 'Built · Deferred' });
        expect(badgeSpecFor({ status: 'drift', verifiedAt: NOW, commit: null, notes: 'x' }, true).text).toBe('Drift · Deferred');
    });
});
