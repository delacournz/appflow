import { describe, expect, test } from 'bun:test';
import type { GroupScope } from './flowmeta';
import { DEFERRED_TAG, SCOPE_COLORS, WIP_TAG, badgeNeedsRedraw, badgeSpecFor, deferredGroupIds, effectiveScope, parseScope, scopeFromInput, scopeLook } from './scope';
import { BADGE_SPECS } from './screen-status';

const STYLE = { color: '#FFFFFF', strokeWeight: 12 };
const NOW = '2026-12-04T00:00:00.000Z';

describe('parseScope', () => {
    test('reads confirmed, wip and deferred; in-scope is an alias of confirmed', () => {
        expect(parseScope({ kind: 'confirmed' })).toEqual({ kind: 'confirmed' });
        expect(parseScope({ kind: 'in-scope' })).toEqual({ kind: 'confirmed' });
        expect(parseScope({ kind: 'wip' })).toEqual({ kind: 'wip', note: null });
        expect(parseScope({ kind: 'wip', note: 'review' })).toEqual({ kind: 'wip', note: 'review' });
        expect(parseScope({ kind: 'wip', note: 3 })).toBeNull();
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
        expect(scopeFromInput('in-scope')).toEqual({ ok: true, value: { kind: 'confirmed' } });
        expect(scopeFromInput('confirmed')).toEqual({ ok: true, value: { kind: 'confirmed' } });
        expect(scopeFromInput({ kind: 'in-scope' })).toEqual({ ok: true, value: { kind: 'confirmed' } });
        expect(scopeFromInput('wip')).toEqual({ ok: true, value: { kind: 'wip', note: null } });
        expect(scopeFromInput({ kind: 'wip', note: ' tweak ' })).toEqual({ ok: true, value: { kind: 'wip', note: 'tweak' } });
        expect(scopeFromInput('deferred')).toEqual({ ok: true, value: { kind: 'deferred', milestone: null, note: null } });
        expect(scopeFromInput({ kind: 'deferred', milestone: ' M3 ', note: '  ' })).toEqual({ ok: true, value: { kind: 'deferred', milestone: 'M3', note: null } });
    });
    test('refuses an unknown kind or a long milestone', () => {
        expect(scopeFromInput('soon').ok).toBe(false);
        expect(scopeFromInput({ kind: 'deferred', milestone: 'x'.repeat(41) }).ok).toBe(false);
        expect(scopeFromInput({ kind: 'in-scope', milestone: 'M3' }).ok).toBe(false);
        expect(scopeFromInput({ kind: 'confirmed', note: 'x' }).ok).toBe(false);
        expect(scopeFromInput({ kind: 'wip', milestone: 'M3' }).ok).toBe(false);
        const bad = scopeFromInput('soon');
        expect(!bad.ok && bad.error).toContain('confirmed');
        expect(!bad.ok && bad.error).toContain('wip');
    });
});

describe('effectiveScope', () => {
    const groups = new Map([
        ['p', { scope: { kind: 'deferred' as const, milestone: 'M3', note: null } }],
        ['q', {}],
    ]);
    test('own scope wins', () => {
        expect(effectiveScope({ scope: { kind: 'confirmed' }, parentId: 'p' }, groups)).toEqual({ kind: 'confirmed' });
    });
    test('a child without one inherits its parent', () => {
        expect(effectiveScope({ parentId: 'p' }, groups)).toEqual({ kind: 'deferred', milestone: 'M3', note: null });
    });
    test('a grandchild inherits from its grandparent, through a parent with none', () => {
        const tree = new Map<string, { scope?: GroupScope; parentId?: string }>([
            ['top', { scope: { kind: 'wip', note: null } }],
            ['mid', { parentId: 'top' }],
            ['own', { parentId: 'mid', scope: { kind: 'confirmed' } }],
            ['leaf', { parentId: 'own' }],
        ]);
        expect(effectiveScope({ parentId: 'mid' }, tree)).toEqual({ kind: 'wip', note: null });
        expect(effectiveScope({ parentId: 'own' }, tree)).toEqual({ kind: 'confirmed' });
        expect(effectiveScope({ parentId: 'leaf' }, tree)).toEqual({ kind: 'confirmed' });
    });
    test('a parent loop does not hang', () => {
        const loop = new Map<string, { scope?: GroupScope; parentId?: string }>([['p', { parentId: 'q' }], ['q', { parentId: 'p' }]]);
        expect(effectiveScope({ parentId: 'p' }, loop)).toBeUndefined();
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
            { id: 'c', parentId: 'a', scope: { kind: 'confirmed' } },
            { id: 'e' },
        ]);
        expect([...ids].sort()).toEqual(['a', 'b']);
    });
    test('deferral reaches every depth until a group sets its own scope', () => {
        const d = { kind: 'deferred' as const, milestone: null, note: null };
        const ids = deferredGroupIds([
            { id: 'a', scope: d },
            { id: 'b', parentId: 'a' },
            { id: 'c', parentId: 'b' },
            { id: 'd', parentId: 'c', scope: { kind: 'confirmed' } },
            { id: 'e', parentId: 'd' },
        ]);
        expect([...ids].sort()).toEqual(['a', 'b', 'c']);
    });
});

describe('scopeLook', () => {
    test('no scope keeps the style colour, solid, no tag', () => {
        expect(scopeLook(undefined, STYLE)).toEqual({ stroke: '#FFFFFF', dash: [], tag: null, tagText: '#1A1A1A' });
    });
    test('confirmed is a solid green line, no tag', () => {
        expect(scopeLook({ kind: 'confirmed' }, STYLE)).toEqual({ stroke: '#1F9D55', dash: [], tag: null, tagText: '#1A1A1A' });
    });
    test('wip is a dashed orange line with a WIP tag and dark text', () => {
        expect(scopeLook({ kind: 'wip', note: null }, STYLE)).toEqual({ stroke: '#F97316', dash: [48, 24], tag: WIP_TAG, tagText: '#1A1A1A' });
        expect(WIP_TAG).toBe('WIP');
    });
    test('deferred is a dotted red line with a Deferred tag and white text', () => {
        expect(scopeLook({ kind: 'deferred', milestone: 'M3', note: null }, STYLE)).toEqual({ stroke: '#DC2626', dash: [12, 24], tag: DEFERRED_TAG, tagText: '#FFFFFF' });
        expect(DEFERRED_TAG).toBe('Deferred');
        expect(SCOPE_COLORS).toEqual({ confirmed: '#1F9D55', wip: '#F97316', deferred: '#DC2626' });
    });
});

describe('badgeNeedsRedraw', () => {
    const spec = badgeSpecFor({ status: 'not-built' }, true);
    test('same text and fill needs no redraw', () => {
        expect(badgeNeedsRedraw({ text: spec.text, fill: spec.fill }, spec)).toBe(false);
        expect(badgeNeedsRedraw({ text: spec.text, fill: { r: spec.fill.r + 0.001, g: spec.fill.g, b: spec.fill.b } }, spec)).toBe(false);
    });
    test('different text redraws', () => {
        expect(badgeNeedsRedraw({ text: 'Built', fill: spec.fill }, spec)).toBe(true);
    });
    test('same text, different fill (old orange Deferred) redraws', () => {
        expect(badgeNeedsRedraw({ text: 'Deferred', fill: { r: 0xf9 / 255, g: 0x73 / 255, b: 0x16 / 255 } }, spec)).toBe(true);
    });
    test('unreadable fill redraws', () => {
        expect(badgeNeedsRedraw({ text: spec.text, fill: null }, spec)).toBe(true);
    });
});

describe('badgeSpecFor', () => {
    const built = { status: 'built' as const, verifiedAt: NOW, commit: null, confidence: 'static' as const, notes: null };
    test('not deferred is the plain spec', () => {
        expect(badgeSpecFor({ status: 'not-built' }, false)).toEqual(BADGE_SPECS['not-built']);
        expect(badgeSpecFor(built, false)).toEqual(BADGE_SPECS.built);
    });
    test('deferred and not built reads Deferred in red with white text', () => {
        const s = badgeSpecFor({ status: 'not-built' }, true);
        expect(s.text).toBe('Deferred');
        expect(s.fill).toEqual({ r: 0xdc / 255, g: 0x26 / 255, b: 0x26 / 255 });
        expect(s.textColor).toEqual({ r: 1, g: 1, b: 1 });
    });
    test('built or drift keeps its colours and gains a suffix', () => {
        expect(badgeSpecFor(built, true)).toEqual({ ...BADGE_SPECS.built, text: 'Built · Deferred' });
        expect(badgeSpecFor({ status: 'drift', verifiedAt: NOW, commit: null, notes: 'x' }, true).text).toBe('Drift · Deferred');
    });
});
