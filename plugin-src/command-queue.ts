/** Serialises plugin commands and hands the editor back between slices of long work. No `figma` global, so it runs under bun test. */

/** Runs the jobs it is given one at a time, in arrival order. A job's failure rejects only its own caller. */
export function createQueue(): <T>(job: () => Promise<T>) => Promise<T> {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(job: () => Promise<T>): Promise<T> => {
        const run = tail.then(job, job);
        tail = run.catch(() => undefined);
        return run;
    };
}

/** Returns a function to await in a loop: every `every`-th call waits one event-loop turn, so Figma can paint and handle input. */
export function yielder(every: number): () => Promise<void> {
    let n = 0;
    return async () => {
        if (++n % every === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    };
}
