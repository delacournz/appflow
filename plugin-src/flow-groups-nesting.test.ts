import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens } from './board-ops';
import { loadBoard } from './flow';
import { createFlowGroup, deleteFlowGroup, loadGroups, refitGroups, updateFlowGroup } from './flow-groups';
import { buildFixture, type Fixture } from './test-utils/board-fixture';
import type { Rect } from './rect';
import type { MainReply } from './types';

let open: Fixture | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

const inside = (outer: Rect, inner: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

const resultOf = (r: MainReply): Record<string, unknown> => {
    if (!r.ok || typeof r.result !== 'object' || r.result === null || Array.isArray(r.result)) throw new Error(`call failed: ${JSON.stringify(r)}`);
    return r.result as Record<string, unknown>;
};

/** The grouped fixture with `Merchant` (B) under G1 and `Flow 1` (C) under Merchant: three levels. */
async function threeDeep(): Promise<{ f: Fixture; top: string; mid: string; leaf: string }> {
    const f = await buildFixture('grouped');
    open = f;
    const top = f.groups[0]!.rectId;
    const mid = String(resultOf(await createFlowGroup({ name: 'Merchant payments', screenIds: [f.screens.B.frameId], parentId: top, allowPush: true })).groupId);
    const leaf = String(resultOf(await createFlowGroup({ name: 'Flow 1', screenIds: [f.screens.C.frameId], parentId: mid, allowPush: true })).groupId);
    return { f, top, mid, leaf };
}

const fitNow = async (f: Fixture) => {
    const board = await loadBoard(f.boardId);
    const { screens } = await loadScreens(board);
    return refitGroups(board, screens);
};

describe('flow groups nested three deep', () => {
    test('create: a child of a child takes its screen from the ancestor that holds it, and the boxes nest', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        const groups = await loadGroups(await loadBoard(f.boardId));
        const meta = (id: string) => groups.find((g) => g.id === id)!.meta;
        expect(meta(mid).parentId).toBe(top);
        expect(meta(leaf).parentId).toBe(mid);
        expect(meta(top).screenIds).toEqual([f.screens.A.frameId]);
        expect(meta(mid).screenIds).toEqual([f.screens.B.frameId]);
        expect(meta(leaf).screenIds).toEqual([f.screens.C.frameId]);
        const fit = await fitNow(f);
        const box = (id: string) => fit.boxes.find((b) => b.id === id)!;
        expect(inside(box(top).box, box(mid).box)).toBe(true);
        expect(inside(box(mid).box, box(leaf).box)).toBe(true);
        expect(box(top).box.y).toBeLessThan(box(leaf).title.y);
        expect(box(mid).box.y).toBeLessThan(box(leaf).title.y);
        expect(fit.nesting).toEqual([]);
        expect([meta(mid).style.titleSize, meta(leaf).style.titleSize]).toEqual([63, 48]);
    });

    test('wrappers nest recursively: leaf wrapper in mid wrapper in top wrapper in the holder, and box and title share one', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        await fitNow(f);
        const groups = await loadGroups(await loadBoard(f.boardId));
        const rectOf = (id: string) => groups.find((g) => g.id === id)!;
        const wrapperOf = (id: string) => rectOf(id).rect.parent as unknown as { id: string; type: string; name: string; parent: { id: string } | null };
        for (const id of [top, mid, leaf]) {
            expect(wrapperOf(id).type).toBe('GROUP');
            expect(rectOf(id).title?.parent).toBe(rectOf(id).rect.parent);
        }
        expect(wrapperOf(leaf).parent?.id).toBe(wrapperOf(mid).id);
        expect(wrapperOf(mid).parent?.id).toBe(wrapperOf(top).id);
        expect(wrapperOf(top).parent?.id).toBe(f.holderId);
        expect(wrapperOf(leaf).name).toBe('Flow group · Flow 1');
    });

    test('create: a grandchild may take a screen straight from the grandparent', async () => {
        const f = await buildFixture('grouped');
        open = f;
        const top = f.groups[0]!.rectId;
        const mid = String(resultOf(await createFlowGroup({ name: 'Merchant payments', screenIds: [f.screens.B.frameId], parentId: top, allowPush: true })).groupId);
        const reply = await createFlowGroup({ name: 'Flow 1', screenIds: [f.screens.A.frameId], parentId: mid, allowPush: true });
        expect(reply.ok).toBe(true);
        const groups = await loadGroups(await loadBoard(f.boardId));
        expect(groups.find((g) => g.id === top)!.meta.screenIds).not.toContain(f.screens.A.frameId);
    });

    test('update: re-parenting a group that has children moves its whole subtree', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        const other = f.groups[1]!.rectId;
        const reply = await updateFlowGroup({ groupId: mid, parentId: other, allowPush: true });
        expect(reply.ok).toBe(true);
        const board = await loadBoard(f.boardId);
        const groups = await loadGroups(board);
        const meta = (id: string) => groups.find((g) => g.id === id)!.meta;
        expect(meta(mid).parentId).toBe(other);
        expect(meta(leaf).parentId).toBe(mid);
        const fit = await fitNow(f);
        const box = (id: string) => fit.boxes.find((b) => b.id === id)!;
        expect(inside(box(other).box, box(mid).box)).toBe(true);
        expect(inside(box(mid).box, box(leaf).box)).toBe(true);
        expect(inside(box(top).box, box(mid).box)).toBe(false);
    });

    test('update: a group cannot move under itself or any descendant, and nothing is written', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        f.world.reset();
        for (const parentId of [top, mid, leaf]) {
            const reply = await updateFlowGroup({ groupId: top, parentId });
            expect(reply.ok).toBe(false);
        }
        expect((await updateFlowGroup({ groupId: mid, parentId: leaf })).ok).toBe(false);
        expect(f.world.writes()).toEqual([]);
    });

    test('delete: removing the middle group re-parents its child to the middle group parent', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        const reply = resultOf(await deleteFlowGroup({ groupId: mid }));
        expect(reply.promoted).toEqual([leaf]);
        const groups = await loadGroups(await loadBoard(f.boardId));
        expect(groups.map((g) => g.id).sort()).toEqual([top, f.groups[1]!.rectId, leaf].sort());
        expect(groups.find((g) => g.id === leaf)!.meta.parentId).toBe(top);
        const fit = await fitNow(f);
        expect(fit.nesting).toEqual([]);
        const box = (id: string) => fit.boxes.find((b) => b.id === id)!;
        expect(inside(box(top).box, box(leaf).box)).toBe(true);
    });

    test('delete: removing a top group promotes its child to the top level', async () => {
        const { f, mid, top, leaf } = await threeDeep();
        await deleteFlowGroup({ groupId: top });
        const groups = await loadGroups(await loadBoard(f.boardId));
        expect(groups.find((g) => g.id === mid)!.meta.parentId).toBeUndefined();
        expect(groups.find((g) => g.id === leaf)!.meta.parentId).toBe(mid);
    });
});
