import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens, resizeBoard } from './board-ops';
import { loadBoard, rerouteBoards } from './flow';
import { refitGroups, rerouteFlowWithGroups } from './flow-groups';
import { buildBig, type Big } from './test-utils/big-board';

/**
 * A hand-moved group followed by `reroute_flow { full: true }` must not shove the rest of the board about. The group sits where
 * the user dropped it: an overlap that was already there is reported, never repaired by pushing neighbours (and their
 * neighbours) right and down, which cannot be undone and once grew a 31k board to 64k.
 */
let open: Big | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

const DENSE = { pitchX: 3100, pitchY: 3900 };

async function settledBoard(): Promise<Big> {
    const big = buildBig(DENSE);
    open = big;
    await rerouteBoards([await loadBoard(big.boardId)], null, { force: true });
    const board = await loadBoard(big.boardId);
    const { screens } = await loadScreens(board, { full: true });
    const fit = await refitGroups(board, screens);
    await resizeBoard(board, screens, false, fit.extent);
    for (let i = 0; i < 3; i++) await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
    return big;
}

const positions = (big: Big): Map<string, { x: number; y: number }> => new Map(big.screenIds.map((id) => [id, { x: big.world.node(id).x, y: big.world.node(id).y }]));
const dragGroup = (big: Big, group: number, dx: number, dy: number): void => {
    for (const id of big.groupScreens[group] as string[]) {
        const frame = big.world.node(id);
        frame.x += dx;
        frame.y += dy;
    }
};
/** Screens that moved since `before`, as the largest distance any of them travelled. */
const farthest = (big: Big, before: ReadonlyMap<string, { x: number; y: number }>): { moved: number; max: number } => {
    let moved = 0;
    let max = 0;
    for (const id of big.screenIds) {
        const a = before.get(id) as { x: number; y: number };
        const d = Math.abs(big.world.node(id).x - a.x) + Math.abs(big.world.node(id).y - a.y);
        if (d > 1) moved++;
        max = Math.max(max, d);
    }
    return { moved, max };
};

describe('hand-moved group then reroute_flow full', () => {
    test('a group dragged 12000 px onto its neighbours pushes none of them', async () => {
        const big = await settledBoard();
        const group = 10;
        dragGroup(big, group, 12000, 0);
        const before = positions(big);
        const reply = await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
        expect(reply.ok).toBe(true);
        const moved = farthest(big, before);
        expect(moved.moved).toBe(0);
        expect(moved.max).toBe(0);
    }, 30000);

    test('a group dragged 1500 px down and right onto a neighbour pushes none of them', async () => {
        const big = await settledBoard();
        dragGroup(big, 10, 1500, 1200);
        const before = positions(big);
        const reply = await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
        expect(reply.ok).toBe(true);
        expect(farthest(big, before).moved).toBe(0);
    }, 30000);

    test('the overlap it leaves is still reported', async () => {
        const big = await settledBoard();
        dragGroup(big, 10, 12000, 0);
        const reply = await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
        if (!reply.ok) throw new Error(reply.error);
        const text = JSON.stringify(reply.result);
        expect(text).toContain('preexisting');
    }, 30000);
});
