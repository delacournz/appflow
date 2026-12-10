import { describe, expect, test } from 'bun:test';

import type { Task } from './chunked';
import { Cancelled, checkpoint, runPlanning, count, noteWrite, nodeMemo, phase, rememberNode, requestCancel, runCommand, sharedMemo, rememberShared, takeCancel } from './perf';

describe('runCommand', () => {
    test('collects phase timings and counts, and nests phases', async () => {
        const { value, stats } = await runCommand('a', async () => {
            await phase('load', async () => {
                count('nodeLookup', 3);
                await phase('inner', async () => new Promise((r) => setTimeout(r, 5)));
            });
            count('nodeLookup');
            return 7;
        });
        expect(value).toBe(7);
        expect(stats.counts.nodeLookup).toBe(4);
        expect(stats.timings.inner).toBeGreaterThanOrEqual(4);
        expect(stats.timings.load).toBeGreaterThanOrEqual(stats.timings.inner as number);
        expect(stats.timings.total).toBeGreaterThanOrEqual(stats.timings.load as number);
    });

    test('memos live for one command only', async () => {
        await runCommand('a', async () => {
            rememberNode('1:1', { id: '1:1' });
            rememberShared('1:1', 'ns', 'k', 'v');
            expect(nodeMemo('1:1')).toBeDefined();
            expect(sharedMemo('1:1', 'ns', 'k')).toBe('v');
        });
        await runCommand('b', async () => {
            expect(nodeMemo('1:1')).toBeUndefined();
            expect(sharedMemo('1:1', 'ns', 'k')).toBeUndefined();
        });
        expect(nodeMemo('1:1')).toBeUndefined();
    });

    test('outside a command everything is a no-op', async () => {
        count('x');
        rememberNode('9', {});
        expect(nodeMemo('9')).toBeUndefined();
        expect(await phase('p', async () => 3)).toBe(3);
        await checkpoint();
    });
});

describe('cancel', () => {
    test('a checkpoint throws Cancelled before the first write', async () => {
        const run = runCommand('c1', async () => {
            requestCancel('c1');
            await checkpoint();
            return 'done';
        });
        await expect(run).rejects.toBeInstanceOf(Cancelled);
    });

    test('after a write the command finishes', async () => {
        const { value } = await runCommand('c2', async () => {
            noteWrite();
            requestCancel('c2');
            await checkpoint();
            return 'done';
        });
        expect(value).toBe('done');
    });

    test('a request for a queued command is taken once', () => {
        requestCancel('q');
        expect(takeCancel('q')).toBe(true);
        expect(takeCancel('q')).toBe(false);
    });

    test('the next command runs normally after a cancelled one', async () => {
        await runCommand('c3', async () => {
            requestCancel('c3');
            await checkpoint();
        }).catch(() => undefined);
        const { value } = await runCommand('c4', async () => {
            await checkpoint();
            return 1;
        });
        expect(value).toBe(1);
    });
});

describe('checkpoint', () => {
    test('yields once the budget is spent', async () => {
        const { stats } = await runCommand('y', async () => {
            const end = Date.now() + 40;
            while (Date.now() < end);
            await checkpoint();
        });
        expect(stats.counts.yields).toBe(1);
    });
});

describe('runPlanning', () => {
    function* spin(chunks: number, ms: number, steps: number[]): Task<number> {
        for (let i = 0; i < chunks; i++) {
            const end = Date.now() + ms;
            while (Date.now() < end);
            steps.push(i);
            yield;
        }
        return chunks;
    }

    test('hands the editor back between slow chunks and reports the longest one', async () => {
        const { value, stats } = await runCommand('plan', () => runPlanning(spin(3, 20, [])));
        expect(value).toBe(3);
        expect(stats.counts.yields).toBeGreaterThanOrEqual(3);
        expect(stats.counts.planMaxBlockMs).toBeGreaterThanOrEqual(19);
        expect(stats.counts.planMaxBlockMs).toBeLessThan(80);
    });

    test('a cancel stops it between chunks: no later chunk runs', async () => {
        const steps: number[] = [];
        const run = runCommand('stop', () => runPlanning(spin(10, 20, steps)));
        setTimeout(() => requestCancel('stop'), 30);
        await expect(run).rejects.toBeInstanceOf(Cancelled);
        const at = steps.length;
        await new Promise((r) => setTimeout(r, 60));
        expect(steps.length).toBe(at);
        expect(at).toBeLessThan(10);
    });

    test('outside a command it just runs', async () => {
        expect(await runPlanning(spin(2, 1, []))).toBe(2);
    });
});
