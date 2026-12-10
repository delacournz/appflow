import { count, noteWrite, rememberShared, sharedMemo } from './perf';

type Shared = { id: string; getSharedPluginData(ns: string, key: string): string; setSharedPluginData(ns: string, key: string, value: string): void };

/** Shared plugin data, read from the node once per command. */
export function getShared(node: Shared, ns: string, key: string): string {
    const hit = sharedMemo(node.id, ns, key);
    if (hit !== undefined) return hit;
    count('sharedRead');
    const raw = node.getSharedPluginData(ns, key);
    rememberShared(node.id, ns, key, raw);
    return raw;
}

/** Writes shared plugin data and keeps the command's memo current. Counts as a write for cancellation. */
export function setShared(node: Shared, ns: string, key: string, value: string): void {
    noteWrite();
    node.setSharedPluginData(ns, key, value);
    rememberShared(node.id, ns, key, value);
}
