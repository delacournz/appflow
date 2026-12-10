import { describe, expect, test } from 'bun:test';

import { createQueue, yielder } from './command-queue';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

describe('createQueue', () => {
    test('runs jobs one after another, never overlapping', async () => {
        const queue = createQueue();
        const log: string[] = [];
        const job = (name: string, ms: number) => async () => {
            log.push(`start ${name}`);
            await sleep(ms);
            log.push(`end ${name}`);
            return name;
        };
        const results = await Promise.all([queue(job('a', 20)), queue(job('b', 1)), queue(job('c', 1))]);
        expect(results).toEqual(['a', 'b', 'c']);
        expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c']);
    });

    test('a job that throws rejects its own caller and the queue carries on', async () => {
        const queue = createQueue();
        const failed = queue(async () => {
            throw new Error('boom');
        });
        const next = queue(async () => 'ok');
        await expect(failed).rejects.toThrow('boom');
        expect(await next).toBe('ok');
    });
});

describe('yielder', () => {
    test('lets the event loop run once per `every` calls', async () => {
        let ticks = 0;
        const timer = setInterval(() => ticks++, 1);
        const tick = yielder(10);
        const before = ticks;
        for (let i = 0; i < 9; i++) await tick();
        expect(ticks).toBe(before);
        await tick();
        await sleep(3);
        expect(ticks).toBeGreaterThan(before);
        clearInterval(timer);
    });
});
