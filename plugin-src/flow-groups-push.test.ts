import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens, resizeBoard } from './board-ops';
import { loadBoard, rerouteBoards } from './flow';
import { loadGroups, refitGroups } from './flow-groups';
import { FLOW_NAMESPACE, GROUP_KEY, SCREEN_KEY, parseGroupMeta, parseScreenMeta } from './flowmeta';
import { moveScreen } from './gridtools';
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

        const reply = await moveScreen({ id: f.screens.E.frameId, col: 1, row: 0, group: f.groups[1]!.rectId });
        expect(reply.ok).toBe(true);
        const board = await loadBoard(f.boardId);
        const { screens } = await loadScreens(board);
        const fit = await refitGroups(board, screens);
        const rects = fit.boxes.map((b) => ({ id: b.id, parentId: b.parentId, area: { x: Math.min(b.box.x, b.title.x), y: Math.min(b.box.y, b.title.y), width: 0, height: 0, r: Math.max(b.box.x + b.box.width, b.title.x + b.title.width), b: Math.max(b.box.y + b.box.height, b.title.y + b.title.height) } }));
        const full = rects.map((r) => ({ id: r.id, parentId: r.parentId, rect: { x: r.area.x, y: r.area.y, width: r.area.r - r.area.x, height: r.area.b - r.area.y } }));
        const clashes = full.flatMap((a, i) => full.slice(i + 1).filter((b) => a.parentId === b.parentId && hit(a.rect, b.rect)).map((b) => `${a.id}~${b.id}`));
        expect(clashes).toEqual([]);
        expect(fit.issues.filter((x) => x.kind === 'group-overlaps-group' || x.kind === 'title-overlaps')).toEqual([]);
        expect((await loadGroups(board)).length).toBe(3);
        const side = full.find((r) => r.id === s)!.rect;
        const parent = full.find((r) => r.id === p)!.rect;
        expect(side.x - (parent.x + parent.width)).toBeLessThan(100);
    });
});
