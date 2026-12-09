/** Pure planning for `move_group`: the distance a move covers and the groups its new footprint would land on. No `figma` global. */
import type { Rect } from './rect';

export type MoveArgs = { x?: number; y?: number; dx?: number; dy?: number };
export type Delta = { ok: true; dx: number; dy: number } | { ok: false; error: string };

/**
 * The distance to move. `x` / `y` are the target top-left of the group box (an axis left out stays put); `dx` / `dy` are
 * distances. The two forms cannot be mixed, and one of them is required.
 */
export function resolveDelta(args: MoveArgs, boxTopLeft: { x: number; y: number }): Delta {
    const absolute = args.x !== undefined || args.y !== undefined;
    const relative = args.dx !== undefined || args.dy !== undefined;
    if (absolute && relative) return { ok: false, error: 'Pass either x / y (target top-left of the group box) or dx / dy (distance), not both.' };
    if (!absolute && !relative) return { ok: false, error: 'move_group needs x and/or y (target top-left of the group box) or dx and/or dy (distance).' };
    if (absolute) return { ok: true, dx: args.x === undefined ? 0 : args.x - boxTopLeft.x, dy: args.y === undefined ? 0 : args.y - boxTopLeft.y };
    return { ok: true, dx: args.dx ?? 0, dy: args.dy ?? 0 };
}

export type Footprint = { id: string; name: string; rect: Rect };
export type Overlap = { id: string; name: string; kind: 'overlaps' | 'outside-parent' };

const intersects = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const contains = (outer: Rect, inner: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;

/**
 * Groups the moved footprints would land on. `others` are the groups outside the moved subtree and not its ancestors (box plus
 * title): any intersection is an `overlaps`. `ancestors` are the moved group's parents (their boxes): a moved footprint that
 * is not wholly inside one is `outside-parent`, since nothing refits that box afterwards.
 */
export function findOverlaps(moved: readonly Rect[], others: readonly Footprint[], ancestors: readonly Footprint[]): Overlap[] {
    const out: Overlap[] = [];
    for (const o of others) if (moved.some((m) => intersects(m, o.rect))) out.push({ id: o.id, name: o.name, kind: 'overlaps' });
    for (const a of ancestors) if (moved.some((m) => !contains(a.rect, m))) out.push({ id: a.id, name: a.name, kind: 'outside-parent' });
    return out;
}
