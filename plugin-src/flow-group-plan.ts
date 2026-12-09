/** Pure planning for flow group tools: membership and nesting rules, extras moves, z-order. No `figma` global. */
import { boundaryExtras, boundaryNeeds, type BoundaryExtras, type BoundaryInput } from './flow-group';
import { GROUP_CLEAR, ROUTE_TOP } from './flow-group';
import type { Move } from './grid';
import type { GroupStyle } from './flowmeta';
import type { Rect } from './rect';
import { ancestorsOf, descendantsOf, orderDeepestFirst, wouldCycle } from './group-tree';
import { cleanExtras, trackStart, type Extras, type ExtrasInput } from './tracks';

/** The group fields the rules need. A group's `screenIds` are its own screens only; a child's screens are not repeated on its parent. */
export type GroupRec = { id: string; name: string; parentId?: string; screenIds: string[]; style?: GroupStyle };

type Fail = { ok: false; error: string };

const unique = (xs: readonly string[]): string[] => [...new Set(xs)];
const ownerOf = (groups: readonly GroupRec[], screenId: string): GroupRec | undefined => groups.find((g) => g.screenIds.includes(screenId));

export type CreatePlan = { ok: true; name: string; screenIds: string[]; parentId: string | undefined; takeFromParent: string[] } | Fail;

/**
 * Membership rules for a new group. A screen is in at most one group, so every screen must be free, except that a
 * child may take screens from its parent or any ancestor (they move down into the child; the ancestors' boxes still wrap
 * them). Groups nest to any depth.
 */
export function planCreateGroup(existing: readonly GroupRec[], req: { name: string; screenIds: readonly string[]; parentId?: string }, onBoard: ReadonlySet<string>): CreatePlan {
    const name = req.name.trim();
    if (!name) return { ok: false, error: 'A flow group needs a name.' };
    const ids = unique(req.screenIds);
    if (!ids.length) return { ok: false, error: 'A flow group needs at least one screen.' };
    const unknown = ids.filter((id) => !onBoard.has(id));
    if (unknown.length) return { ok: false, error: `Not screens on this board: ${unknown.join(', ')}.` };
    const parent = req.parentId ? existing.find((g) => g.id === req.parentId) : undefined;
    if (req.parentId) {
        if (!parent) return { ok: false, error: `No parent flow group ${req.parentId}.` };
    }
    const lineage = new Set(parent ? [parent.id, ...ancestorsOf(existing, parent.id)] : []);
    const takeFromParent: string[] = [];
    for (const id of ids) {
        const owner = ownerOf(existing, id);
        if (!owner) continue;
        if (lineage.has(owner.id)) takeFromParent.push(id);
        else return { ok: false, error: `${id} is already in "${owner.name}" (${owner.id}). Remove it there first.` };
    }
    return { ok: true, name, screenIds: ids, parentId: parent?.id, takeFromParent };
}

export type UpdatePlan = { ok: true; name: string; screenIds: string[]; parentId: string | undefined; takeFromParent: string[]; removed: string[] } | Fail;

/** Membership and nesting rules for update_flow_group. `parentId: null` promotes a child to the top level. */
export function planUpdateGroup(
    existing: readonly GroupRec[],
    groupId: string,
    req: { name?: string; add?: readonly string[]; remove?: readonly string[]; parentId?: string | null },
    onBoard: ReadonlySet<string>,
): UpdatePlan {
    const group = existing.find((g) => g.id === groupId);
    if (!group) return { ok: false, error: `No flow group ${groupId}.` };
    const name = req.name === undefined ? group.name : req.name.trim();
    if (!name) return { ok: false, error: 'A flow group needs a name.' };

    let parentId = group.parentId;
    if (req.parentId === null) parentId = undefined;
    else if (typeof req.parentId === 'string') {
        const parent = existing.find((g) => g.id === req.parentId);
        if (!parent) return { ok: false, error: `No parent flow group ${req.parentId}.` };
        if (parent.id === group.id) return { ok: false, error: 'A flow group cannot be its own parent.' };
        if (wouldCycle(existing, group.id, parent.id)) return { ok: false, error: `"${parent.name}" (${parent.id}) is a descendant of "${group.name}", so it cannot be its parent.` };
        parentId = parent.id;
    }

    const remove = unique(req.remove ?? []);
    const notMembers = remove.filter((id) => !group.screenIds.includes(id));
    if (notMembers.length) return { ok: false, error: `Not in "${group.name}": ${notMembers.join(', ')}.` };

    const add = unique(req.add ?? []).filter((id) => !group.screenIds.includes(id) || remove.includes(id));
    const unknown = add.filter((id) => !onBoard.has(id));
    if (unknown.length) return { ok: false, error: `Not screens on this board: ${unknown.join(', ')}.` };
    const lineage = new Set(parentId ? [parentId, ...ancestorsOf(existing, parentId)] : []);
    const takeFromParent: string[] = [];
    for (const id of add) {
        const owner = ownerOf(existing, id);
        if (!owner || owner.id === group.id) continue;
        if (lineage.has(owner.id)) takeFromParent.push(id);
        else return { ok: false, error: `${id} is already in "${owner.name}" (${owner.id}). Remove it there first.` };
    }

    const screenIds = unique([...group.screenIds.filter((id) => !remove.includes(id)), ...add]);
    const hasChildren = existing.some((k) => k.parentId === group.id);
    if (!screenIds.length && !hasChildren) return { ok: false, error: `That would leave "${group.name}" empty. Use delete_flow_group to remove it.` };
    return { ok: true, name, screenIds, parentId, takeFromParent, removed: remove.filter((id) => !add.includes(id)) };
}

export type DeletePlan = { ok: true; screenIds: string[]; promote: string[]; newParentId: string | undefined } | Fail;

/** Deleting a group frees its screens and re-parents its children to the deleted group's own parent (the top level when it had none). */
export function planDeleteGroup(existing: readonly GroupRec[], groupId: string): DeletePlan {
    const group = existing.find((g) => g.id === groupId);
    if (!group) return { ok: false, error: `No flow group ${groupId}.` };
    return { ok: true, screenIds: [...group.screenIds], promote: existing.filter((k) => k.parentId === groupId).map((k) => k.id), newParentId: group.parentId };
}

export type AssignPlan = { ok: true; changes: { id: string; screenIds: string[] }[] } | Fail;

/**
 * Moves one screen into group `target` (null = no group), leaving whichever group held it. Used by move_screen and
 * duplicate_screen, so unlike `planUpdateGroup` it may leave the old group empty (it is then hidden, not deleted).
 */
export function planAssign(existing: readonly GroupRec[], screenId: string, target: string | null): AssignPlan {
    if (target !== null && !existing.some((g) => g.id === target)) return { ok: false, error: `No flow group ${target}.` };
    const changes: { id: string; screenIds: string[] }[] = [];
    for (const g of existing) {
        const has = g.screenIds.includes(screenId);
        if (g.id === target && !has) changes.push({ id: g.id, screenIds: [...g.screenIds, screenId] });
        else if (g.id !== target && has) changes.push({ id: g.id, screenIds: g.screenIds.filter((id) => id !== screenId) });
    }
    return { ok: true, changes };
}

const STYLE_KEYS: readonly string[] = ['color', 'strokeWeight', 'titleSize', 'padding', 'titleFill', 'titleColor'];

export type StyleResult = { ok: true; style: GroupStyle } | Fail;

/** `base` with the fields of a user-supplied style object laid over it. Unknown or ill-typed fields are errors. */
export function mergeStyle(base: GroupStyle, raw: unknown): StyleResult {
    if (raw === undefined) return { ok: true, style: base };
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ok: false, error: 'style must be an object.' };
    const o = raw as Record<string, unknown>;
    const unknown = Object.keys(o).filter((k) => !STYLE_KEYS.includes(k));
    if (unknown.length) return { ok: false, error: `Unknown style fields: ${unknown.join(', ')}.` };
    const style = { ...base };
    for (const k of ['color', 'titleFill', 'titleColor'] as const) {
        const v = o[k];
        if (v === undefined) continue;
        if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) return { ok: false, error: `style.${k} must be #RRGGBB.` };
        style[k] = v;
    }
    for (const k of ['strokeWeight', 'titleSize', 'padding'] as const) {
        const v = o[k];
        if (v === undefined) continue;
        if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) return { ok: false, error: `style.${k} must be a positive number.` };
        style[k] = v;
    }
    if (style.padding < GROUP_CLEAR) return { ok: false, error: `style.padding must be at least ${GROUP_CLEAR} (the clearance kept between a box line and content).` };
    return { ok: true, style };
}

export type ScreenFlowRef = { id: string; flowGroupId?: string | null };
export type Reconciled = { groups: GroupRec[]; changedGroups: string[]; screenFixes: { screenId: string; flowGroupId: string | null }[] };

/**
 * Group metas are the truth for membership; a screen's `flowGroupId` is a copy. Drops screens that are gone from a group,
 * keeps a screen in the first group that lists it, un-nests a child whose parent is missing or would make a cycle, and reports
 * which screens' `flowGroupId` must be rewritten (a hand-duplicated frame carries its source's).
 */
export function reconcileMembership(groups: readonly GroupRec[], screens: readonly ScreenFlowRef[]): Reconciled {
    const present = new Set(screens.map((s) => s.id));
    const byId = new Map(groups.map((g) => [g.id, g]));
    const claimed = new Set<string>();
    const owner = new Map<string, string>();
    const changed = new Set<string>();
    const resolved = new Map<string, string>();
    const out: GroupRec[] = groups.map((g) => {
        const screenIds = unique(g.screenIds).filter((id) => {
            if (!present.has(id) || claimed.has(id)) return false;
            claimed.add(id);
            owner.set(id, g.id);
            return true;
        });
        const parent = g.parentId ? byId.get(g.parentId) : undefined;
        const loops = !!parent && (parent.id === g.id || wouldCycle([...resolved].map(([id, parentId]) => ({ id, parentId })), g.id, parent.id));
        const parentId = parent && !loops ? g.parentId : undefined;
        if (parentId) resolved.set(g.id, parentId);
        if (screenIds.length !== g.screenIds.length || parentId !== g.parentId) changed.add(g.id);
        return { id: g.id, name: g.name, screenIds, ...(parentId ? { parentId } : {}), ...(g.style ? { style: g.style } : {}) };
    });
    const screenFixes = screens.flatMap((s) => {
        const want = owner.get(s.id) ?? null;
        return (s.flowGroupId ?? null) === want ? [] : [{ screenId: s.id, flowGroupId: want }];
    });
    return { groups: out, changedGroups: [...changed], screenFixes };
}

export type BaseGrid = { colWidth: number; rowHeight: number; screenW: number; screenH: number };
export type CellScreen = { id: string; col: number; row: number };

/**
 * Extras the board needs for its groups, from the screens' cells. Columns keep the whole base gutter for arrow lanes
 * and labels (the router never leaves it). Rows keep the base gap less `ROUTE_TOP`, because the lower screen's route
 * text already sits in that gap and `boundaryExtras` counts it separately.
 */
export function groupBoundaryExtras(groups: readonly GroupRec[], screens: readonly CellScreen[], base: BaseGrid, bonus?: BoundaryExtras): BoundaryExtras {
    const inputs = boundaryInputs(groups, screens, base);
    if (!inputs) return { colExtra: [], rowExtra: [] };
    const cols = boundaryExtras({ ...inputs.cols, ...(bonus ? { bonus } : {}) });
    const rows = boundaryExtras({ ...inputs.rows, ...(bonus ? { bonus } : {}) });
    return { colExtra: cols.colExtra, rowExtra: rows.rowExtra };
}

/** What a uniform grid must add to the base pitch so every boundary fits: the largest column and row need. */
export function groupBoundaryNeeds(groups: readonly GroupRec[], screens: readonly CellScreen[], base: BaseGrid): { col: number; row: number } {
    const inputs = boundaryInputs(groups, screens, base);
    if (!inputs) return { col: 0, row: 0 };
    return { col: boundaryNeeds(inputs.cols).col, row: boundaryNeeds(inputs.rows).row };
}

function boundaryInputs(groups: readonly GroupRec[], screens: readonly CellScreen[], base: BaseGrid): { cols: BoundaryInput; rows: BoundaryInput } | null {
    const owner = new Map<string, string>();
    for (const g of groups) for (const id of g.screenIds) if (!owner.has(id)) owner.set(id, g.id);
    const cellOf = new Map(screens.map((s) => [s.id, { col: s.col, row: s.row }]));
    const cellsOf = (id: string) => screens.filter((s) => owner.get(s.id) === id).map((s) => ({ col: s.col, row: s.row }));
    const boundary = groups.map((g) => ({
        id: g.id,
        ...(g.parentId ? { parentId: g.parentId } : {}),
        cells: cellsOf(g.id),
        ...(g.style ? { metrics: { padding: g.style.padding, strokeWeight: g.style.strokeWeight, titleSize: g.style.titleSize } } : {}),
    }));
    const ungrouped = screens.filter((s) => !owner.has(s.id)).map((s) => cellOf.get(s.id) as { col: number; row: number });
    if (!boundary.some((b) => b.cells.length)) return null;
    const colGap = base.colWidth - base.screenW;
    const rowGap = base.rowHeight - base.screenH;
    return {
        cols: { groups: boundary, ungrouped, base, laneBand: colGap },
        rows: { groups: boundary, ungrouped, base, laneBand: Math.max(0, rowGap - ROUTE_TOP) },
    };
}

export const sameExtras = (a: ExtrasInput | undefined, b: ExtrasInput | undefined): boolean => {
    const [x, y] = [cleanExtras(a), cleanExtras(b)];
    return x.length === y.length && x.every((b, i) => b.at === y[i]?.at && b.from === y[i]?.from && b.to === y[i]?.to && b.px === y[i]?.px);
};

/**
 * One move (cell to the same cell) for every screen whose position changes when the board's extras change: only screens
 * at or after a changed boundary AND inside its band. `applyMoves` shifts it by the difference between its new cell rect and where it is.
 */
export function extrasMoves(
    screens: readonly CellScreen[],
    meta: BaseGrid & { colExtra?: ExtrasInput; rowExtra?: ExtrasInput },
    next: { colExtra: ExtrasInput; rowExtra: ExtrasInput },
): Move[] {
    return screens
        .filter(
            (s) =>
                trackStart(s.col, meta.colWidth, meta.colExtra, s.row) !== trackStart(s.col, meta.colWidth, next.colExtra, s.row) ||
                trackStart(s.row, meta.rowHeight, meta.rowExtra, s.col) !== trackStart(s.row, meta.rowHeight, next.rowExtra, s.col),
        )
        .map((s) => ({ id: s.id, from: { col: s.col, row: s.row }, to: { col: s.col, row: s.row } }));
}

/**
 * Where the group layer goes among the page's children so it sits just above the board background (below every screen).
 * `childIds` are the siblings in z-order, bottom first; the holder itself may be among them. The result is its final index.
 */
export function holderIndex(childIds: readonly string[], boardId: string, holderId: string | null): number {
    const rest = childIds.filter((id) => id !== holderId);
    const at = rest.indexOf(boardId);
    return at === -1 ? rest.length : at + 1;
}

/**
 * Unlocks the group holder, boxes and titles. They stay editable on the canvas so a designer can select one title or box on
 * its own (a locked holder made the whole layer unclickable). The refit puts geometry back, so a stray drag is harmless.
 * Returns how many layers changed.
 */
export function unlockLayers(nodes: ReadonlyArray<{ locked: boolean } | null | undefined>): number {
    let changed = 0;
    for (const n of nodes) {
        if (!n || !n.locked) continue;
        n.locked = false;
        changed++;
    }
    return changed;
}

/** `#RRGGBB` as 0-1 channels. Anything else reads as white. */
export function hexToRgb(hex: string): { r: number; g: number; b: number } {
    const m = /^#([0-9a-fA-F]{6})$/.exec(hex);
    if (!m) return { r: 1, g: 1, b: 1 };
    const n = parseInt(m[1] as string, 16);
    return { r: ((n >> 16) & 255) / 255, g: ((n >> 8) & 255) / 255, b: (n & 255) / 255 };
}

/**
 * Box rectangles in the group holder: loose ones (older boards) and ones inside the per-group `Flow group · {name}`
 * wrappers, nested children of any depth included. Title frames are never searched.
 */
export function groupRectsIn<T extends { type: string; children?: readonly T[] }>(kids: readonly T[], depth = 64): T[] {
    const out: T[] = [];
    for (const k of kids) {
        if (k.type === 'RECTANGLE') out.push(k);
        else if (k.type === 'GROUP' && k.children && depth > 0) out.push(...groupRectsIn(k.children, depth - 1));
    }
    return out;
}

/**
 * Order to build the per-group wrappers in: deepest groups first, so each wrapper holds its own box, title and the wrappers
 * of its children (at any depth). Keeps the input order within a depth.
 */
export function wrapPlan(groups: readonly GroupRec[]): { id: string; childIds: string[] }[] {
    return orderDeepestFirst(groups).map((g) => ({ id: g.id, childIds: groups.filter((k) => k.parentId === g.id).map((k) => k.id) }));
}

export const wrapperName = (name: string): string => `Flow group · ${name}`;
export const holderName = (boardName: string): string => `Flow groups · ${boardName}`;
export const rectName = (name: string): string => `Group · ${name}`;
export const titleName = (name: string): string => `Group title · ${name}`;

export type InternalArrow = { from: string; to: string; rects: readonly Rect[] };

/**
 * Rects (arrow labels and lines) a group's box must wrap: those of arrows whose BOTH ends are screens of the group or of
 * its descendants. Arrows that cross a box edge are not included; their labels belong in the gap between boxes.
 */
export function internalArrowRects(groups: readonly GroupRec[], arrows: readonly InternalArrow[]): Map<string, Rect[]> {
    const out = new Map<string, Rect[]>();
    for (const g of groups) {
        const kin = new Set(descendantsOf(groups, g.id));
        const family = new Set([...g.screenIds, ...groups.filter((k) => kin.has(k.id)).flatMap((k) => k.screenIds)]);
        const rects = arrows.filter((a) => family.has(a.from) && family.has(a.to)).flatMap((a) => [...a.rects]);
        if (rects.length) out.set(g.id, rects);
    }
    return out;
}

const sameRect = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.width - b.width) < 0.5 && Math.abs(a.height - b.height) < 0.5;

/** Whether two fits drew the same boxes and title bars (so rerouting again cannot move any label's obstacles). */
export function sameBoxes(a: readonly { id: string; box: Rect; title: Rect }[], b: readonly { id: string; box: Rect; title: Rect }[]): boolean {
    return a.length === b.length && a.every((x) => {
        const y = b.find((k) => k.id === x.id);
        return !!y && sameRect(x.box, y.box) && sameRect(x.title, y.title);
    });
}
