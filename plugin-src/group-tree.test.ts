import { describe, expect, test } from 'bun:test';
import { ancestorsOf, depthOf, descendantsOf, familyIdsOf, inCycle, orderDeepestFirst, orderParentsFirst, wouldCycle } from './group-tree';

const tree = [
    { id: 'c', parentId: 'b' },
    { id: 'a' },
    { id: 'b', parentId: 'a' },
    { id: 'd', parentId: 'b' },
    { id: 'x' },
];

describe('group-tree', () => {
    test('ancestors run nearest first', () => {
        expect(ancestorsOf(tree, 'c')).toEqual(['b', 'a']);
        expect(ancestorsOf(tree, 'a')).toEqual([]);
        expect(ancestorsOf(tree, 'nope')).toEqual([]);
    });
    test('descendants cover every depth, never the group itself', () => {
        expect(new Set(descendantsOf(tree, 'a'))).toEqual(new Set(['b', 'c', 'd']));
        expect(descendantsOf(tree, 'c')).toEqual([]);
        expect(familyIdsOf(tree, 'b').sort()).toEqual(['b', 'c', 'd']);
    });
    test('depth counts ancestors', () => {
        expect([depthOf(tree, 'a'), depthOf(tree, 'b'), depthOf(tree, 'c')]).toEqual([0, 1, 2]);
    });
    test('a missing parent ends the chain', () => {
        expect(ancestorsOf([{ id: 'k', parentId: 'gone' }], 'k')).toEqual(['gone']);
        expect(depthOf([{ id: 'k', parentId: 'gone' }], 'k')).toBe(1);
    });
    test('cycles terminate', () => {
        const loop = [{ id: 'p', parentId: 'q' }, { id: 'q', parentId: 'p' }];
        expect(ancestorsOf(loop, 'p')).toEqual(['q']);
        expect(descendantsOf(loop, 'p')).toEqual(['q']);
    });
    test('inCycle is true only for groups on a loop', () => {
        const loop = [{ id: 'p', parentId: 'q' }, { id: 'q', parentId: 'p' }, { id: 't', parentId: 'p' }];
        expect([inCycle(loop, 'p'), inCycle(loop, 'q'), inCycle(loop, 't')]).toEqual([true, true, false]);
        expect(inCycle(tree, 'c')).toBe(false);
    });
    test('wouldCycle refuses self and descendants as parent', () => {
        expect(wouldCycle(tree, 'a', 'a')).toBe(true);
        expect(wouldCycle(tree, 'a', 'c')).toBe(true);
        expect(wouldCycle(tree, 'b', 'd')).toBe(true);
        expect(wouldCycle(tree, 'c', 'x')).toBe(false);
        expect(wouldCycle(tree, 'a', 'x')).toBe(false);
        expect(wouldCycle(tree, 'b', 'a')).toBe(false);
    });
    test('ordering is by depth, stable within a depth', () => {
        expect(orderParentsFirst(tree).map((g) => g.id)).toEqual(['a', 'x', 'b', 'c', 'd']);
        expect(orderDeepestFirst(tree).map((g) => g.id)).toEqual(['c', 'd', 'b', 'a', 'x']);
    });
});
