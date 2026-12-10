import type { JsonObject } from '../shared/protocol';
import { BOARD_GRID, cellRectIn } from './layout-grid';
import { boardFrameOf, buildTouched, newTally, tallyReroute, touchedJson, type Touched } from './touched';
import { applyExtras, applyMoves, arrowScope, cellsOf, isGrouped, layoutOfScreen, loadScreens, newDirty, resizeBoard, type Dirty, type GridLookup, type Screen, type StaleFix } from './board-ops';
import { loadBoard, readMeta, rectOf, rerouteBoards, sceneById, type Board } from './flow';
import { addPreviewTo, checkGroupArg, groupGrids, loadGroups, previewPush, pushGroupsOf, pushRefusal, setGroupLayout, setScreenGroup, settleGrouped, strayPushes, refitGroups, type LoadedGroup, type PushedGroup, type PushPreview } from './flow-groups';
import type { Rect } from './rect';
import { BOARD_KEY, FLOW_NAMESPACE, parseBoardMeta, SCREEN_KEY, parseScreenMeta, type BoardMeta } from './flowmeta';
import { boardBounds, cellRect, compactedExtras, compactPlan, planMove, shiftedExtras, shiftPlan, type GridMeta, type Move, type ExtrasPair } from './grid';
import { boundsOfRects, compactGridPlan, planGridMove, shiftGridPlan, type GridScreen } from './grid-plan';
import { fail, num, ok, str, bool, type Handler, type MainReply } from './types';
import { getShared, setShared } from './plugin-data';

export const DEFAULT_ARROW_STYLE: BoardMeta['arrowStyle'] = { strokeVariableId: null, color: { r: 0.576, g: 0.839, b: 0.933 }, weight: 2, cornerRadius: 20 };
export const DARK_FILL: SolidPaint = { type: 'SOLID', color: { r: 0.067, g: 0.067, b: 0.067 } };

/** The screens as cells of their layout grids (`board` for ungrouped screens). Only meaningful on a grouped board. */
const gridScreens = (screens: Screen[]): GridScreen[] => screens.map((s) => ({ id: s.node.id, layoutId: layoutOfScreen(s.meta), col: s.meta.col, row: s.meta.row }));

/** A screen that changes group in the same call (move_screen with `group`): `groupId` null takes it out of every group. */
type Join = { screenId: string; groupId: string | null };

type FinishOpts = {
    dryRun?: boolean;
    join?: Join;
    /** Refuse (real run) or flag (dry run) a plan that pushes groups the change does not own, unless `allowPush`. Names the tool in the error. */
    guard?: { tool: string; allowPush: boolean };
    /** A preview the handler already made (and checked) before it wrote anything. */
    preview?: PushPreview | null;
};

/** The frames a grid plan moves screens to, and the cells and board meta that go with it. */
function plannedFrames(board: Board, screens: Screen[], moves: Move[], extras: ExtrasPair | undefined, grids: GridLookup | undefined) {
    const meta = extras ? { ...board.meta, colExtra: extras.colExtra, rowExtra: extras.rowExtra } : board.meta;
    const size = { width: board.meta.screenW, height: board.meta.screenH };
    const rects = new Map(screens.map((s) => [s.node.id, rectOf(s.node)]));
    const cells = new Map(screens.map((s) => [s.node.id, { col: s.meta.col, row: s.meta.row }]));
    const shifted = new Map<string, Rect>();
    for (const m of moves) {
        const have = rects.get(m.id);
        if (!have) continue;
        const want = m.to.layoutId !== undefined && grids ? cellRectIn(grids(m.to.layoutId), m.to.col, m.to.row, size) : cellRect(meta, m.to.col, m.to.row);
        if (want.x !== have.x || want.y !== have.y) shifted.set(m.id, { ...want });
        rects.set(m.id, { ...want });
        cells.set(m.id, { col: m.to.col, row: m.to.row });
    }
    return { meta, rects, cells, shifted };
}

/** Simulates a grid plan's refit and push on a grouped board (null on any other board). Reads only. */
async function previewMoves(board: Board, screens: Screen[], groups: LoadedGroup[], moves: Move[], extras: ExtrasPair | undefined, grids: GridLookup | undefined, join: Join | undefined): Promise<PushPreview | null> {
    if (!isGrouped(board) || !groups.length) return null;
    const { shifted } = plannedFrames(board, screens, moves, extras, grids);
    let defs = pushGroupsOf(groups);
    if (join) defs = defs.map((g) => ({ ...g, screenIds: [...g.screenIds.filter((id) => id !== join.screenId), ...(g.id === join.groupId ? [join.screenId] : [])] }));
    return previewPush(board, screens, groups, { frames: shifted, groups: defs });
}

/**
 * What a grid plan would write, without writing: the screens whose frame really shifts (plus the seed's), the arrows with an end on them,
 * the groups that hold them, and whether the board background would grow (or, for `shrink`, change). On a grouped board the refit and
 * push are simulated too (`previewPush`): pushed groups (`groups` and `pushed`), the screens they carry, and the boxes that grow.
 * The same sets `finish` reports as `touched` after a real run, except that arrows a refit or a lane clash would also redraw are not
 * known until the call runs.
 */
async function planTouched(board: Board, screens: Screen[], groups: LoadedGroup[], moves: Move[], shrink: boolean, extras: ExtrasPair | undefined, grids: GridLookup | undefined, seed: Dirty, preview: PushPreview | null): Promise<Touched> {
    const dirty = newDirty({ screens: seed.screens, groups: seed.groups, arrows: seed.arrows });
    const { meta, rects, cells, shifted } = plannedFrames(board, screens, moves, extras, grids);
    for (const id of shifted.keys()) dirty.screens.add(id);
    const frame = rectOf(board.node);
    let pushed: string[] = [];
    let grown = false;
    if (preview) {
        for (const [id, d] of preview.delta) {
            const r = rects.get(id);
            if (r) rects.set(id, { ...r, x: r.x + d.dx, y: r.y + d.dy });
        }
        grown = preview.boardResized;
    }
    const need = isGrouped(board) ? boundsOfRects(meta, [...rects.values()]) : boardBounds(meta, [...cells.values()]);
    const width = shrink ? need.x + need.width - frame.x : Math.max(frame.width, need.x + need.width - frame.x);
    const height = shrink ? need.y + need.height - frame.y : Math.max(frame.height, need.y + need.height - frame.y);
    for (const g of groups) if (g.meta.screenIds.some((id) => dirty.screens.has(id))) dirty.groups.add(g.id);
    if (preview) pushed = addPreviewTo(dirty, preview, new Set(seed.groups), groups);
    return {
        screens: [...dirty.screens].sort(),
        arrows: [...(arrowScope(board, dirty) ?? [])].sort(),
        groups: [...dirty.groups].sort(),
        pushed,
        boardResized: grown || Math.abs(width - frame.width) > 0.5 || Math.abs(height - frame.height) > 0.5,
        rippled: [],
    };
}

const preexistingJson = (preview: PushPreview | null): JsonObject => (preview?.preexisting.length ? { preexisting: preview.preexisting.map((p) => ({ kind: p.kind, ids: [...p.ids] })) } : {});

const pushJson = (list: readonly PushedGroup[]): JsonObject[] => list.map((g) => ({ id: g.id, name: g.name, screens: g.screens, dx: g.dx, dy: g.dy }));

/**
 * The tail of every grid tool. Only what the plan changed is touched: the screens `applyMoves` really shifts (plus whatever `seed` names,
 * such as the groups a moved screen left and joined) are `dirty`; the refit and the badge snap are scoped to them, every arrow is planned
 * but only those whose route changed are written, and the background only grows unless `shrink` (compact_board). On a grouped board a
 * last settle pass refits once more after the arrows are drawn, so a box wraps the labels that landed inside it. The reply lists
 * what was written as `touched`. With `dryRun` nothing is written and `touched` is the plan's, pushes included. With `guard`, a plan
 * that pushes a group the change does not own is refused before anything is written (a dry run reports `pushes` and
 * `needsAllowPush` instead).
 */
async function finish(board: Board, screens: Screen[], stale: StaleFix[], moves: Move[], shrink: boolean, extras?: ExtrasPair, grids?: GridLookup, seed?: Dirty, opts: FinishOpts = {}): Promise<MainReply> {
    const dryRun = opts.dryRun ?? false;
    const dirty = seed ?? newDirty();
    const staleOut = stale.map((s) => ({ ...s, fixedTo: { ...s.fixedTo } }));
    const groups = isGrouped(board) ? await loadGroups(board) : [];
    const preview = opts.preview !== undefined ? opts.preview : await previewMoves(board, screens, groups, moves, extras, grids, opts.join);
    let stray: PushedGroup[] = [];
    if (preview && opts.guard && !opts.guard.allowPush) {
        const targets = new Set([...dirty.screens, ...plannedFrames(board, screens, moves, extras, grids).shifted.keys()]);
        stray = strayPushes(preview, groups, targets, [...dirty.groups]);
        if (stray.length && !dryRun) return fail(pushRefusal(opts.guard.tool, stray));
    }
    if (dryRun) {
        const planned = await planTouched(board, screens, groups, moves, shrink, extras, grids, dirty, preview);
        return ok({
            dryRun: true,
            boardId: board.node.id,
            moves: moves.map((m) => ({ id: m.id, from: { ...m.from }, to: { ...m.to } })),
            stale: staleOut,
            ...(stray.length ? { needsAllowPush: true, pushes: pushJson(stray) } : {}),
            ...preexistingJson(preview),
            touched: touchedJson(planned),
        });
    }
    dirty.baseline = preview?.baseline ?? null;
    const before = boardFrameOf(board);
    const tally = newTally();
    if (extras) applyExtras(board, extras);
    const moved = await applyMoves(board, screens, moves, grids, dirty.screens);
    const first = await refitGroups(board, screens, { dirty, staleArrowsOf: new Set(moved.map((m) => String(m.id))) });
    let size = await resizeBoard(board, screens, shrink, first.extent);
    let reroute = tallyReroute(tally, await rerouteBoards([board]));
    let fit = first;
    if (isGrouped(board) && first.active) {
        const settled = await settleGrouped(board, screens, first, reroute, dirty, tally);
        fit = settled.fit;
        reroute = settled.reroute;
        size = await resizeBoard(board, screens, false, fit.extent);
    }
    const touched = buildTouched({ board, before, dirty, fit: { painted: [...first.painted, ...fit.painted], pushed: [...first.pushed, ...fit.pushed] }, tally });
    return ok({ boardId: board.node.id, moved, stale: staleOut, board: size, reroute, ...(first.active ? { groups: fit.summary } : {}), ...preexistingJson(preview), touched: touchedJson(touched) });
}

const wholeNumber = (v: number | undefined, fallback: number, min: number): number | null => {
    const n = v ?? fallback;
    return Number.isInteger(n) && n >= min ? n : null;
};

/** A dry run's stand-in for `setScreenGroup`: marks the screen's old and new group as touched without writing. */
function noteGroupChange(dirty: Dirty, screens: Screen[], screenId: string, groupId: string | null): void {
    const old = screens.find((s) => s.node.id === screenId)?.meta.flowGroupId;
    if (old) dirty.groups.add(old);
    if (groupId) dirty.groups.add(groupId);
}

export const moveScreen: Handler = async (args) => {
    const id = str(args, 'id');
    const col = num(args, 'col');
    const row = num(args, 'row');
    if (!id || col === undefined || row === undefined) return fail('move_screen needs id, col and row.');
    const node = await sceneById(id);
    if (!node) return fail(`No node ${id}.`);
    const stored = readMeta(node, SCREEN_KEY, parseScreenMeta);
    if (!stored) return fail(`${node.name} (${node.id}) is not an adopted screen. Run adopt_board first.`);
    const board = await loadBoard(stored.boardId);
    const dryRun = bool(args, 'dryRun', false);
    const dirty = newDirty({ screens: [node.id] });
    const { screens, stale } = await loadScreens(board, dryRun ? {} : { dirty });
    const swap = bool(args, 'swap', false);
    const groupArg = str(args, 'group');
    const target = groupArg !== undefined ? await checkGroupArg(board.node.id, groupArg) : null;
    if (target && !target.ok) return fail(target.error);
    if (!isGrouped(board)) {
        const plan = planMove(cellsOf(screens), node.id, col, row, swap);
        if (!plan.ok) return fail(plan.error);
        if (target) {
            const set = dryRun ? { ok: true as const } : await setScreenGroup(board, screens, node.id, target.groupId, dirty);
            if (!set.ok) return fail(set.error);
            if (dryRun) noteGroupChange(dirty, screens, node.id, target.groupId);
        }
        return finish(board, screens, stale, plan.moves, false, undefined, undefined, dirty, { dryRun });
    }

    const groups = await loadGroups(board);
    const toLayout = target ? target.groupId ?? BOARD_GRID : undefined;
    const plan = planGridMove(gridScreens(screens), node.id, col, row, swap, toLayout);
    if (!plan.ok) return fail(plan.error);
    if (plan.moves.some((m) => m.id !== node.id && m.from.layoutId !== m.to.layoutId)) return fail('A swap across two groups would change both screens\' groups. Move them one at a time.');
    const grids = groupGrids(board, groups);
    const into = toLayout ? groups.find((g) => g.id === toLayout) : undefined;
    if (dryRun && target) noteGroupChange(dirty, screens, node.id, target.groupId);
    const join: Join | undefined = target ? { screenId: node.id, groupId: target.groupId } : undefined;
    const allowPush = bool(args, 'allowPush', false);
    if (dryRun) return finish(board, screens, stale, plan.moves, false, undefined, groupGrids(board, groups), dirty, { dryRun, ...(join ? { join } : {}), guard: { tool: 'move_screen', allowPush } });
    const early = await previewMoves(board, screens, groups, plan.moves, undefined, grids, join);
    if (early && !allowPush) {
        const stray = strayPushes(early, groups, new Set([node.id, ...[...plan.moves.map((m) => m.id)]]), target?.groupId ? [target.groupId] : []);
        if (stray.length) return fail(pushRefusal('move_screen', stray));
    }
    if (into && !into.meta.layout) {
        const at = rectOf(node as FrameNode);
        const pitch = grids(BOARD_GRID);
        setGroupLayout(into, { originX: at.x - col * pitch.colWidth, originY: at.y - row * pitch.rowHeight });
    }
    if (target) {
        const set = await setScreenGroup(board, screens, node.id, target.groupId, dirty);
        if (!set.ok) return fail(set.error);
    }
    return finish(board, screens, stale, plan.moves, false, undefined, groupGrids(board, groups), dirty, { preview: early });
};

async function insertAlong(args: JsonObject, axis: 'col' | 'row'): Promise<MainReply> {
    const tool = axis === 'col' ? 'insert_columns' : 'insert_rows';
    const boardId = str(args, 'boardId');
    const after = num(args, 'after');
    if (!boardId || after === undefined) return fail(`${tool} needs boardId and after.`);
    const count = wholeNumber(num(args, 'count'), 1, 1);
    if (count === null || count > 50) return fail('count must be a whole number from 1 to 50.');
    if (!Number.isInteger(after) || after < -1) return fail('after must be a whole number, -1 or more (-1 inserts before the first).');
    const dryRun = bool(args, 'dryRun', false);
    const board = await loadBoard(boardId);
    const { screens, stale } = await loadScreens(board);
    const groupArg = str(args, 'groupId');
    if (!isGrouped(board)) {
        if (groupArg !== undefined) return fail(`${tool}: groupId only applies to a board with spacing "grouped".`);
        return finish(board, screens, stale, shiftPlan(cellsOf(screens), axis, after, count), false, shiftedExtras(board.meta, axis, after, count), undefined, undefined, { dryRun });
    }
    const target = groupArg !== undefined ? await checkGroupArg(board.node.id, groupArg) : null;
    if (target && !target.ok) return fail(target.error);
    const layoutId = target?.ok ? target.groupId ?? BOARD_GRID : BOARD_GRID;
    const grids = groupGrids(board, await loadGroups(board));
    return finish(board, screens, stale, shiftGridPlan(gridScreens(screens), layoutId, axis, after, count), false, undefined, grids, undefined, { dryRun, guard: { tool, allowPush: bool(args, 'allowPush', false) } });
}

export const insertColumns: Handler = (args) => insertAlong(args, 'col');
export const insertRows: Handler = (args) => insertAlong(args, 'row');

export const compactBoard: Handler = async (args) => {
    const boardId = str(args, 'boardId');
    if (!boardId) return fail('compact_board needs boardId.');
    const board = await loadBoard(boardId);
    const dryRun = bool(args, 'dryRun', false);
    const { screens, stale } = await loadScreens(board, dryRun ? {} : { full: true });
    if (isGrouped(board)) return finish(board, screens, stale, compactGridPlan(gridScreens(screens)), true, undefined, groupGrids(board, await loadGroups(board)), undefined, { dryRun });
    return finish(board, screens, stale, compactPlan(cellsOf(screens)), true, compactedExtras(board.meta, cellsOf(screens)), undefined, undefined, { dryRun });
};

async function fontFor(text: TextNode): Promise<FontName> {
    const current = text.fontName;
    const candidates: FontName[] = [...(current === figma.mixed ? [] : [current]), { family: 'Inter', style: 'Bold' }, { family: 'Inter', style: 'Regular' }];
    for (const font of candidates) {
        try {
            await figma.loadFontAsync(font);
            return font;
        } catch {
            continue;
        }
    }
    throw new Error('Could not load a font for the board heading.');
}

export async function findStyleBoard(): Promise<Board | null> {
    for (const n of figma.currentPage.children) {
        if (!readMeta(n, BOARD_KEY, parseBoardMeta)) continue;
        try {
            return await loadBoard(n.id);
        } catch {
            continue;
        }
    }
    return null;
}

export const createBoard: Handler = async (args) => {
    const name = str(args, 'name');
    if (!name) return fail('create_board needs name.');
    const colWidth = num(args, 'colWidth') ?? 700;
    const rowHeight = num(args, 'rowHeight') ?? 1112;
    const screenW = num(args, 'screenW') ?? 393;
    const screenH = num(args, 'screenH') ?? 852;
    const cols = wholeNumber(num(args, 'cols'), 4, 1);
    const rows = wholeNumber(num(args, 'rows'), 2, 1);
    if (cols === null || rows === null || cols > 50 || rows > 50) return fail('cols and rows must be whole numbers from 1 to 50.');
    if (![colWidth, rowHeight, screenW, screenH].every((n) => n > 0)) return fail('colWidth, rowHeight, screenW and screenH must be positive.');
    if (colWidth < screenW || rowHeight < screenH) return fail('colWidth and rowHeight must be at least the screen size, or the screens overlap.');

    const page = figma.currentPage;
    const styleBoard = await findStyleBoard();
    const margin = styleBoard?.meta.margin ?? 80;
    const labelOffset = styleBoard?.meta.labelOffset ?? 80;
    const arrowStyle = styleBoard?.meta.arrowStyle ?? DEFAULT_ARROW_STYLE;

    const rects = page.children.map(rectOf);
    const x = num(args, 'x') ?? (rects.length ? Math.max(...rects.map((r) => r.x + r.width)) + 200 : 0);
    const y = num(args, 'y') ?? (rects.length ? Math.min(...rects.map((r) => r.y)) : 0);

    const grid: GridMeta = { originX: x + margin, originY: y + margin + labelOffset, colWidth, rowHeight, screenW, screenH, labelOffset, margin };
    const bounds = boardBounds(grid, [{ col: cols - 1, row: rows - 1 }]);

    const styleBg = styleBoard?.node;
    let bg: RectangleNode;
    if (styleBg?.type === 'RECTANGLE') {
        bg = styleBg.clone();
        setShared(bg, FLOW_NAMESPACE, BOARD_KEY, '');
    } else {
        bg = figma.createRectangle();
        const fills = styleBg && 'fills' in styleBg && styleBg.fills !== figma.mixed ? styleBg.fills : [DARK_FILL];
        bg.fills = fills;
        if (styleBg && 'cornerRadius' in styleBg && typeof styleBg.cornerRadius === 'number') bg.cornerRadius = styleBg.cornerRadius;
    }
    page.appendChild(bg);
    bg.name = `Board background · ${name}`;
    bg.x = bounds.x;
    bg.y = bounds.y;
    bg.resize(bounds.width, bounds.height);

    const headingNode = styleBoard?.meta.headingId ? await sceneById(styleBoard.meta.headingId) : null;
    const headingStyle = headingNode?.type === 'TEXT' ? headingNode : (page.children.find((c): c is TextNode => c.type === 'TEXT' && c.name.startsWith('Board ·')) ?? null);
    const heading = headingStyle ? headingStyle.clone() : figma.createText();
    page.appendChild(heading);
    await figma.loadFontAsync(await fontFor(heading));
    heading.fontName = await fontFor(heading);
    if (!headingStyle) {
        heading.fontSize = 48;
        heading.fills = [{ type: 'SOLID', color: { r: 0.949, g: 0.949, b: 0.949 } }];
    }
    heading.characters = `Board · ${name}`;
    heading.name = `Board · ${name}`;
    heading.x = bounds.x;
    heading.y = bounds.y - heading.height - 24;

    const arrows = figma.createFrame();
    page.appendChild(arrows);
    arrows.name = `Flow arrows · ${name}`;
    arrows.fills = [];
    arrows.clipsContent = false;
    arrows.resize(1, 1);
    arrows.x = bounds.x;
    arrows.y = bounds.y;

    const meta: BoardMeta = { v: 1, kind: 'board', ...grid, headingId: heading.id, arrowsGroupId: arrows.id, arrowStyle };
    setShared(bg, FLOW_NAMESPACE, BOARD_KEY, JSON.stringify(meta));
    bg.locked = true;

    return ok({
        boardId: bg.id,
        headingId: heading.id,
        arrowsGroupId: arrows.id,
        bounds,
        grid: { originX: grid.originX, originY: grid.originY, colWidth, rowHeight, screenW, screenH, cols, rows },
        styledFrom: styleBoard ? styleBoard.node.id : null,
    });
};
