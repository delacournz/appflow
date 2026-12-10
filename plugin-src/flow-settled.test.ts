import { afterEach, describe, expect, test } from 'bun:test';

import type { JsonObject } from '../shared/protocol';
import { runCommand } from './perf';
import { FLOW_NAMESPACE, PLAN_KEY, SCREEN_KEY, type ScreenMeta } from './flowmeta';
import { growBoardToHold, listArrows, loadBoard, rerouteBoards } from './flow';
import { buildBig } from './test-utils/big-board';
import { buildFixture, SCREEN_H, SCREEN_W, type Fixture } from './test-utils/board-fixture';

let open: Fixture[] = [];
afterEach(() => {
    for (const f of open.reverse()) f.dispose();
    open = [];
});

/** Four extra screens touching F on every side: no line can reach F's edge, so the arrows into F always cross a screen. */
function wallIn(f: Fixture): string[] {
    const target = f.screen('F');
    const at = [
        { x: target.x - SCREEN_W, y: target.y },
        { x: target.x + SCREEN_W, y: target.y },
        { x: target.x, y: target.y - SCREEN_H },
        { x: target.x, y: target.y + SCREEN_H },
    ];
    return at.map((p, i) => {
        const frame = f.world.create('FRAME', { name: `Wall ${i}`, x: p.x, y: p.y, width: SCREEN_W, height: SCREEN_H, props: { fills: [], clipsContent: true } });
        const meta: ScreenMeta = { v: 1, kind: 'screen', boardId: f.boardId, col: 9, row: i, labelId: null, routeId: f.screens.F.routeId, groupId: null, badgeId: null, build: { status: 'not-built' } };
        frame.setSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY, JSON.stringify(meta));
        return frame.id;
    });
}

const reroute = async (f: Fixture): Promise<{ result: JsonObject; counts: Record<string, number>; writes: number }> => {
    const at = f.world.log.length;
    const run = await runCommand('t', async () => rerouteBoards([await loadBoard(f.boardId)], null, {}));
    return { result: run.value, counts: run.stats.counts, writes: f.world.log.slice(at).filter((w) => w.changed).length };
};

describe('an arrow nothing can route clear is planned once, not on every pass', () => {
    test('the first pass stamps it, the next pass keeps it, repeats its warning and writes nothing', async () => {
        const f = await buildFixture('uniform');
        open.push(f);
        wallIn(f);
        const first = await reroute(f);
        const stuck = (first.result.warnings as { arrowGroupId?: string; warning: string }[]).filter((w) => w.warning.includes('crosses a screen'));
        expect(stuck.length).toBeGreaterThan(0);
        for (const w of stuck) expect(f.world.node(w.arrowGroupId as string).getSharedPluginData(FLOW_NAMESPACE, PLAN_KEY)).not.toBe('');

        const second = await reroute(f);
        expect(second.writes).toBe(0);
        expect(second.counts.settledArrows).toBe(stuck.length);
        const again = (second.result.warnings as { arrowGroupId?: string; warning: string }[]).filter((w) => w.warning.includes('crosses a screen'));
        expect(again.map((w) => w.arrowGroupId).sort()).toEqual(stuck.map((w) => w.arrowGroupId).sort());
    });

    test('moving a wall makes the stamp stale, so the arrow is planned again', async () => {
        const f = await buildFixture('uniform');
        open.push(f);
        const walls = wallIn(f);
        await reroute(f);
        const wall = f.world.node(walls[0] as string);
        wall.x -= 40;
        const after = await reroute(f);
        expect(after.counts.settledArrows ?? 0).toBe(0);
    });

    test('a full reroute ignores stamps', async () => {
        const f = await buildFixture('uniform');
        open.push(f);
        wallIn(f);
        await reroute(f);
        const run = await runCommand('t', async () => rerouteBoards([await loadBoard(f.boardId)], null, { force: true }));
        expect(run.stats.counts.settledArrows ?? 0).toBe(0);
    });
});

describe('the board background holds every drawn line', () => {
    test('a line out on the ring past the background grows it on that side, and a line inside leaves it alone', async () => {
        const f = await buildFixture('uniform');
        open.push(f);
        const board = await loadBoard(f.boardId);
        const bg = f.world.node(f.boardId);
        const before = { x: bg.x, y: bg.y, width: bg.width, height: bg.height };
        expect(await growBoardToHold(board, [{ x: before.x + 50, y: before.y + 50 }, { x: before.x + 100, y: before.y + 50 }])).toBe(false);
        expect({ x: bg.x, y: bg.y, width: bg.width, height: bg.height }).toEqual(before);

        const ring = [{ x: before.x - 300, y: before.y + 50 }, { x: before.x + before.width + 500, y: before.y + before.height + 200 }];
        expect(await growBoardToHold(board, ring)).toBe(true);
        expect(bg.x).toBeLessThanOrEqual(before.x - 300);
        expect(bg.x + bg.width).toBeGreaterThanOrEqual(before.x + before.width + 500);
        expect(bg.y + bg.height).toBeGreaterThanOrEqual(before.y + before.height + 200);
        expect(bg.y).toBe(before.y);
    });

    test('a reroute leaves the background alone when every line is inside it', async () => {
        const f = await buildFixture('uniform');
        open.push(f);
        const bg = f.world.node(f.boardId);
        const before = { x: bg.x, y: bg.y, width: bg.width, height: bg.height };
        await reroute(f);
        expect({ x: bg.x, y: bg.y, width: bg.width, height: bg.height }).toEqual(before);
    });
});

describe('a big board with six targets walled in', () => {
    test('redraws without error, stamps what it cannot clear, and the next incremental pass plans none of them', async () => {
        const big = buildBig();
        try {
            const board = await loadBoard(big.boardId);
            const targets = listArrows(board).filter((e) => e.group.name.includes('Cross')).slice(0, 6).map((e) => big.world.node(e.meta.to));
            let n = 0;
            for (const t of targets) {
                for (const [dx, dy] of [[-SCREEN_W, 0], [SCREEN_W, 0], [0, -SCREEN_H], [0, SCREEN_H]] as const) {
                    const frame = big.world.create('FRAME', { name: `Wall ${n++}`, x: t.x + dx, y: t.y + dy, width: SCREEN_W, height: SCREEN_H, props: { fills: [], clipsContent: true } });
                    const meta: ScreenMeta = { v: 1, kind: 'screen', boardId: big.boardId, col: 9, row: n, labelId: null, routeId: null, groupId: null, badgeId: null, build: { status: 'not-built' } } as ScreenMeta;
                    frame.setSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY, JSON.stringify(meta));
                }
            }
            await runCommand('draw', async () => rerouteBoards([await loadBoard(big.boardId)], null, { force: true }));
            for (let i = 0; i < 2; i++) await runCommand('settle', async () => rerouteBoards([await loadBoard(big.boardId)], null, {}));
            const at = big.world.log.length;
            const run = await runCommand('noop', async () => rerouteBoards([await loadBoard(big.boardId)], null, {}));
            expect(big.world.log.slice(at).filter((w) => w.changed)).toHaveLength(0);
            expect(run.stats.counts.settledArrows ?? 0).toBeGreaterThan(0);
        } finally {
            big.dispose();
        }
    });
});
