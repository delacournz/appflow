import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens, resizeBoard } from './board-ops';
import { loadBoard, rerouteBoards } from './flow';
import { createFlowGroup, loadGroups, refitGroups } from './flow-groups';
import { FLOW_NAMESPACE, GROUP_KEY, SCREEN_KEY, parseGroupMeta, parseScreenMeta } from './flowmeta';
import { insertColumns, moveScreen } from './gridtools';
import { buildFixture, COL, ROW, SCREEN_W, type Fixture, type ScreenKey } from './test-utils/board-fixture';
import type { Rect } from './rect';

let open: Fixture | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

const hit = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * Parent P holds A and the child K (D only, one column). Sibling S (B, C) sits just right of P's box. Moving E into K
 * widens K, so P grows right into S.
 */
async function nested(): Promise<{ f: Fixture; p: string; k: string; s: string }> {
    const f = await buildFixture('grouped');
    open = f;
    const [g1, g2] = f.groups;
    const p = g1!.rectId;
    const k = g2!.rectId;
    const world = f.world;
    const sRect = world.create('RECTANGLE', { name: 'Group · Side', props: { fills: [] } }, world.node(f.holderId as string));
    const sTitle = world.create('FRAME', { name: 'Group title · Side', width: 100, height: 40 }, world.node(f.holderId as string));
    const s = sRect.id;
    const frames = (ks: ScreenKey[]) => ks.map((x) => f.screens[x].frameId);
    const base = parseGroupMeta(world.node(p).getSharedPluginData(FLOW_NAMESPACE, GROUP_KEY));
    if (!base) throw new Error('group meta');
    const origins = { P: { originX: 1000, originY: 2000 }, K: { originX: 1000, originY: 2000 + 2 * ROW }, S: { originX: 1000 + SCREEN_W + 380, originY: 2000 } };
    const write = (id: string, meta: object) => world.node(id).setSharedPluginData(FLOW_NAMESPACE, GROUP_KEY, JSON.stringify(meta));
    write(p, { ...base, screenIds: frames(['A']), layout: origins.P });
    write(k, { ...base, rectId: k, screenIds: frames(['D']), parentId: p, layout: origins.K, titleId: f.groups[1]!.titleId });
    write(s, { ...base, name: 'Side', rectId: s, titleId: sTitle.id, screenIds: frames(['B', 'C']), layout: origins.S });
    const place = (key: ScreenKey, owner: string | null, layout: { originX: number; originY: number }, col: number, row: number) => {
        const node = world.node(f.screens[key].frameId);
        const meta = parseScreenMeta(node.getSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY));
        if (!meta) throw new Error('screen meta');
        const dx = layout.originX + col * COL - node.x;
        const dy = layout.originY + row * ROW - node.y;
        for (const id of f.screenNodeIds(key)) {
            const n = world.node(id);
            n.x += dx;
            n.y += dy;
        }
        node.setSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY, JSON.stringify({ ...meta, col, row, flowGroupId: owner, layoutId: owner ?? 'board' }));
    };
    place('A', p, origins.P, 0, 0);
    place('D', k, origins.K, 0, 0);
    place('B', s, origins.S, 0, 0);
    place('C', s, origins.S, 1, 0);
    place('E', null, { originX: 1000, originY: 2000 }, 0, 8);
    place('F', null, { originX: 1000, originY: 2000 }, 2, 8);
    for (let i = 0; i < 4; i++) {
        const board = await loadBoard(f.boardId);
        const { screens } = await loadScreens(board);
        const fit = await refitGroups(board, screens);
        await resizeBoard(board, screens, false, fit.extent);
        await rerouteBoards([board], null, { force: true });
    }
    return { f, p, k, s };
}

describe('grouped push', () => {
    test('a child that widens its parent leaves no group box or title overlapping the pushed sibling', async () => {
        const { f, p, s } = await nested();
        const before = await loadBoard(f.boardId);
        const first = await refitGroups(before, (await loadScreens(before)).screens);
        const box = (id: string) => first.boxes.find((b) => b.id === id)!;
        expect(hit(box(p).box, box(s).box)).toBe(false);

        const reply = await moveScreen({ id: f.screens.E.frameId, col: 1, row: 0, group: f.groups[1]!.rectId, allowPush: true });
        expect(reply.ok).toBe(true);
        const board = await loadBoard(f.boardId);
        const { screens } = await loadScreens(board);
        const fit = await refitGroups(board, screens);
        const rects = fit.boxes.map((b) => ({ id: b.id, parentId: b.parentId, area: { x: Math.min(b.box.x, b.title.x), y: Math.min(b.box.y, b.title.y), width: 0, height: 0, r: Math.max(b.box.x + b.box.width, b.title.x + b.title.width), b: Math.max(b.box.y + b.box.height, b.title.y + b.title.height) } }));
        const full = rects.map((r) => ({ id: r.id, parentId: r.parentId, rect: { x: r.area.x, y: r.area.y, width: r.area.r - r.area.x, height: r.area.b - r.area.y } }));
        const clashes = full.flatMap((a, i) => full.slice(i + 1).filter((b) => a.parentId === b.parentId && hit(a.rect, b.rect)).map((b) => `${a.id}~${b.id}`));
        expect(clashes).toEqual([]);
        expect(fit.issues.filter((x) => x.kind === 'group-overlaps-group' || x.kind === 'title-overlaps' || x.kind === 'group-crosses-label')).toEqual([]);
        expect((await loadGroups(board)).length).toBe(3);
        const side = full.find((r) => r.id === s)!.rect;
        const parent = full.find((r) => r.id === p)!.rect;
        expect(side.x - (parent.x + parent.width)).toBeLessThan(100);
    });

    test('dryRun simulates the push: it writes nothing and its touched covers the real run', async () => {
        const { f, s } = await nested();
        const args = { id: f.screens.E.frameId, col: 1, row: 0, group: f.groups[1]!.rectId };
        f.world.reset();
        const dry = await moveScreen({ ...args, dryRun: true });
        expect(dry.ok).toBe(true);
        expect(f.world.writes()).toEqual([]);
        const plan = touchedOf(dry);
        expect(plan.pushed).toContain(s);
        expect(plan.groups).toContain(s);
        expect(plan.screens).toContain(f.screens.B.frameId);
        expect(plan.groups).toContain(f.groups[0]!.rectId);
        const real = touchedOf(await moveScreen({ ...args, allowPush: true }));
        expect(real.groups).toContain(f.groups[0]!.rectId);
        for (const id of real.screens) expect(plan.screens).toContain(id);
        for (const id of real.groups) expect(plan.groups).toContain(id);
        for (const id of real.pushed) expect(plan.pushed).toContain(id);
        expect(plan.boardResized || !real.boardResized).toBe(true);
    });

    test('a move that would push another group is refused unless allowPush, and writes nothing', async () => {
        const { f } = await nested();
        f.world.reset();
        const reply = await moveScreen({ id: f.screens.E.frameId, col: 1, row: 0, group: f.groups[1]!.rectId });
        expect(reply.ok).toBe(false);
        expect(JSON.stringify(reply)).toContain('allowPush');
        expect(JSON.stringify(reply)).toContain('Side');
        expect(f.world.writes()).toEqual([]);
    });

    test('a move that only grows its own group and parent needs no allowPush', async () => {
        const { f } = await nested();
        const reply = await moveScreen({ id: f.screens.E.frameId, col: 0, row: 1, group: f.groups[1]!.rectId });
        expect(reply.ok).toBe(true);
    });
});

function touchedOf(reply: Awaited<ReturnType<typeof moveScreen>>): { screens: string[]; groups: string[]; pushed: string[]; boardResized: boolean } {
    if (!reply.ok || typeof reply.result !== 'object' || reply.result === null || Array.isArray(reply.result)) throw new Error('not ok');
    const t = reply.result.touched as { screens: string[]; groups: string[]; pushed: string[]; boardResized: boolean };
    return t;
}

/** `nested()` with sibling S dragged left until its box overlaps the parent P's box: an overlap the board already has. */
async function overlapping(): Promise<{ f: Fixture; p: string; k: string; s: string }> {
    const out = await nested();
    const { f, p, s } = out;
    const board = await loadBoard(f.boardId);
    const { boxes } = await refitGroups(board, (await loadScreens(board)).screens);
    const [pb, sb] = [boxes.find((b) => b.id === p)!, boxes.find((b) => b.id === s)!];
    const back = sb.box.x - (pb.box.x + pb.box.width) + 1;
    const nodes = [...f.screenNodeIds('B'), ...f.screenNodeIds('C')];
    for (const id of [...nodes, s, f.world.node(s).getSharedPluginData(FLOW_NAMESPACE, GROUP_KEY) ? parseGroupMeta(f.world.node(s).getSharedPluginData(FLOW_NAMESPACE, GROUP_KEY))!.titleId : s]) f.world.node(id).x -= back;
    const meta = parseGroupMeta(f.world.node(s).getSharedPluginData(FLOW_NAMESPACE, GROUP_KEY))!;
    f.world.node(s).setSharedPluginData(FLOW_NAMESPACE, GROUP_KEY, JSON.stringify({ ...meta, layout: { ...meta.layout!, originX: meta.layout!.originX - back } }));
    await rerouteBoards([await loadBoard(f.boardId)], null, { force: true });
    return out;
}

describe('changes on a board that already has an overlap', () => {
    const resultOf = (reply: Awaited<ReturnType<typeof moveScreen>>): Record<string, unknown> => {
        if (!reply.ok || typeof reply.result !== 'object' || reply.result === null || Array.isArray(reply.result)) throw new Error('not ok');
        return reply.result as Record<string, unknown>;
    };

    test('a no-op move reports the overlap as preexisting, asks for no allowPush and writes nothing', async () => {
        const { f, p, s } = await overlapping();
        const args = { id: f.screens.E.frameId, col: 0, row: 8 };
        f.world.reset();
        const dry = resultOf(await moveScreen({ ...args, dryRun: true }));
        expect(dry.needsAllowPush).toBeUndefined();
        expect(dry.moves).toEqual([]);
        expect((dry.preexisting as { kind: string; ids: string[] }[]).some((x) => x.kind === 'group-overlaps-group' && x.ids.includes(p) && x.ids.includes(s))).toBe(true);
        const t = dry.touched as { screens: string[]; groups: string[]; pushed: string[] };
        expect(t.pushed).toEqual([]);
        expect(t.screens).not.toContain(f.screens.B.frameId);
        expect(f.world.writes()).toEqual([]);
        const real = resultOf(await moveScreen(args));
        expect((real.touched as { pushed: string[] }).pushed).toEqual([]);
        expect(real.preexisting).toBeDefined();
        expect(f.world.writes()).toEqual([]);
    });

    test('a move elsewhere that causes no new push is not refused, and leaves the old overlap alone', async () => {
        const { f, s } = await overlapping();
        const before = { x: f.world.node(f.screens.B.frameId).x, y: f.world.node(f.screens.B.frameId).y };
        const args = { id: f.screens.F.frameId, col: 3, row: 8 };
        const dry = resultOf(await moveScreen({ ...args, dryRun: true }));
        expect(dry.needsAllowPush).toBeUndefined();
        expect((dry.touched as { groups: string[] }).groups).not.toContain(s);
        const real = await moveScreen(args);
        expect(real.ok).toBe(true);
        expect({ x: f.world.node(f.screens.B.frameId).x, y: f.world.node(f.screens.B.frameId).y }).toEqual(before);
    });
});

describe('allowPush on a grouped board', () => {
    test('create_flow_group: an overlap the board already had is preexisting, not a push the change causes', async () => {
        const f = await buildFixture('grouped');
        open = f;
        const net = f.world.node(f.arrowFx('A', 'B').vectorId);
        const fr = f.screen('F');
        net.x = fr.x - 60;
        net.y = fr.y - 300;
        net.vectorNetwork = {
            vertices: [
                { x: 0, y: 0, strokeCap: 'NONE', strokeJoin: 'MITER', cornerRadius: 20 },
                { x: 0, y: 600, strokeCap: 'ARROW_LINES', strokeJoin: 'MITER', cornerRadius: 20 },
            ],
            segments: [{ start: 0, end: 1 }],
            regions: [],
        };
        f.world.reset();
        const dry = await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId], dryRun: true });
        expect(f.world.writes()).toEqual([]);
        if (!dry.ok || typeof dry.result !== 'object' || dry.result === null || Array.isArray(dry.result)) throw new Error('dry run failed');
        expect(dry.result.needsAllowPush).toBeUndefined();
        expect(Array.isArray(dry.result.preexisting) && dry.result.preexisting.length > 0).toBe(true);
        expect((dry.result.touched as { pushed: string[] }).pushed).toEqual([]);
        expect((await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId] })).ok).toBe(true);
    });

    test('insert_columns on a group grid that only grows its own box needs no allowPush', async () => {
        const f = await buildFixture('grouped');
        open = f;
        const reply = await insertColumns({ boardId: f.boardId, after: 5, count: 1, groupId: f.groups[0]!.rectId, dryRun: true });
        expect(reply.ok).toBe(true);
    });
});
