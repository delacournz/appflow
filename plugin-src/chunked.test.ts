import { describe, expect, test } from 'bun:test';

import { drain, runTask, stage, type Task } from './chunked';

function* count(n: number, seen: number[]): Task<number> {
    let sum = 0;
    for (let i = 1; i <= n; i++) {
        yield;
        seen.push(i);
        sum += i;
    }
    return sum;
}

describe('chunked tasks', () => {
    test('drain runs a task to its value', () => {
        expect(drain(count(4, []))).toBe(10);
    });

    test('runTask pauses whenever the pacing says it is due and returns the value', async () => {
        const seen: number[] = [];
        let pauses = 0;
        let n = 0;
        const value = await runTask(count(6, seen), { due: () => ++n % 2 === 0, pause: async () => void pauses++ });
        expect(value).toBe(21);
        expect(pauses).toBe(3);
    });

    test('runTask never pauses when nothing is due', async () => {
        let pauses = 0;
        await runTask(count(5, []), { due: () => false, pause: async () => void pauses++ });
        expect(pauses).toBe(0);
    });

    test('a pause that throws closes the task: no step runs after it and finally blocks run', async () => {
        const seen: number[] = [];
        let closed = false;
        function* guarded(): Task<number> {
            try {
                for (let i = 1; i <= 100; i++) {
                    yield;
                    seen.push(i);
                }
                return 0;
            } finally {
                closed = true;
            }
        }
        let calls = 0;
        const run = runTask(guarded(), {
            due: () => true,
            pause: async () => {
                if (++calls === 3) throw new Error('cancelled');
            },
        });
        await expect(run).rejects.toThrow('cancelled');
        expect(seen.length).toBe(2);
        expect(closed).toBe(true);
    });

    test('reports how long each chunk ran', async () => {
        let t = 0;
        const chunks: number[] = [];
        function* slow(): Task<void> {
            t += 5;
            yield;
            t += 9;
            yield;
            t += 2;
        }
        await runTask(slow(), { due: () => true, pause: async () => void (t += 100), chunk: (ms) => chunks.push(ms), now: () => t });
        expect(chunks).toEqual([5, 9, 2]);
    });
});

describe('stages', () => {
    test('each chunk is reported with the stage that was running when it ended', async () => {
        let t = 0;
        const seen: [number, string][] = [];
        function* staged(): Task<void> {
            stage('a');
            t += 3;
            yield;
            stage('b');
            t += 40;
            yield;
            t += 1;
        }
        await runTask(staged(), { due: () => true, pause: async () => undefined, chunk: (ms, name) => seen.push([ms, name]), now: () => t });
        expect(seen).toEqual([[3, 'a'], [40, 'b'], [1, 'b']]);
    });
});
