/**
 * Cooperative tasks: long pure computations written as generators that `yield` at safe points, so the plugin can hand the
 * editor back between chunks and stop between chunks when the command is cancelled. Every task also runs to the end
 * synchronously with `drain` (unit tests, one-shot callers). No `figma` global, so it runs under bun test.
 */

let current = '';
/** Names the stage the task is in now, so a long chunk can be blamed on it (`runTask` reports it with each chunk). */
export function stage(name: string): void {
    current = name;
}

/** A computation that yields at safe points and returns its value. */
export type Task<T> = Generator<void, T, void>;

/** Runs a task to the end without pausing. */
export function drain<T>(task: Task<T>): T {
    for (;;) {
        const step = task.next();
        if (step.done) return step.value;
    }
}

/** How a driver hands control back: `due` says whether the last chunk ran long enough to pause, `pause` waits (and may throw to stop the task). */
export type Pacing = { due: () => boolean; pause: () => Promise<void>; chunk?: (ms: number, stage: string) => void; now?: () => number };

/**
 * Runs a task chunk by chunk. After each chunk that ran past the pacing deadline it awaits `pause`; when that throws
 * the task is closed (its `finally` blocks run, no further step executes) and the error is rethrown.
 */
export async function runTask<T>(task: Task<T>, pacing: Pacing): Promise<T> {
    const now = pacing.now ?? Date.now;
    current = '';
    let from = now();
    for (;;) {
        const step = task.next();
        if (step.done) {
            pacing.chunk?.(now() - from, current);
            return step.value;
        }
        if (!pacing.due()) continue;
        pacing.chunk?.(now() - from, current);
        try {
            await pacing.pause();
        } catch (error) {
            task.return(undefined as never);
            throw error;
        }
        from = now();
    }
}
