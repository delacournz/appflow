/**
 * move_group: relocates a whole flow group, with every descendant group and every member screen, by one distance.
 *
 * Nothing is refitted or settled. Screens keep their local `col` / `row` / `layoutId` (they are relative to the group's grid),
 * so only the pixels move: member frames with their route text, label and badge, every subtree box and title, and every subtree
 * `layout` origin by the same delta. No group outside the subtree is touched or pushed. Only the arrows with an end in the subtree,
 * and those whose line now runs through the group's new box, are redrawn, and the board background grows to hold the new box.
 */
import { arrowScope, isGrouped, newDirty, resizeBoard, shiftScreen } from './board-ops';
import { arrowsCrossing, rectOf, rerouteBoards } from './flow';
import { groupContext, setGroupLayout, type LoadedGroup } from './flow-groups';
import { ancestorsOf, familyIdsOf } from './group-tree';
import { findOverlaps, resolveDelta, type Footprint } from './move-group-plan';
import { unionRect, type Rect } from './rect';
import { boardFrameOf, buildTouched, newTally, tallyReroute, touchedJson } from './touched';
import { bool, fail, num, ok, str, type Handler } from './types';

const footprintOf = (g: LoadedGroup): Rect | null => unionRect([rectOf(g.rect), ...(g.title ? [rectOf(g.title)] : [])]);
const shifted = (r: Rect, d: { dx: number; dy: number }): Rect => ({ ...r, x: r.x + d.dx, y: r.y + d.dy });
const named = (g: LoadedGroup): { id: string; name: string } => ({ id: g.id, name: g.meta.name });

export const moveGroup: Handler = async (args) => {
    const groupId = str(args, 'groupId')?.replace('-', ':');
    if (!groupId) return fail('move_group needs groupId.');
    const dryRun = bool(args, 'dryRun', false);
    const ctx = await groupContext(groupId, !dryRun);
    if ('error' in ctx) return fail(ctx.error);
    const { board, screens, groups, group } = ctx;
    if (!isGrouped(board)) return fail('move_group works on grouped boards only (each group has its own grid). Convert with reroute_flow { spacing: "grouped", dryRun: true } first.');

    const tree = groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}) }));
    const subtreeIds = new Set(familyIdsOf(tree, group.id));
    const ancestorIds = new Set(ancestorsOf(tree, group.id));
    const subtree = groups.filter((g) => subtreeIds.has(g.id));
    const box = rectOf(group.rect);
    const planned = resolveDelta({ x: num(args, 'x'), y: num(args, 'y'), dx: num(args, 'dx'), dy: num(args, 'dy') }, box);
    if (!planned.ok) return fail(planned.error);
    const delta = { dx: planned.dx, dy: planned.dy };

    const members = new Set(subtree.flatMap((g) => g.meta.screenIds));
    const moving = screens.filter((s) => members.has(s.node.id));
    const arrowIds = [...(arrowScope(board, newDirty({ screens: moving.map((s) => s.node.id) })) ?? [])].sort();

    const landing = subtree.flatMap((g) => {
        const r = footprintOf(g);
        return r ? [shifted(r, delta)] : [];
    });
    const asFootprint = (g: LoadedGroup, rect: Rect | null): Footprint[] => (rect ? [{ id: g.id, name: g.meta.name, rect }] : []);
    const overlaps = findOverlaps(
        landing,
        groups.filter((g) => !subtreeIds.has(g.id) && !ancestorIds.has(g.id)).flatMap((g) => asFootprint(g, footprintOf(g))),
        groups.filter((g) => ancestorIds.has(g.id)).flatMap((g) => asFootprint(g, rectOf(g.rect))),
    );
    const allowOverlap = bool(args, 'allowOverlap', false);
    const refused = overlaps.length > 0 && !allowOverlap;
    const list = overlaps.map((o) => `"${o.name}" (${o.id}, ${o.kind === 'overlaps' ? 'overlaps it' : 'would leave its box'})`).join('; ');
    if (refused && !dryRun) return fail(`move_group would put "${group.meta.name}" on ${overlaps.length} other group${overlaps.length === 1 ? '' : 's'}: ${list}. Nothing was changed. Choose another position, or pass allowOverlap: true (only with the user's OK).`);

    const dirty = newDirty({ screens: moving.map((s) => s.node.id), groups: subtree.map((g) => g.id) });
    const summary = {
        groupId: group.id,
        boardId: board.node.id,
        delta,
        moved: { groups: subtree.map(named), screens: moving.map((s) => ({ id: s.node.id, name: s.node.name })) },
        overlaps,
    };
    const none = delta.dx === 0 && delta.dy === 0;
    if (dryRun) {
        const touched = { screens: [...dirty.screens].sort(), arrows: arrowIds, groups: [...dirty.groups].sort(), pushed: [], boardResized: false, rippled: [] };
        return ok({ dryRun: true, ...summary, ...(refused ? { needsAllowOverlap: true } : {}), reroute: { arrowIds }, touched: touchedJson(none ? { ...touched, screens: [], arrows: [], groups: [] } : touched) });
    }
    if (none) return ok({ ...summary, reroute: { rerouted: 0, errors: [], warnings: [] }, touched: touchedJson({ screens: [], arrows: [], groups: [], pushed: [], boardResized: false, rippled: [] }) });

    const before = boardFrameOf(board);
    for (const s of moving) await shiftScreen(s, delta.dx, delta.dy);
    for (const g of subtree) {
        for (const node of [g.rect, ...(g.title ? [g.title] : [])]) {
            node.x += delta.dx;
            node.y += delta.dy;
        }
        if (g.meta.layout) setGroupLayout(g, { originX: g.meta.layout.originX + delta.dx, originY: g.meta.layout.originY + delta.dy });
    }
    await resizeBoard(board, screens, false, unionRect(subtree.flatMap((g) => footprintOf(g) ?? [])));
    const tally = newTally();
    const passers = await arrowsCrossing(board, landing, new Set(arrowIds));
    const reroute = tallyReroute(tally, await rerouteBoards([board], new Set([...arrowIds, ...passers])));
    const touched = buildTouched({ board, before, dirty, tally });
    return ok({ ...summary, reroute: { rerouted: reroute.rerouted ?? 0, errors: reroute.errors ?? [], warnings: reroute.warnings ?? [] }, touched: touchedJson(touched) });
};
