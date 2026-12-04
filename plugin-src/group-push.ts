/**
 * Pure simulation of a grouped board's push: what moves when a box grows into a sibling. No `figma` global, no writes, so
 * `placeGroups` applies it and a dry run can read it.
 *
 * Each pass fits every box around its members (content footprints, internal arrow rects, children), takes the box together
 * with its title bar as the footprint, and lets `resolveOverlaps` push right or down. Pushed screens carry their footprint
 * and the arrows that run between two screens moved by the same amount, so a push never stretches a box over lines it left
 * behind. Repeats because a push can grow a parent, up to `maxPasses`.
 */
import { fitBox, GROUP_CLEAR, type BoxMetrics, type FittedBox } from './flow-group';
import { internalArrowRects, type GroupRec } from './flow-group-plan';
import { planBlockShifts } from './grid-plan';
import { overlapPairs, resolveOverlaps, type PlaceBox } from './group-place';
import { unionRect, type Rect } from './rect';

export type PushGroup = { id: string; parentId?: string; screenIds: readonly string[]; layout?: { originX: number; originY: number }; metrics: BoxMetrics };
export type PushArrow = { from: string; to: string; rects: readonly Rect[] };
export type GroupPushPlan = {
    /** Screens that move, with how far (right and down only). */
    screens: Map<string, { dx: number; dy: number }>;
    /** New layout origin of every group whose grid moved. */
    layouts: Map<string, { originX: number; originY: number }>;
    /** Groups whose grid origin moved (the keys of `layouts`). */
    groupIds: Set<string>;
    /** The boxes and titles after the push, for the groups that have content. */
    boxes: Map<string, FittedBox>;
    /** How far each group's grid origin moved (the keys of `layouts`). */
    layoutShifts: Map<string, { dx: number; dy: number }>;
    /** Sibling groups whose boxes (with titles) were closer than the clearance before any push: overlaps that were already there. */
    overlaps: [string, string][];
    /** Passes run, and whether the last one still had overlaps (the cap was hit). */
    passes: number;
    settled: boolean;
};

const MAX_PASSES = 8;
const moveRect = (r: Rect, d: { dx: number; dy: number }): Rect => ({ ...r, x: r.x + d.dx, y: r.y + d.dy });

/**
 * @param groups every flow group of the board with its metrics
 * @param contents each screen's content footprint (frame, route text, badge) by screen id
 * @param arrows each arrow's ends and label/line rects
 */
export function planGroupPush(groups: readonly PushGroup[], contents: ReadonlyMap<string, Rect>, arrows: readonly PushArrow[], opts: { clear?: number; maxPasses?: number } = {}): GroupPushPlan {
    const clear = opts.clear ?? GROUP_CLEAR;
    const maxPasses = opts.maxPasses ?? MAX_PASSES;
    const total = new Map<string, { dx: number; dy: number }>();
    const origins = new Map(groups.map((g) => [g.id, g.layout ? { ...g.layout } : null]));
    const shiftOf = (id: string) => total.get(id) ?? { dx: 0, dy: 0 };
    const recs: GroupRec[] = groups.map((g) => ({ id: g.id, name: g.id, screenIds: [...g.screenIds], ...(g.parentId ? { parentId: g.parentId } : {}) }));

    const fit = (): Map<string, FittedBox> => {
        const arrowRects = arrows.map((a) => {
            const [f, t] = [shiftOf(a.from), shiftOf(a.to)];
            const same = f.dx === t.dx && f.dy === t.dy;
            return { from: a.from, to: a.to, rects: same ? a.rects.map((r) => moveRect(r, f)) : [...a.rects] };
        });
        const inside = internalArrowRects(recs, arrowRects);
        const membersOf = (g: PushGroup): Rect[] => [...g.screenIds.flatMap((id) => (contents.has(id) ? [moveRect(contents.get(id) as Rect, shiftOf(id))] : [])), ...(inside.get(g.id) ?? [])];
        const out = new Map<string, FittedBox>();
        const kids = groups.filter((g) => g.parentId);
        for (const g of kids) {
            const m = membersOf(g);
            if (m.length) out.set(g.id, fitBox(m, [], g.metrics));
        }
        for (const g of groups.filter((x) => !x.parentId)) {
            const m = membersOf(g);
            const inner = kids.flatMap((k) => (k.parentId === g.id && out.has(k.id) ? [out.get(k.id) as FittedBox] : []));
            if (m.length || inner.length) out.set(g.id, fitBox(m, inner, g.metrics));
        }
        return out;
    };

    let boxes = fit();
    const placesOf = (): PlaceBox[] =>
        groups.flatMap((g) => {
            const f = boxes.get(g.id);
            const rect = f ? unionRect([f.box, f.title]) : null;
            return rect ? [{ id: g.id, rect, ...(g.parentId ? { parentId: g.parentId } : {}) }] : [];
        });
    const overlaps = overlapPairs(placesOf(), clear);
    let passes = 0;
    let settled = false;
    const moved = new Set<string>();
    for (; passes < maxPasses; ) {
        const places: PlaceBox[] = groups.flatMap((g) => {
            const f = boxes.get(g.id);
            const rect = f ? unionRect([f.box, f.title]) : null;
            return rect ? [{ id: g.id, rect, ...(g.parentId ? { parentId: g.parentId } : {}) }] : [];
        });
        const moves = resolveOverlaps(places, clear);
        if (!moves.length) {
            settled = true;
            break;
        }
        passes++;
        const shifts = planBlockShifts(moves, groups.map((g) => ({ id: g.id, ...(g.parentId ? { parentId: g.parentId } : {}), screenIds: g.screenIds, ...(g.layout ? { layout: g.layout } : {}) })));
        for (const [id, d] of shifts.screens) {
            const was = shiftOf(id);
            total.set(id, { dx: was.dx + d.dx, dy: was.dy + d.dy });
        }
        for (const [id, l] of shifts.layouts) {
            origins.set(id, l);
            moved.add(id);
        }
        boxes = fit();
    }
    if (!settled) settled = !resolveOverlaps(
        groups.flatMap((g) => {
            const f = boxes.get(g.id);
            const rect = f ? unionRect([f.box, f.title]) : null;
            return rect ? [{ id: g.id, rect, ...(g.parentId ? { parentId: g.parentId } : {}) }] : [];
        }),
        clear,
    ).length;
    const screens = new Map([...total].filter(([, d]) => d.dx !== 0 || d.dy !== 0));
    const layouts = new Map([...moved].flatMap((id) => (origins.get(id) ? [[id, origins.get(id) as { originX: number; originY: number }] as const] : [])));
    const layoutShifts = new Map([...layouts].flatMap(([id, l]) => {
        const was = groups.find((g) => g.id === id)?.layout;
        return was ? [[id, { dx: l.originX - was.originX, dy: l.originY - was.originY }] as const] : [];
    }));
    return { screens, layouts, groupIds: new Set(layouts.keys()), layoutShifts, overlaps, boxes, passes, settled };
}
