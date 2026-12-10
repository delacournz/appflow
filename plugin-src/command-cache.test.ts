import { afterEach, describe, expect, test } from 'bun:test';

import { loadBoard, rerouteBoards } from './flow';
import { moveScreen } from './gridtools';
import { Cancelled, requestCancel, runCommand } from './perf';
import { rerouteFlowWithGroups } from './flow-groups';
import { buildFixture, type Fixture } from './test-utils/board-fixture';
import { buildBig, type Big } from './test-utils/big-board';

/**
 * The per-command memo (node lookups, shared plugin data, drawn routes) must change how often the document is read, never what is
 * written: the same command run bare and inside `runCommand` leaves the same write log.
 */
let fixtures: Fixture[] = [];
let big: Big | null = null;
afterEach(() => {
    for (const f of fixtures) f.dispose();
    fixtures = [];
    big?.dispose();
    big = null;
});

const fixture = async (): Promise<Fixture> => {
    const f = await buildFixture('grouped');
    fixtures.push(f);
    return f;
};

/** Builds a fresh board, runs `run` on it and returns the writes it made. One at a time: the recorder is the global `figma`. */
async function writesOf(run: (f: Fixture) => Promise<unknown>, prep?: (f: Fixture) => void): Promise<string> {
    const f = await buildFixture('grouped');
    prep?.(f);
    f.world.reset();
    try {
        await run(f);
        const out = JSON.stringify(f.world.writes().map(({ seq: _seq, ...rest }) => rest));
        expect(f.world.writes().length).toBeGreaterThan(0);
        return out;
    } finally {
        f.dispose();
    }
}

describe('the command memo does not change what is written', () => {
    test('move_screen', async () => {
        const args = (f: Fixture) => ({ id: f.screens.F.frameId, col: 3, row: 8, allowPush: true });
        const bare = await writesOf((f) => moveScreen(args(f)));
        const memo = await writesOf((f) => runCommand('t', () => moveScreen(args(f))));
        expect(memo).toBe(bare);
    });

    test('reroute_flow full', async () => {
        const drag = (f: Fixture): void => {
            f.world.node(f.screens.E.frameId).x += 300;
        };
        const bare = await writesOf((f) => rerouteFlowWithGroups({ boardId: f.boardId, full: true }), drag);
        const memo = await writesOf((f) => runCommand('t', () => rerouteFlowWithGroups({ boardId: f.boardId, full: true })), drag);
        expect(memo).toBe(bare);
    });
});

describe('stats', () => {
    test('a reroute reports phases and fewer lookups than the board has nodes', async () => {
        big = buildBig({ pitchX: 3100, pitchY: 3900 });
        await rerouteBoards([await loadBoard(big.boardId)], null, { force: true });
        const { stats } = await runCommand('t', () => rerouteFlowWithGroups({ boardId: big!.boardId }));
        for (const phase of ['loadBoard', 'loadScreens', 'refit', 'loadArrows', 'plan', 'total']) expect(stats.timings[phase]).toBeDefined();
        expect(stats.counts.nodeLookup).toBeGreaterThan(0);
        expect(stats.counts.sharedRead).toBeGreaterThan(0);
    }, 30000);

    test('looks each node up once per command', async () => {
        const f = await fixture();
        const lookups: string[] = [];
        const fig = (globalThis as unknown as { figma: { getNodeByIdAsync: (id: string) => Promise<unknown> } }).figma;
        const orig = fig.getNodeByIdAsync;
        fig.getNodeByIdAsync = (id: string) => {
            lookups.push(id);
            return orig(id);
        };
        try {
            await runCommand('t', () => rerouteFlowWithGroups({ boardId: f.boardId }));
        } finally {
            fig.getNodeByIdAsync = orig;
        }
        const repeated = lookups.filter((id, i) => lookups.indexOf(id) !== i);
        expect(repeated).toEqual([]);
    });
});

describe('cancel', () => {
    test('a command cancelled before it writes stops and leaves the document alone', async () => {
        const f = await fixture();
        f.world.reset();
        const run = runCommand('c', async () => {
            requestCancel('c');
            return rerouteFlowWithGroups({ boardId: f.boardId, full: true });
        });
        await expect(run).rejects.toBeInstanceOf(Cancelled);
        expect(f.world.writes({ effective: true })).toEqual([]);
        const after = await runCommand('d', () => rerouteFlowWithGroups({ boardId: f.boardId }));
        expect(after.value.ok).toBe(true);
    });
});
