/** Pure helpers for the flow group tree: groups nest to any depth through `parentId`. No `figma` global. */

export type TreeNode = { id: string; parentId?: string };

/** Ancestor ids, nearest first. A missing parent is listed as the last link; a cycle stops at the first repeat. */
export function ancestorsOf(nodes: readonly TreeNode[], id: string): string[] {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const out: string[] = [];
    const seen = new Set([id]);
    for (let up = byId.get(id)?.parentId; up && !seen.has(up); up = byId.get(up)?.parentId) {
        out.push(up);
        seen.add(up);
    }
    return out;
}

/** Every descendant id (children first, then theirs), never `id` itself. */
export function descendantsOf(nodes: readonly TreeNode[], id: string): string[] {
    const out: string[] = [];
    const seen = new Set([id]);
    for (let frontier = [id]; frontier.length; ) {
        const next: string[] = [];
        for (const n of nodes) {
            if (n.parentId && frontier.includes(n.parentId) && !seen.has(n.id)) {
                seen.add(n.id);
                out.push(n.id);
                next.push(n.id);
            }
        }
        frontier = next;
    }
    return out;
}

/** `id` and every descendant. */
export const familyIdsOf = (nodes: readonly TreeNode[], id: string): string[] => [id, ...descendantsOf(nodes, id)];

/** How many ancestors the group has (0 = top level). */
export const depthOf = (nodes: readonly TreeNode[], id: string): number => ancestorsOf(nodes, id).length;

/** Whether `id` is on a parent loop (walking up from it comes back to it). */
export function inCycle(nodes: readonly TreeNode[], id: string): boolean {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const seen = new Set([id]);
    for (let up = byId.get(id)?.parentId; up; up = byId.get(up)?.parentId) {
        if (up === id) return true;
        if (seen.has(up)) return false;
        seen.add(up);
    }
    return false;
}

/** Whether making `parentId` the parent of `id` would make a group its own ancestor. */
export const wouldCycle = (nodes: readonly TreeNode[], id: string, parentId: string): boolean => parentId === id || descendantsOf(nodes, id).includes(parentId);

/** The nodes ordered by depth, shallowest first; input order is kept within one depth. */
export function orderParentsFirst<T extends TreeNode>(nodes: readonly T[]): T[] {
    return nodes.map((n, i) => ({ n, i, d: depthOf(nodes, n.id) })).sort((a, b) => a.d - b.d || a.i - b.i).map((x) => x.n);
}

/** The nodes ordered by depth, deepest first; input order is kept within one depth. */
export function orderDeepestFirst<T extends TreeNode>(nodes: readonly T[]): T[] {
    return nodes.map((n, i) => ({ n, i, d: depthOf(nodes, n.id) })).sort((a, b) => b.d - a.d || a.i - b.i).map((x) => x.n);
}
