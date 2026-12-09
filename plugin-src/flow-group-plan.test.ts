import { describe, expect, test } from 'bun:test';

import {
    extrasMoves,
    groupBoundaryExtras,
    internalArrowRects,
    holderIndex,
    mergeStyle,
    planAssign,
    hexToRgb,
    planCreateGroup,
    planDeleteGroup,
    planUpdateGroup,
    reconcileMembership,
    sameExtras,
    unlockLayers,
    groupRectsIn,
    wrapPlan,
    wrapperName,
    type GroupRec,
} from './flow-group-plan';

const g = (id: string, screenIds: string[], parentId?: string): GroupRec => ({ id, name: id.toUpperCase(), screenIds, ...(parentId ? { parentId } : {}) });
const onBoard = new Set(['a', 'b', 'c', 'd', 'e']);

describe('planCreateGroup', () => {
    test('accepts free screens, dedupes ids', () => {
        const r = planCreateGroup([], { name: ' Passkeys ', screenIds: ['a', 'b', 'a'] }, onBoard);
        expect(r).toEqual({ ok: true, name: 'Passkeys', screenIds: ['a', 'b'], parentId: undefined, takeFromParent: [] });
    });
    test('rejects empty name, no screens, unknown screens', () => {
        expect(planCreateGroup([], { name: ' ', screenIds: ['a'] }, onBoard).ok).toBe(false);
        expect(planCreateGroup([], { name: 'X', screenIds: [] }, onBoard).ok).toBe(false);
        const r = planCreateGroup([], { name: 'X', screenIds: ['zzz'] }, onBoard);
        expect(r.ok).toBe(false);
    });
    test('rejects a screen already in a group at the same level', () => {
        const r = planCreateGroup([g('p', ['a'])], { name: 'X', screenIds: ['a', 'b'] }, onBoard);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain('already in');
    });
    test('child takes screens from its parent, but not from a sibling', () => {
        const parent = g('p', ['a', 'b']);
        const ok = planCreateGroup([parent], { name: 'X', screenIds: ['a'], parentId: 'p' }, onBoard);
        expect(ok).toMatchObject({ ok: true, parentId: 'p', takeFromParent: ['a'] });
        const sibling = g('s', ['c'], 'p');
        expect(planCreateGroup([parent, sibling], { name: 'X', screenIds: ['c'], parentId: 'p' }, onBoard).ok).toBe(false);
    });
    test('rejects a missing parent', () => {
        expect(planCreateGroup([], { name: 'X', screenIds: ['a'], parentId: 'nope' }, onBoard).ok).toBe(false);
    });
    test('nests under a child (a child of a child), to any depth', () => {
        const r = planCreateGroup([g('p', ['b']), g('k', ['c'], 'p')], { name: 'X', screenIds: ['a'], parentId: 'k' }, onBoard);
        expect(r).toMatchObject({ ok: true, parentId: 'k', takeFromParent: [] });
        const deep = [g('p', ['a']), g('k', ['b'], 'p'), g('m', ['c'], 'k')];
        expect(planCreateGroup(deep, { name: 'X', screenIds: ['d'], parentId: 'm' }, onBoard)).toMatchObject({ ok: true, parentId: 'm' });
    });
    test('a grandchild takes screens from any ancestor, not from a sibling branch', () => {
        const tree = [g('p', ['a', 'b']), g('k', ['c'], 'p'), g('side', ['d'], 'p')];
        expect(planCreateGroup(tree, { name: 'X', screenIds: ['a', 'c'], parentId: 'k' }, onBoard)).toMatchObject({ ok: true, takeFromParent: ['a', 'c'] });
        expect(planCreateGroup(tree, { name: 'X', screenIds: ['d'], parentId: 'k' }, onBoard).ok).toBe(false);
    });
});

describe('planUpdateGroup', () => {
    const groups = [g('p', ['a', 'b']), g('q', ['c'])];
    test('rename, add and remove', () => {
        const r = planUpdateGroup(groups, 'p', { name: 'New', add: ['d'], remove: ['a'] }, onBoard);
        expect(r).toMatchObject({ ok: true, name: 'New', screenIds: ['b', 'd'] });
    });
    test('cannot add a screen owned elsewhere or remove a non-member', () => {
        expect(planUpdateGroup(groups, 'p', { add: ['c'] }, onBoard).ok).toBe(false);
        expect(planUpdateGroup(groups, 'p', { remove: ['c'] }, onBoard).ok).toBe(false);
    });
    test('cannot empty a childless group', () => {
        const r = planUpdateGroup(groups, 'q', { remove: ['c'] }, onBoard);
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.error).toContain('delete_flow_group');
    });
    test('may empty a parent that still has children', () => {
        const withKid = [g('p', ['a']), g('k', ['b'], 'p')];
        expect(planUpdateGroup(withKid, 'p', { remove: ['a'] }, onBoard).ok).toBe(true);
    });
    test('nest under a parent and promote with null', () => {
        expect(planUpdateGroup(groups, 'q', { parentId: 'p' }, onBoard)).toMatchObject({ ok: true, parentId: 'p' });
        const nested = [g('p', ['a']), g('k', ['b'], 'p')];
        expect(planUpdateGroup(nested, 'k', { parentId: null }, onBoard)).toMatchObject({ ok: true, parentId: undefined });
    });
    test('refuses a group as its own parent or under its own descendant', () => {
        const three = [g('p', ['a']), g('k', ['b'], 'p'), g('m', ['c'], 'k'), g('z', ['d'])];
        const self = planUpdateGroup(three, 'k', { parentId: 'k' }, onBoard);
        expect(self.ok).toBe(false);
        const kid = planUpdateGroup(three, 'p', { parentId: 'k' }, onBoard);
        const grandkid = planUpdateGroup(three, 'p', { parentId: 'm' }, onBoard);
        expect(kid.ok).toBe(false);
        expect(grandkid.ok).toBe(false);
        if (!grandkid.ok) expect(grandkid.error).toContain('descendant');
    });
    test('re-parents a group that has children (its subtree moves with it) and can go under a child', () => {
        const three = [g('p', ['a']), g('k', ['b'], 'p'), g('m', ['c'], 'k'), g('z', ['d'])];
        expect(planUpdateGroup(three, 'k', { parentId: 'z' }, onBoard)).toMatchObject({ ok: true, parentId: 'z' });
        expect(planUpdateGroup(three, 'z', { parentId: 'm' }, onBoard)).toMatchObject({ ok: true, parentId: 'm' });
    });
    test('a nested group may add screens held by any ancestor', () => {
        const three = [g('p', ['a', 'b']), g('k', ['c'], 'p'), g('m', ['d'], 'k')];
        expect(planUpdateGroup(three, 'm', { add: ['a', 'c'] }, onBoard)).toMatchObject({ ok: true, takeFromParent: ['a', 'c'] });
    });
    test('a child may add screens its parent holds', () => {
        const nested = [g('p', ['a', 'b']), g('k', ['c'], 'p')];
        expect(planUpdateGroup(nested, 'k', { add: ['a'] }, onBoard)).toMatchObject({ ok: true, screenIds: ['c', 'a'], takeFromParent: ['a'] });
    });
    test('unknown group', () => {
        expect(planUpdateGroup(groups, 'nope', {}, onBoard).ok).toBe(false);
    });
});

describe('planDeleteGroup', () => {
    test('children are promoted, screens listed', () => {
        const r = planDeleteGroup([g('p', ['a']), g('k', ['b'], 'p'), g('x', ['c'])], 'p');
        expect(r).toEqual({ ok: true, screenIds: ['a'], promote: ['k'], newParentId: undefined });
        expect(planDeleteGroup([], 'p').ok).toBe(false);
    });
    test('deleting a middle group re-parents its children to its own parent', () => {
        const r = planDeleteGroup([g('top', ['a']), g('mid', ['b'], 'top'), g('leaf', ['c'], 'mid'), g('leaf2', ['d'], 'mid')], 'mid');
        expect(r).toEqual({ ok: true, screenIds: ['b'], promote: ['leaf', 'leaf2'], newParentId: 'top' });
    });
});

describe('reconcileMembership', () => {
    test('prunes missing screens, resolves duplicates, fixes screen flow ids and dangling parents', () => {
        const r = reconcileMembership(
            [g('p', ['a', 'gone', 'b']), g('q', ['b', 'c'], 'missing')],
            [
                { id: 'a', flowGroupId: 'p' },
                { id: 'b', flowGroupId: null },
                { id: 'c', flowGroupId: 'p' },
                { id: 'd', flowGroupId: 'p' },
            ],
        );
        expect(r.groups.map((x) => [x.id, x.screenIds, x.parentId])).toEqual([
            ['p', ['a', 'b'], undefined],
            ['q', ['c'], undefined],
        ]);
        expect(r.changedGroups.sort()).toEqual(['p', 'q']);
        expect(r.screenFixes).toEqual([
            { screenId: 'b', flowGroupId: 'p' },
            { screenId: 'c', flowGroupId: 'q' },
            { screenId: 'd', flowGroupId: null },
        ]);
    });
    test('keeps a three-deep chain and un-nests a cycle', () => {
        const chain = reconcileMembership([g('a', ['a']), g('b', ['b'], 'a'), g('c', ['c'], 'b')], [{ id: 'a', flowGroupId: 'a' }, { id: 'b', flowGroupId: 'b' }, { id: 'c', flowGroupId: 'c' }]);
        expect(chain.groups.map((x) => x.parentId)).toEqual([undefined, 'a', 'b']);
        expect(chain.changedGroups).toEqual([]);
        const loop = reconcileMembership([g('p', ['a'], 'q'), g('q', ['b'], 'p')], [{ id: 'a', flowGroupId: 'p' }, { id: 'b', flowGroupId: 'q' }]);
        expect(loop.groups.map((x) => x.parentId)).toEqual(['q', undefined]);
        expect(loop.changedGroups).toEqual(['q']);
    });
    test('consistent data changes nothing', () => {
        const r = reconcileMembership([g('p', ['a'])], [{ id: 'a', flowGroupId: 'p' }, { id: 'b' }]);
        expect(r.changedGroups).toEqual([]);
        expect(r.screenFixes).toEqual([]);
    });
});

describe('groupBoundaryExtras and extrasMoves', () => {
    const base = { colWidth: 700, rowHeight: 1112, screenW: 393, screenH: 852 };
    const screens = [
        { id: 'a', col: 0, row: 0 },
        { id: 'b', col: 1, row: 0 },
        { id: 'c', col: 0, row: 1 },
        { id: 'u', col: 2, row: 0 },
    ];
    test('no groups, no extras', () => {
        expect(groupBoundaryExtras([], screens, base)).toEqual({ colExtra: [], rowExtra: [] });
    });
    test('stacked groups widen the row boundary; the title fits', () => {
        const e = groupBoundaryExtras([g('p', ['a', 'b']), g('q', ['c'])], screens, base);
        expect(e.rowExtra.some((b) => b.at === 1 && b.px > 0)).toBe(true);
        expect(e.colExtra.some((b) => b.at === 2 && b.px > 0)).toBe(true);
        expect(e.colExtra.some((b) => b.at === 1)).toBe(false);
    });
    test('moves cover every screen whose track start changes', () => {
        const meta = { ...base, colExtra: undefined, rowExtra: undefined };
        const moves = extrasMoves(screens, meta, { colExtra: { 2: 100 }, rowExtra: { 1: 50 } });
        expect(moves.map((m) => m.id).sort()).toEqual(['c', 'u']);
        expect(moves.every((m) => m.from.col === m.to.col && m.from.row === m.to.row)).toBe(true);
        expect(extrasMoves(screens, { ...base, colExtra: { 2: 100 } }, { colExtra: { 2: 100 }, rowExtra: [] })).toEqual([]);
    });
    test('removing an extra moves the screens back', () => {
        const moves = extrasMoves(screens, { ...base, colExtra: { 2: 100 } }, { colExtra: [], rowExtra: [] });
        expect(moves.map((m) => m.id)).toEqual(['u']);
    });
});

describe('small helpers', () => {
    test('sameExtras ignores junk entries', () => {
        expect(sameExtras({ 1: 5 }, { 1: 5, 2: 0 })).toBe(true);
        expect(sameExtras(undefined, {})).toBe(true);
        expect(sameExtras({ 1: 5 }, { 1: 6 })).toBe(false);
    });
    test('holderIndex puts the holder just above the board background', () => {
        expect(holderIndex(['x', 'bg', 's1', 's2'], 'bg', null)).toBe(2);
        expect(holderIndex(['bg', 'h', 's1'], 'bg', 'h')).toBe(1);
        expect(holderIndex(['x', 'bg', 's1', 'h'], 'bg', 'h')).toBe(2);
        expect(holderIndex(['x'], 'bg', null)).toBe(1);
    });
    test('hexToRgb', () => {
        expect(hexToRgb('#FF8000')).toEqual({ r: 1, g: 128 / 255, b: 0 });
        expect(hexToRgb('nope')).toEqual({ r: 1, g: 1, b: 1 });
    });
});

describe('planAssign', () => {
    const groups = [g('p', ['a', 'b']), g('q', ['c'])];
    test('moves a screen between groups', () => {
        expect(planAssign(groups, 'a', 'q')).toEqual({ ok: true, changes: [{ id: 'p', screenIds: ['b'] }, { id: 'q', screenIds: ['c', 'a'] }] });
    });
    test('null leaves every group; same group is a no-op; unknown group fails', () => {
        expect(planAssign(groups, 'a', null)).toEqual({ ok: true, changes: [{ id: 'p', screenIds: ['b'] }] });
        expect(planAssign(groups, 'a', 'p')).toEqual({ ok: true, changes: [] });
        expect(planAssign(groups, 'a', 'zzz').ok).toBe(false);
    });
});

describe('mergeStyle', () => {
    const base = { color: '#FFFFFF', strokeWeight: 12, titleSize: 96, padding: 160, titleFill: '#2C2C2C', titleColor: '#FFFFFF' };
    test('overlays fields', () => {
        expect(mergeStyle(base, { color: '#FF0000', titleSize: 64 })).toEqual({ ok: true, style: { ...base, color: '#FF0000', titleSize: 64 } });
        expect(mergeStyle(base, undefined)).toEqual({ ok: true, style: base });
    });
    test('rejects junk', () => {
        expect(mergeStyle(base, { color: 'red' }).ok).toBe(false);
        expect(mergeStyle(base, { strokeWeight: 0 }).ok).toBe(false);
        expect(mergeStyle(base, { size: 3 }).ok).toBe(false);
        expect(mergeStyle(base, 'x').ok).toBe(false);
        expect(mergeStyle(base, { titleFill: 'dark' }).ok).toBe(false);
    });
    test('sets padding, title fill and colour; padding may not drop below the clearance', () => {
        expect(mergeStyle(base, { padding: 200, titleFill: '#101010', titleColor: '#EEEEEE' })).toEqual({ ok: true, style: { ...base, padding: 200, titleFill: '#101010', titleColor: '#EEEEEE' } });
        expect(mergeStyle(base, { padding: 10 }).ok).toBe(false);
    });
});

describe('unlockLayers', () => {
    test('unlocks the holder, boxes and titles so each one can be selected on its own', () => {
        const holder = { locked: true };
        const rect = { locked: true };
        const title = { locked: false };
        expect(unlockLayers([holder, rect, title, null, undefined])).toBe(2);
        expect([holder.locked, rect.locked, title.locked]).toEqual([false, false, false]);
    });
    test('is a no-op on layers that are already unlocked', () => {
        expect(unlockLayers([{ locked: false }])).toBe(0);
    });
});

describe('groupRectsIn', () => {
    type N = { id: string; type: string; children?: N[] };
    test('finds box rectangles loose in the holder and inside per-group wrappers', () => {
        const kids: N[] = [
            { id: 'loose', type: 'RECTANGLE' },
            { id: 'w1', type: 'GROUP', children: [{ id: 'r1', type: 'RECTANGLE' }, { id: 't1', type: 'FRAME', children: [{ id: 'x', type: 'TEXT' }] }, { id: 'w2', type: 'GROUP', children: [{ id: 'r2', type: 'RECTANGLE' }] }] },
        ];
        expect(groupRectsIn(kids).map((n) => n.id)).toEqual(['loose', 'r1', 'r2']);
    });
    test('finds rectangles in wrappers nested more than three deep', () => {
        const leaf: N = { id: 'deep', type: 'RECTANGLE' };
        const wrap = (id: string, inner: N): N => ({ id, type: 'GROUP', children: [inner] });
        expect(groupRectsIn([wrap('w1', wrap('w2', wrap('w3', wrap('w4', wrap('w5', leaf)))))]).map((n) => n.id)).toEqual(['deep']);
    });
    test('never looks inside title frames', () => {
        const kids: N[] = [{ id: 't', type: 'FRAME', children: [{ id: 'r', type: 'RECTANGLE' }] }];
        expect(groupRectsIn(kids)).toEqual([]);
    });
});

describe('wrapPlan', () => {
    test('wraps children first, then each top group around its own box, title and child wrappers', () => {
        const plan = wrapPlan([g('p', ['a']), g('k1', ['b'], 'p'), g('solo', ['c']), g('k2', ['d'], 'p')]);
        expect(plan).toEqual([
            { id: 'k1', childIds: [] },
            { id: 'k2', childIds: [] },
            { id: 'p', childIds: ['k1', 'k2'] },
            { id: 'solo', childIds: [] },
        ]);
    });
    test('wraps deepest groups first so each wrapper holds its children wrappers, at any depth', () => {
        const plan = wrapPlan([g('p', ['a']), g('k', ['b'], 'p'), g('m', ['c'], 'k'), g('solo', ['d'])]);
        expect(plan).toEqual([
            { id: 'm', childIds: [] },
            { id: 'k', childIds: ['m'] },
            { id: 'p', childIds: ['k'] },
            { id: 'solo', childIds: [] },
        ]);
    });
    test('wrapperName', () => {
        expect(wrapperName('Payments')).toBe('Flow group · Payments');
    });
});

describe('internalArrowRects', () => {
    const r = { x: 0, y: 0, width: 10, height: 10 };
    test('a grandparent counts arrows between screens of any descendant', () => {
        const tree = [g('p', ['a']), g('k', ['b'], 'p'), g('m', ['c'], 'k')];
        const out = internalArrowRects(tree, [{ from: 'a', to: 'c', rects: [r] }, { from: 'b', to: 'c', rects: [r, r] }, { from: 'c', to: 'x', rects: [r] }]);
        expect(out.get('p')?.length).toBe(3);
        expect(out.get('k')?.length).toBe(2);
        expect(out.get('m')).toBeUndefined();
    });
});
