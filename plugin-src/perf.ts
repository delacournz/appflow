/**
 * Per-command bookkeeping for the plugin's main thread: phase timings and counters for the reply, a memo of node lookups and
 * shared plugin data for the length of one command, time-based yielding so Figma can paint during long reads, and cancellation.
 * No `figma` global, so it runs under bun test. Commands run one at a time (`command-queue.ts`), so one context is active at most.
 */

import { runTask, type Task } from './chunked';

/** Yield to the editor when this many ms passed since the last yield. */
export const YIELD_AFTER_MS = 16;

/** Thrown at a checkpoint when the server gave up on the command before it wrote anything. */
export class Cancelled extends Error {
    constructor(readonly commandId: string) {
        super('Cancelled: the server stopped waiting for this command before it changed anything.');
        this.name = 'Cancelled';
    }
}

/** What a command reports about itself: ms per phase (phases may nest, so they can add up to more than `total`) and how many times each kind of read happened. */
export type Stats = { timings: Record<string, number>; counts: Record<string, number> };

type Context = {
    id: string;
    started: number;
    lastYield: number;
    wrote: boolean;
    timings: Map<string, number>;
    counts: Map<string, number>;
    nodes: Map<string, unknown>;
    shared: Map<string, string>;
};

let active: Context | null = null;
const cancelRequests = new Set<string>();

const now = (): number => Date.now();

const newContext = (id: string): Context => ({ id, started: now(), lastYield: now(), wrote: false, timings: new Map(), counts: new Map(), nodes: new Map(), shared: new Map() });

/** The context of the command running now, or null outside one (unit tests that call a handler directly). */
export const currentCommand = (): { id: string } | null => (active ? { id: active.id } : null);

/** Counts one read of kind `name` (`nodeLookup`, `sharedRead`, ...). */
export function count(name: string, n = 1): void {
    if (!active) return;
    active.counts.set(name, (active.counts.get(name) ?? 0) + n);
}

/** Runs `fn` and adds its wall time to `timings[name]`. */
export async function phase<T>(name: string, fn: () => Promise<T>): Promise<T> {
    const ctx = active;
    if (!ctx) return fn();
    const t0 = now();
    try {
        return await fn();
    } finally {
        ctx.timings.set(name, (ctx.timings.get(name) ?? 0) + (now() - t0));
    }
}

/** Called before the command changes the document. After the first call a cancel no longer aborts: half-written work is worse than finished work. */
export function noteWrite(): void {
    if (active) active.wrote = true;
}

/** Asks the command `id` to stop at its next checkpoint (before its first write), or never start if it is still queued. */
export function requestCancel(id: string): void {
    cancelRequests.add(id);
}

/** Whether `id` was cancelled while queued. Clears the request. */
export function takeCancel(id: string): boolean {
    return cancelRequests.delete(id);
}

/** Yield point for loops that read: waits one event-loop turn when the last one is long ago, then throws `Cancelled` if the server gave up before any write. */
export async function checkpoint(): Promise<void> {
    const ctx = active;
    if (!ctx) return;
    if (now() - ctx.lastYield >= YIELD_AFTER_MS) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        ctx.lastYield = now();
        count('yields');
    }
    if (!ctx.wrote && cancelRequests.has(ctx.id)) {
        cancelRequests.delete(ctx.id);
        throw new Cancelled(ctx.id);
    }
}

/** Records the longest value seen for `name` (a high-water mark such as the longest stretch that held the editor). */
export function noteMax(name: string, n: number): void {
    if (!active) return;
    active.counts.set(name, Math.max(active.counts.get(name) ?? 0, Math.round(n)));
}

/**
 * Runs a cooperative task (`chunked.ts`) as part of the command: pauses for the editor whenever the last chunk ran
 * `YIELD_AFTER_MS`, throws `Cancelled` there if the server gave up before any write (the task is closed, no step runs
 * after it), and records the longest chunk as `counts.planMaxBlockMs` and per stage as `counts['planBlock.<stage>']`.
 */
export function runPlanning<T>(task: Task<T>): Promise<T> {
    return runTask(task, {
        due: () => !!active && now() - active.lastYield >= YIELD_AFTER_MS,
        pause: checkpoint,
        chunk: (ms, stage) => {
            noteMax('planMaxBlockMs', ms);
            if (stage) noteMax(`planBlock.${stage}`, ms);
        },
    });
}

/** The memo for a node looked up by id in this command. Null outside a command. */
export function nodeMemo<T>(id: string): T | undefined {
    return active?.nodes.get(id) as T | undefined;
}
export function rememberNode(id: string, node: unknown): void {
    active?.nodes.set(id, node);
}

/** Shared plugin data read once per node and key in a command; a write through `rememberShared` keeps it current. */
export function sharedMemo(node: string, ns: string, key: string): string | undefined {
    return active?.shared.get(`${node}\u0000${ns}\u0000${key}`);
}
export function rememberShared(node: string, ns: string, key: string, value: string): void {
    active?.shared.set(`${node}\u0000${ns}\u0000${key}`, value);
}

/** Runs `job` as command `id` and returns its value with the stats it collected. */
export async function runCommand<T>(id: string, job: () => Promise<T>): Promise<{ value: T; stats: Stats }> {
    const ctx = newContext(id);
    active = ctx;
    try {
        const value = await job();
        return { value, stats: statsOf(ctx) };
    } finally {
        active = null;
        cancelRequests.delete(id);
    }
}

function statsOf(ctx: Context): Stats {
    const timings: Record<string, number> = {};
    for (const [k, v] of ctx.timings) timings[k] = v;
    timings.total = now() - ctx.started;
    const counts: Record<string, number> = {};
    for (const [k, v] of ctx.counts) counts[k] = v;
    return { timings, counts };
}

/** A Map that is empty at the start of every command and unused outside one. Replace-on-read callers use `get`/`set`/`delete` as usual. */
export function commandMap<V>(): { get(k: string): V | undefined; set(k: string, v: V): void; delete(k: string): void } {
    const maps = new WeakMap<object, Map<string, V>>();
    const mine = (): Map<string, V> | null => {
        if (!active) return null;
        let m = maps.get(active);
        if (!m) maps.set(active, (m = new Map()));
        return m;
    };
    return {
        get: (k) => mine()?.get(k),
        set: (k, v) => void mine()?.set(k, v),
        delete: (k) => void mine()?.delete(k),
    };
}

/** Adds `ms` to `timings[name]` for work timed by hand (a synchronous stretch `phase` cannot wrap). */
export function addTiming(name: string, ms: number): void {
    if (active) active.timings.set(name, (active.timings.get(name) ?? 0) + ms);
}
