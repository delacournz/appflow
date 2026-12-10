import { describe, expect, test } from 'bun:test';

import { Cancelled, requestCancel, runCommand } from './perf';
import { loadBoard, rerouteBoards } from './flow';
import { buildBig } from './test-utils/big-board';

describe('planning a big board', () => {
    test('hands the editor back while it plans and keeps every chunk short', async () => {
        const big = buildBig();
        try {
            const run = await runCommand('big', async () => rerouteBoards([await loadBoard(big.boardId)], null, { force: true }));
            expect(run.stats.counts.yields).toBeGreaterThanOrEqual(3);
            expect(run.stats.counts.planMaxBlockMs).toBeLessThan(60);
        } finally {
            big.dispose();
        }
    });

    test('a cancel during planning stops between chunks and writes nothing', async () => {
        const big = buildBig();
        try {
            await runCommand('warm', async () => rerouteBoards([await loadBoard(big.boardId)], null, { force: true }));
            const before = big.world.log.length;
            const run = runCommand('stop', async () => rerouteBoards([await loadBoard(big.boardId)], null, { force: true }));
            setTimeout(() => requestCancel('stop'), 3);
            await expect(run).rejects.toBeInstanceOf(Cancelled);
            expect(big.world.log.length).toBe(before);
        } finally {
            big.dispose();
        }
    });
});
