import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens } from './board-ops';
import { loadBoard, rectOf } from './flow';
import { createFlowGroup, loadGroups } from './flow-groups';
import { FLOW_NAMESPACE, SCREEN_KEY, parseScreenMeta } from './flowmeta';
import { moveGroup } from './move-group';
import { buildFixture, type Fixture, type ScreenKey } from './test-utils/board-fixture';
import type { MainReply } from './types';

let open: Fixture | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

const resultOf = (r: MainReply): Record<string, unknown> => {
    if (!r.ok || typeof r.result !== 'object' || r.result === null || Array.isArray(r.result)) throw new Error(`call failed: ${JSON.stringify(r)}`);
    return r.result as Record<string, unknown>;
};

type Tree = { f: Fixture; top: string; mid: string; leaf: string; other: string };

/** The grouped fixture with Merchant (B) under G1 (A) and Flow 1 (C) under Merchant: three levels. G2 (D, E) is a separate top-level group; F is ungrouped. */
async function threeDeep(): Promise<Tree> {
    const f = await buildFixture('grouped');
    open = f;
    const top = f.groups[0]!.rectId;
    const mid = String(resultOf(await createFlowGroup({ name: 'Merchant payments', screenIds: [f.screens.B.frameId], parentId: top, allowPush: true })).groupId);
    const leaf = String(resultOf(await createFlowGroup({ name: 'Flow 1', screenIds: [f.screens.C.frameId], parentId: mid, allowPush: true })).groupId);
    return { f, top, mid, leaf, other: f.groups[1]!.rectId };
}

const SUBTREE: ScreenKey[] = ['A', 'B', 'C'];
const OUTSIDE: ScreenKey[] = ['D', 'E', 'F'];

type Spot = { x: number; y: number };
const snap = (f: Fixture, ids: readonly string[]): Map<string, Spot> => new Map(ids.map((id) => [id, { x: f.world.node(id).x, y: f.world.node(id).y }]));
const screenNodes = (f: Fixture, keys: readonly ScreenKey[]): string[] => keys.flatMap((k) => f.screenNodeIds(k));

async function layouts(f: Fixture): Promise<Map<string, { originX: number; originY: number } | undefined>> {
    return new Map((await loadGroups(await loadBoard(f.boardId))).map((g) => [g.id, g.meta.layout]));
}

async function groupNodes(f: Fixture, ids: readonly string[]): Promise<string[]> {
    const groups = await loadGroups(await loadBoard(f.boardId));
    return ids.flatMap((id) => {
        const g = groups.find((x) => x.id === id);
        return g ? [g.rect.id, ...(g.title ? [g.title.id] : [])] : [];
    });
}

const far = { dx: 20000, dy: 300 };

describe('move_group', () => {
    test('moves a top-level group with a three-deep subtree: every screen part, box, title and layout origin shifts by one delta', async () => {
        const { f, top, mid, leaf } = await threeDeep();
        const nodes = [...screenNodes(f, SUBTREE), ...(await groupNodes(f, [top, mid, leaf]))];
        const before = snap(f, nodes);
        const origins = await layouts(f);
        const sizeOf = async (): Promise<string> => JSON.stringify((await loadGroups(await loadBoard(f.boardId))).map((g) => [g.id, g.rect.width, g.rect.height]).sort());
        const sizes = await sizeOf();
        const metaBefore = SUBTREE.map((k) => f.screen(k).getSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY));

        const reply = resultOf(await moveGroup({ groupId: top, ...far }));
        expect(reply.delta).toEqual(far);

        for (const [id, was] of before) expect({ id, x: f.world.node(id).x, y: f.world.node(id).y }).toEqual({ id, x: was.x + far.dx, y: was.y + far.dy });
        const after = await layouts(f);
        for (const id of [top, mid, leaf]) {
            const was = origins.get(id)!;
            expect(after.get(id)).toEqual({ originX: was.originX + far.dx, originY: was.originY + far.dy });
        }
        expect(SUBTREE.map((k) => f.screen(k).getSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY))).toEqual(metaBefore);
        expect(await sizeOf()).toBe(sizes);
        const moved = reply.moved as { groups: { id: string }[]; screens: { id: string }[] };
        expect(moved.groups.map((g) => g.id).sort()).toEqual([top, mid, leaf].sort());
        expect(moved.screens.map((s) => s.id).sort()).toEqual(SUBTREE.map((k) => f.screens[k].frameId).sort());
    });

    test('x and y put the group box top-left at the target', async () => {
        const { f, top } = await threeDeep();
        const start = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === top)!.rect);
        const [x0, y0] = [start.x, start.y];
        const reply = resultOf(await moveGroup({ groupId: top, x: x0 + 15000, y: y0 + 2000 }));
        expect(reply.delta).toEqual({ dx: 15000, dy: 2000 });
        const after = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === top)!.rect);
        expect([after.x, after.y]).toEqual([x0 + 15000, y0 + 2000]);
    });

    test('groups outside the subtree stay exactly where they are, and nothing is pushed', async () => {
        const { f, mid, other, top, leaf } = await threeDeep();
        const outside = [...screenNodes(f, OUTSIDE), ...(await groupNodes(f, [other]))];
        const before = snap(f, outside);
        const otherLayout = (await layouts(f)).get(other);
        f.world.reset();
        const reply = resultOf(await moveGroup({ groupId: top, ...far }));
        expect(snap(f, outside)).toEqual(before);
        expect((await layouts(f)).get(other)).toEqual(otherLayout);
        expect(f.world.writes({ effective: true }).filter((w) => outside.includes(w.nodeId))).toEqual([]);
        const t = reply.touched as { screens: string[]; groups: string[]; pushed: string[] };
        expect(t.pushed).toEqual([]);
        expect(t.groups.sort()).toEqual([top, mid, leaf].sort());
        expect(t.screens.sort()).toEqual(SUBTREE.map((k) => f.screens[k].frameId).sort());
    });

    test('landing on another group is refused with its name, and nothing is written', async () => {
        const { f, top, other } = await threeDeep();
        const rect = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === other)!.rect);
        f.world.reset();
        const reply = await moveGroup({ groupId: top, x: rect.x, y: rect.y });
        expect(reply.ok).toBe(false);
        const text = JSON.stringify(reply);
        expect(text).toContain('Account');
        expect(text).toContain('allowOverlap');
        expect(f.world.writes()).toEqual([]);
    });

    test('allowOverlap lets the move land on another group and still leaves that group alone', async () => {
        const { f, top, other } = await threeDeep();
        const rect = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === other)!.rect);
        const outside = [...screenNodes(f, OUTSIDE), ...(await groupNodes(f, [other]))];
        const before = snap(f, outside);
        const reply = resultOf(await moveGroup({ groupId: top, x: rect.x, y: rect.y, allowOverlap: true }));
        expect((reply.overlaps as { id: string }[]).map((o) => o.id)).toContain(other);
        expect(snap(f, outside)).toEqual(before);
    });

    test('dryRun writes nothing and reports the delta, the movers, overlaps and the arrows it would reroute', async () => {
        const { f, top, mid, leaf, other } = await threeDeep();
        f.world.reset();
        const reply = resultOf(await moveGroup({ groupId: top, ...far, dryRun: true }));
        expect(f.world.writes()).toEqual([]);
        expect(reply.dryRun).toBe(true);
        expect(reply.delta).toEqual(far);
        const moved = reply.moved as { groups: { id: string }[]; screens: { id: string }[] };
        expect(moved.groups.map((g) => g.id).sort()).toEqual([top, mid, leaf].sort());
        expect(moved.screens).toHaveLength(3);
        expect(reply.overlaps).toEqual([]);
        const ids = (reply.reroute as { arrowIds: string[] }).arrowIds;
        const touching = new Set(SUBTREE.flatMap((k) => f.arrowIdsTouching(k)));
        expect(new Set(ids)).toEqual(touching);
        expect(ids).not.toContain(f.arrowFx('D', 'E').groupId);

        const rect = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === other)!.rect);
        const hit = resultOf(await moveGroup({ groupId: top, x: rect.x, y: rect.y, dryRun: true }));
        expect((hit.overlaps as { id: string }[]).map((o) => o.id)).toContain(other);
        expect(hit.needsAllowOverlap).toBe(true);
        expect(f.world.writes()).toEqual([]);
    });

    test('only arrows with an end in the subtree are redrawn', async () => {
        const { f, top } = await threeDeep();
        f.world.reset();
        const reply = resultOf(await moveGroup({ groupId: top, ...far }));
        const untouched = [f.arrowFx('D', 'E'), f.arrowFx('E', 'F')];
        for (const a of untouched) expect(f.world.writes({ effective: true }).filter((w) => f.arrowNodeIds(a).includes(w.nodeId))).toEqual([]);
        const t = reply.touched as { arrows: string[] };
        for (const a of untouched) expect(t.arrows).not.toContain(a.groupId);
        for (const k of SUBTREE) for (const id of f.arrowIdsTouching(k)) expect(f.world.writes({ effective: true }).some((w) => f.arrowNodeIds(f.arrows.find((a) => a.groupId === id)!).includes(w.nodeId))).toBe(true);
    });

    test('grows the board background when the box leaves it', async () => {
        const { f, top } = await threeDeep();
        const reply = resultOf(await moveGroup({ groupId: top, ...far }));
        const bg = f.world.node(f.boardId);
        const box = rectOf((await loadGroups(await loadBoard(f.boardId))).find((g) => g.id === top)!.rect);
        expect(bg.x + bg.width).toBeGreaterThanOrEqual(box.x + box.width);
        expect(bg.y + bg.height).toBeGreaterThanOrEqual(box.y + box.height);
        expect((reply.touched as { boardResized: boolean }).boardResized).toBe(true);
    });

    test('screen cells and layout ids stay valid: a later load finds no stale screen', async () => {
        const { f, top } = await threeDeep();
        await moveGroup({ groupId: top, ...far });
        const loaded = await loadScreens(await loadBoard(f.boardId));
        expect(loaded.stale).toEqual([]);
        const meta = parseScreenMeta(f.screen('A').getSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY))!;
        expect(meta.layoutId).toBe(top);
    });

    test('a nested group may move inside its parent box, and is refused when it would leave it', async () => {
        const { f, mid } = await threeDeep();
        const outside = await moveGroup({ groupId: mid, dx: 20000, dy: 0 });
        expect(outside.ok).toBe(false);
        expect(JSON.stringify(outside)).toContain('Onboarding');
        const inside = resultOf(await moveGroup({ groupId: mid, dx: 20000, dy: 0, allowOverlap: true }));
        expect((inside.overlaps as { kind: string }[]).map((o) => o.kind)).toContain('outside-parent');
        expect(f.world.node(f.screens.B.frameId).x).toBeGreaterThan(20000);
    });

    test('a zero move writes nothing', async () => {
        const { f, top } = await threeDeep();
        f.world.reset();
        const reply = resultOf(await moveGroup({ groupId: top, dx: 0, dy: 0 }));
        expect(reply.delta).toEqual({ dx: 0, dy: 0 });
        expect(f.world.writes({ effective: true })).toEqual([]);
    });

    test('bad calls are refused: no target, mixed forms, unknown group, board without groups grid', async () => {
        const { f, top } = await threeDeep();
        f.world.reset();
        expect((await moveGroup({ groupId: top })).ok).toBe(false);
        expect((await moveGroup({ groupId: top, x: 1, dy: 1 })).ok).toBe(false);
        expect((await moveGroup({ groupId: f.screens.A.frameId, dx: 1 })).ok).toBe(false);
        expect((await moveGroup({ dx: 1 })).ok).toBe(false);
        expect(f.world.writes()).toEqual([]);
    });

    test('a board that is not grouped is refused', async () => {
        const f = await buildFixture('uniform');
        open = f;
        const made = resultOf(await createFlowGroup({ name: 'Pair', screenIds: [f.screens.A.frameId, f.screens.B.frameId] }));
        const reply = await moveGroup({ groupId: String(made.groupId), dx: 5 });
        expect(reply.ok).toBe(false);
        expect(JSON.stringify(reply)).toContain('grouped');
    });
});
