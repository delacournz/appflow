/**
 * Flow groups: labelled boxes (a stroked rectangle plus a title bar frame holding the name) around sets of screens on a board.
 *
 * Membership lives in plugin data: a `group` meta on the rectangle (its node id is the group id) and `flowGroupId` on each
 * screen. Screens stay top-level frames, so prototype Play keeps working. The boxes sit in an unclipped `Flow groups · {board}`
 * frame placed just above the board background and below every screen; the arrows frame stays on top of all of it.
 *
 * `refitGroups` is the one place geometry is decided: it widens the board's column/row boundaries so boxes and titles fit
 * (shifting the screens after each boundary), then fits every box to its members' footprints, deepest nested group first. It never calls
 * `finish` or `rerouteBoards`, so hooks can call it freely; callers reroute afterwards when `extrasChanged`.
 */
import type { JsonObject, JsonValue } from '../shared/protocol';
import { yielder } from './command-queue';
import { applyBanded, applyExtras, applyMoves, applyPitch, arrowScope, gridLookup, isGrouped, layoutOfScreen, newDirty, setPluginDataIfChanged, setSpacing, shiftScreen, cellsOf, loadScreens, resizeBoard, setGapExtra, snapBadges, writeBoardMeta, writeScreen, type Dirty, type GridLookup, type Screen } from './board-ops';
import { boundsOfRects, planRegrid } from './grid-plan';
import { PUSH_CAP, beyondCap, planGroupPush, type GroupPushPlan, type PushArrow, type PushGroup } from './group-push';
import { growBounds } from './duplicate-plan';
import { BOARD_GRID, cellRectIn, migrateToGrouped } from './layout-grid';
import { basePitchOf, pitchFromNeeds, samePitch, spacingOf } from './pitch';
import { runSettle } from './settle';
import { buildTouched, boardFrameOf, mergeTouched, newTally, tallyReroute, touchedJson, type Tally, type Touched } from './touched';
import { addBands, gapDeficits, hasDeficits, type Block, type Deficits } from './gap-fix';
import { boardsFor, connect, listArrows, loadBoard, readMeta, rectOf, rerouteBoards, rerouteFlow, sceneById, toLocal, type Board } from './flow';
import {
    TITLE_COLOR,
    TITLE_FILL,
    TITLE_PAD_X,
    fitBox,
    groupConflicts,
    memberContentRect,
    titleLineOf,
    validateNesting,
    titleHeightOf,
    type ConflictContent,
    type ConflictGroup,
    type FittedBox,
    type GroupIssue,
    type NestingIssue,
} from './flow-group';
import {
    extrasMoves,
    groupBoundaryExtras,
    groupBoundaryNeeds,
    internalArrowRects,
    sameBoxes,
    hexToRgb,
    holderIndex,
    holderName,
    unlockLayers,
    groupRectsIn,
    wrapPlan,
    wrapperName,
    mergeStyle,
    planAssign,
    planCreateGroup,
    planDeleteGroup,
    planUpdateGroup,
    reconcileMembership,
    rectName,
    sameExtras,
    titleName,
    type GroupRec,
} from './flow-group-plan';
import { FLOW_NAMESPACE, GROUP_KEY, GROUP_LAYER_KEY, SCREEN_KEY, parseGroupMeta, parseScreenMeta, type GroupMeta, type GroupStyle } from './flowmeta';
import { defaultMetrics, fitTree } from './flow-group';
import { ancestorsOf, depthOf, descendantsOf, orderParentsFirst } from './group-tree';
import { deferredGroupIds, effectiveScope, scopeFromInput, scopeLook, type ScopeLook } from './scope';
import { refreshBadge } from './badge';
import type { Rect } from './rect';
import { cleanExtras, type ExtrasInput } from './tracks';
import { unionRect } from './rect';
import { fail, ok, str, bool, type Handler } from './types';
import { phase } from './perf';
import { getShared, setShared } from './plugin-data';

const norm = (id: string) => id.replace('-', ':');
const bandsJson = (extras: ExtrasInput | undefined): JsonObject[] => cleanExtras(extras).map((b) => ({ at: b.at, from: b.from, to: b.to, px: b.px }));
/** Plugin data on the holder frame: the board's meta, name and rect, so a deleted background could be rebuilt. */
const BOARD_BACKUP_KEY = 'board-backup';
const TITLE_FONT: FontName = { family: 'Inter', style: 'Bold' };

/** `title` is the title bar frame; a legacy plain TEXT title is kept until the next paint replaces it with a bar. */
export type LoadedGroup = { id: string; rect: RectangleNode; title: FrameNode | TextNode | null; meta: GroupMeta };

const recOf = (g: LoadedGroup): GroupRec => ({ id: g.id, name: g.meta.name, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), screenIds: g.meta.screenIds, style: g.meta.style });

const metricsOf = (style: GroupStyle) => ({ padding: style.padding, strokeWeight: style.strokeWeight, titleSize: style.titleSize });

const defaultStyle = (depth: number): GroupStyle => ({ color: '#FFFFFF', titleFill: TITLE_FILL, titleColor: TITLE_COLOR, ...defaultMetrics(depth) });

/** `parentId` and its ancestors, nearest first: the groups whose boxes wrap a group nested under `parentId`. */
const lineageOf = (recs: readonly GroupRec[], parentId: string | undefined): string[] => (parentId ? [parentId, ...ancestorsOf(recs, parentId)] : []);

/** Nesting depth a new group under `parentId` gets (0 = top level). */
const depthUnder = (recs: readonly GroupRec[], parentId: string | undefined): number => (parentId ? depthOf(recs, parentId) + 1 : 0);

const boardNameOf = (board: Board): string => board.node.name.replace(/^Board background\s*·\s*/, '');

function findHolder(board: Board): FrameNode | null {
    const parent = board.node.parent;
    if (!parent || !('children' in parent)) return null;
    for (const c of parent.children) if (c.type === 'FRAME' && getShared(c, FLOW_NAMESPACE, GROUP_LAYER_KEY) === board.node.id) return c;
    return null;
}

/** Puts the holder just above the board background, below the screens. Cheap to repeat. */
function placeHolder(board: Board, holder: FrameNode): void {
    const parent = board.node.parent;
    if (!parent || !('children' in parent)) return;
    const at = holderIndex(parent.children.map((c) => c.id), board.node.id, holder.id);
    if (parent.children.indexOf(holder) !== at) parent.insertChild(at, holder);
}

function ensureHolder(board: Board): FrameNode {
    const existing = findHolder(board);
    const holder = existing ?? figma.createFrame();
    if (!existing) {
        const at = rectOf(board.node);
        holder.fills = [];
        holder.clipsContent = false;
        holder.resize(1, 1);
        holder.x = at.x;
        holder.y = at.y;
        setShared(holder, FLOW_NAMESPACE, GROUP_LAYER_KEY, board.node.id);
    }
    const name = holderName(boardNameOf(board));
    if (holder.name !== name) holder.name = name;
    placeHolder(board, holder);
    return holder;
}

export async function loadGroups(board: Board): Promise<LoadedGroup[]> {
    const holder = findHolder(board);
    if (!holder) return [];
    const out: LoadedGroup[] = [];
    for (const c of groupRectsIn(holder.children)) {
        if (c.type !== 'RECTANGLE') continue;
        const meta = readMeta(c, GROUP_KEY, parseGroupMeta);
        if (!meta || meta.boardId !== board.node.id) continue;
        const t = await sceneById(meta.titleId);
        out.push({ id: c.id, rect: c, title: t?.type === 'FRAME' || t?.type === 'TEXT' ? t : null, meta: { ...meta, rectId: c.id } });
    }
    return out;
}

/**
 * Group boxes and title bars as label obstacles for the router. Registered from main.ts (not here): flow.ts and this
 * module import each other, so a top-level registration here runs before flow.ts initialises its loader slot.
 */
export const groupObstacles = async (board: Board) => {
    const groups = await loadGroups(board);
    const byId = new Map(groups.map((g) => [g.id, g.meta]));
    return groups.map((g) => {
        const box = rectOf(g.rect);
        const t = g.title ? rectOf(g.title) : null;
        const tag = scopeLook(effectiveScope(g.meta, byId), g.meta.style).tag;
        return { box, title: { x: box.x, y: t ? t.y : box.y, width: box.width, height: t ? t.height : 0 }, strokeWeight: g.meta.style.strokeWeight, titleChars: g.meta.name.length + (tag ? tag.length + TAG_EXTRA_CHARS : 0) };
    });
};

/** Brings every screen's badge in line with its group's deferral, after membership or scope changed. */
async function syncScopeBadges(screens: readonly Screen[], groups: readonly LoadedGroup[]): Promise<void> {
    const deferred = deferredGroupIds(groups.map((g) => ({ id: g.id, ...g.meta })));
    for (const s of screens) await refreshBadge(s.node, s.meta, !!s.meta.flowGroupId && deferred.has(s.meta.flowGroupId));
}

/** Room the tag pill takes in the title bar beyond its text, in title characters (padding plus the gap before it). */
const TAG_EXTRA_CHARS = 3;

export const writeGroup = (g: LoadedGroup): void => void setPluginDataIfChanged(g.rect, GROUP_KEY, JSON.stringify(g.meta));

/** Stores where a group's own grid starts (its cell 0,0). */
export function setGroupLayout(g: LoadedGroup, layout: { originX: number; originY: number }): void {
    g.meta = { ...g.meta, layout };
    writeGroup(g);
}

function setFlowGroup(s: Screen, id: string | null): void {
    if ((s.meta.flowGroupId ?? null) === id) return;
    s.meta = { ...s.meta, flowGroupId: id };
    writeScreen(s.node, s.meta);
}

/** Brings stored membership in line with the screens that exist (see `reconcileMembership`), writing only when `write`. */
function reconcile(groups: LoadedGroup[], screens: Screen[], write: boolean): void {
    const r = reconcileMembership(groups.map(recOf), screens.map((s) => ({ id: s.node.id, flowGroupId: s.meta.flowGroupId })));
    for (const rec of r.groups) {
        const g = groups.find((x) => x.id === rec.id);
        if (!g || !r.changedGroups.includes(rec.id)) continue;
        const { parentId: _drop, ...rest } = g.meta;
        g.meta = { ...rest, screenIds: rec.screenIds, ...(rec.parentId ? { parentId: rec.parentId } : {}) };
        if (write) writeGroup(g);
    }
    for (const fix of r.screenFixes) {
        const s = screens.find((x) => x.node.id === fix.screenId);
        if (!s) continue;
        if (write) setFlowGroup(s, fix.flowGroupId);
        else s.meta = { ...s.meta, flowGroupId: fix.flowGroupId };
    }
}

export type Footprint = { frame: Rect; route: Rect | null; badge: Rect | null; content: Rect };

export async function footprintOf(s: Screen): Promise<Footprint> {
    const [route, label, badge] = await Promise.all([
        s.meta.routeId ? sceneById(s.meta.routeId) : null,
        s.meta.labelId ? sceneById(s.meta.labelId) : null,
        s.meta.badgeId ? sceneById(s.meta.badgeId) : null,
    ]);
    const frame = rectOf(s.node);
    const text = unionRect([route, label].flatMap((n) => (n ? [rectOf(n)] : [])));
    const badgeRect = badge ? rectOf(badge) : null;
    return { frame, route: text, badge: badgeRect, content: memberContentRect(frame, text ?? undefined, badgeRect ?? undefined) };
}

/** Assigns a node property only when its value differs, so a repaint of an unchanged box writes nothing. */
function put<N extends object, K extends keyof N>(node: N, key: K, value: N[K]): void {
    if (JSON.stringify(node[key]) === JSON.stringify(value)) return;
    node[key] = value;
}

/** Resizes a node only when its size differs by more than half a pixel. */
function fitSize(node: SceneNode & LayoutMixin, width: number, height: number): void {
    if (Math.abs(node.width - width) > 0.5 || Math.abs(node.height - height) > 0.5) node.resize(width, height);
}

function place(holder: FrameNode, node: SceneNode & LayoutMixin, at: { x: number; y: number }): void {
    const p = toLocal(holder, at);
    put(node, 'x', p.x);
    put(node, 'y', p.y);
}

/** Draws one group's box and title at `fit`. Returns the title's real rect (its height is known only after rendering). */
async function paintGroup(holder: FrameNode, g: LoadedGroup, fit: FittedBox, look: ScopeLook): Promise<Rect> {
    const { style, name } = g.meta;
    const rect = g.rect;
    put(rect, 'visible', true);
    put(rect, 'name', rectName(name));
    put(rect, 'fills', []);
    put(rect, 'strokes', [{ type: 'SOLID', color: hexToRgb(look.stroke) }]);
    put(rect, 'strokeWeight', style.strokeWeight);
    put(rect, 'dashPattern', look.dash);
    put(rect, 'strokeAlign', 'INSIDE');
    fitSize(rect, fit.box.width, fit.box.height);
    place(holder, rect, fit.box);

    const height = titleHeightOf(style.titleSize);
    const bar = await titleBarFor(holder, g);
    put(bar, 'visible', true);
    put(bar, 'name', titleName(name));
    put(bar, 'fills', [{ type: 'SOLID', color: hexToRgb(style.titleFill) }]);
    put(bar, 'layoutMode', 'HORIZONTAL');
    put(bar, 'primaryAxisSizingMode', 'FIXED');
    put(bar, 'counterAxisSizingMode', 'FIXED');
    put(bar, 'primaryAxisAlignItems', 'MIN');
    put(bar, 'counterAxisAlignItems', 'CENTER');
    put(bar, 'paddingLeft', TITLE_PAD_X);
    put(bar, 'paddingRight', TITLE_PAD_X);
    put(bar, 'paddingTop', Math.round((height - titleLineOf(style.titleSize)) / 2));
    put(bar, 'paddingBottom', bar.paddingTop);
    put(bar, 'itemSpacing', Math.round(style.titleSize * 0.5));
    put(bar, 'clipsContent', true);
    fitSize(bar, fit.box.width, height);
    const text = bar.children.find((c): c is TextNode => c.type === 'TEXT') ?? figma.createText();
    if (text.parent !== bar) bar.appendChild(text);
    await figma.loadFontAsync(TITLE_FONT);
    put(text, 'fontName', TITLE_FONT);
    put(text, 'fontSize', style.titleSize);
    put(text, 'lineHeight', { unit: 'PIXELS', value: titleLineOf(style.titleSize) });
    put(text, 'fills', [{ type: 'SOLID', color: hexToRgb(style.titleColor) }]);
    put(text, 'textAlignHorizontal', 'LEFT');
    put(text, 'textTruncation', 'ENDING');
    put(text, 'maxLines', 1);
    if (text.characters !== name) text.characters = name;
    // A FILL/HUG text child with HEIGHT auto-resize collapses to 0 width in a fixed bar, so pin an explicit width.
    put(text, 'layoutGrow', 0);
    put(text, 'textAutoResize', 'NONE');
    const tagWidth = await paintTag(bar, look, style);
    const room = fit.box.width - TITLE_PAD_X * 2 - (tagWidth ? tagWidth + bar.itemSpacing : 0);
    fitSize(text, Math.max(1, tagWidth ? Math.min(room, naturalWidth(text)) : room), titleLineOf(style.titleSize));
    put(text, 'name', name);
    const at = { x: fit.box.x, y: fit.box.y - height };
    place(holder, bar, at);
    return { x: at.x, y: at.y, width: fit.box.width, height };
}

/**
 * The scope tag pill after the name in the title bar (`look.tag`), or none. Returns its width, 0 when there is no tag.
 * The pill is the bar's only FRAME child; the name is its only TEXT child.
 */
async function paintTag(bar: FrameNode, look: ScopeLook, style: GroupStyle): Promise<number> {
    const old = bar.children.find((c): c is FrameNode => c.type === 'FRAME');
    if (!look.tag) {
        old?.remove();
        return 0;
    }
    const pill = old ?? figma.createFrame();
    if (pill.parent !== bar) bar.appendChild(pill);
    const line = titleLineOf(style.titleSize);
    const size = Math.round(style.titleSize * 0.7);
    const padX = Math.round(style.titleSize * 0.35);
    put(pill, 'name', `Group tag · ${look.tag}`);
    put(pill, 'layoutMode', 'NONE');
    put(pill, 'fills', [{ type: 'SOLID', color: hexToRgb(look.stroke) }]);
    put(pill, 'cornerRadius', Math.round(line / 2));
    put(pill, 'clipsContent', false);
    put(pill, 'layoutGrow', 0);
    const label = pill.children.find((c): c is TextNode => c.type === 'TEXT') ?? figma.createText();
    if (label.parent !== pill) pill.appendChild(label);
    put(label, 'fontName', TITLE_FONT);
    put(label, 'fontSize', size);
    put(label, 'fills', [{ type: 'SOLID', color: hexToRgb(look.tagText) }]);
    put(label, 'textAutoResize', 'WIDTH_AND_HEIGHT');
    if (label.characters !== look.tag) label.characters = look.tag;
    put(label, 'name', look.tag);
    const width = Math.ceil(label.width) + padX * 2;
    fitSize(pill, width, line);
    put(label, 'x', padX);
    put(label, 'y', Math.round((line - label.height) / 2));
    return width;
}

/** The width a text needs on one line, so a tag after it sits right after the name. Leaves the text at fixed size. */
function naturalWidth(text: TextNode): number {
    text.textAutoResize = 'WIDTH_AND_HEIGHT';
    const w = Math.ceil(text.width);
    text.textAutoResize = 'NONE';
    return w;
}

/**
 * The group's title bar frame. A group drawn with a plain TEXT title (or whose title is gone) gets a new bar and its
 * `titleId` is updated, so old boards migrate on the next refit.
 */
async function titleBarFor(holder: FrameNode, g: LoadedGroup): Promise<FrameNode> {
    if (g.title && g.title.type === 'FRAME') return g.title;
    if (g.title) g.title.remove();
    const bar = figma.createFrame();
    holder.appendChild(bar);
    g.title = bar;
    g.meta = { ...g.meta, titleId: bar.id };
    writeGroup(g);
    return bar;
}

/**
 * Wraps each group's box and title in a `Flow group · {name}` Figma group, with child groups' wrappers inside their
 * parent's, so a designer can select or hide one section as a unit. A group whose wrapper already holds exactly its box,
 * title and child wrappers keeps it (a new id on every refit would touch every group); only a group without one (new, or its
 * members changed) is wrapped, after its box and title move back into the holder. `force` rebuilds every wrapper.
 */
function wrapGroups(layer: FrameNode, groups: LoadedGroup[], force = false): void {
    const byId = new Map(groups.map((g) => [g.id, g]));
    const wrappers = new Map<string, GroupNode>();
    for (const step of wrapPlan(groups.map(recOf))) {
        const g = byId.get(step.id);
        if (!g) continue;
        const kids = step.childIds.flatMap((id) => {
            const w = wrappers.get(id);
            return w ? [w] : [];
        });
        const members: SceneNode[] = [g.rect, ...(g.title ? [g.title] : []), ...kids];
        const have = g.rect.parent;
        if (!force && have && have.type === 'GROUP' && have.children.length === members.length && members.every((m) => m.parent === have)) {
            wrappers.set(g.id, have);
            continue;
        }
        for (const m of members) layer.appendChild(m);
        const wrapper = figma.group(members, layer);
        wrapper.name = wrapperName(g.meta.name);
        wrappers.set(g.id, wrapper);
    }
}

/**
 * Whether every fitted group's box and title already sit in one `Flow group ·` wrapper, nested in its parent group's wrapper
 * (or directly in the holder). When they do, a refit leaves the wrappers alone: rebuilding them would give every group a
 * new id. Also renames a wrapper whose group was renamed.
 */
function wrappersIntact(layer: FrameNode, fitted: readonly LoadedGroup[]): boolean {
    const byId = new Map(fitted.map((g) => [g.id, g]));
    for (const g of fitted) {
        const wrapper = g.rect.parent;
        if (!wrapper || wrapper.type !== 'GROUP') return false;
        if (g.title && g.title.parent !== wrapper) return false;
        const parent = g.meta.parentId ? byId.get(g.meta.parentId) : undefined;
        if (wrapper.parent !== (parent ? parent.rect.parent : layer)) return false;
    }
    for (const g of fitted) {
        const wrapper = g.rect.parent as GroupNode;
        const name = wrapperName(g.meta.name);
        if (wrapper.name !== name) wrapper.name = name;
    }
    return true;
}

const closeTo = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) <= 0.5 && Math.abs(a.y - b.y) <= 0.5 && Math.abs(a.width - b.width) <= 0.5 && Math.abs(a.height - b.height) <= 0.5;

/** Whether a group's box and title bar are already drawn at `fit`, visible, with a title bar frame. */
const drawnAt = (g: LoadedGroup, fit: FittedBox): boolean =>
    g.rect.visible && !!g.title && g.title.type === 'FRAME' && g.title.visible && closeTo(rectOf(g.rect), fit.box) && closeTo(rectOf(g.title), fit.title);

/** Banded fixes measured from the drawn boxes. */
type Bonus = Pick<Deficits, 'colExtra' | 'rowExtra'>;

export type RefitResult = {
    /** The board has at least one flow group. */
    active: boolean;
    /** Union of every box and title, or null. The board background must hold it (see `resizeBoard`). */
    extent: Rect | null;
    extrasChanged: boolean;
    /** Screens shifted because the boundaries changed (or, on a grouped board, pushed by a growing neighbour or snapped onto a grid). */
    shifted: number;
    /** Every screen whose frame really moved in this refit. Also added to `opts.dirty.screens`, so arrows ending on them are redrawn. */
    moved: string[];
    /** Groups whose box and title were written (`dirty.groups`, or a box that no longer matched its fit). Added to `opts.dirty.groups`. */
    painted: string[];
    /** Groups none of the call's dirty screens or groups belong to whose screens were pushed aside by a grown neighbour box. */
    pushed: string[];
    /** Grouped boards: screens that joined a grid and did not land on it, moved to the nearest free cell. */
    snapped: { id: string; name: string; to: { layoutId: string; col: number; row: number } }[];
    issues: GroupIssue[];
    nesting: NestingIssue[];
    emptyGroups: string[];
    /** Extra room the drawn boxes still need (see gap-fix.ts); empty when every gap is wide enough. */
    deficits: Deficits;
    boxes: { id: string; name: string; parentId?: string; box: Rect; title: Rect; strokeWeight: number }[];
    summary: JsonObject;
};

const INACTIVE: RefitResult = { active: false, extent: null, extrasChanged: false, shifted: 0, moved: [], painted: [], pushed: [], snapped: [], issues: [], nesting: [], emptyGroups: [], deficits: { colExtra: [], rowExtra: [], uniform: { col: 0, row: 0 } }, boxes: [], summary: {} };

const json = (v: unknown): JsonValue => v as JsonValue;

/**
 * Recomputes the board's boundary extras from its groups, shifts the screens after every changed boundary, then fits and
 * redraws every box and title. A board with groups lets groups own its extras: they are replaced by what the groups need.
 * With no groups left, extras are only cleared when `releaseExtras` (the last group was just deleted).
 *
 * With `dirty` the refit is scoped to what the calling tool changed: every box is still measured (a grown box can push a
 * neighbour), but a box is written only when it is in `dirty.groups`, or no longer matches its fit. Badges snap only for
 * `dirty.screens`. Screens it shifts and groups it repaints are added to `dirty`. Without `dirty` every box is redrawn.
 * Existing `Flow group ·` wrappers are kept while they still hold the right boxes.
 */
type RefitOpts = { /** Screens that moved since their arrows were drawn: those arrows still run from the old place, so no box wraps them yet (the settle refit after the reroute does). */ staleArrowsOf?: ReadonlySet<string>; releaseExtras?: boolean; bonus?: Bonus; pitchExtra?: { col: number; row: number }; dirty?: Dirty; baseline?: GroupPushPlan | null; pushCap?: PushCap };
export const refitGroups = (board: Board, screens: Screen[], opts: RefitOpts = {}): Promise<RefitResult> => phase('refit', () => refitGroupsNow(board, screens, opts));
async function refitGroupsNow(board: Board, screens: Screen[], opts: RefitOpts): Promise<RefitResult> {
    const groups = await loadGroups(board);
    const holder = findHolder(board);
    const dirty = opts.dirty;
    const movedIds = new Set<string>();
    const touchedByCall = (g: LoadedGroup): boolean => !!dirty && (dirty.groups.has(g.id) || g.meta.screenIds.some((id) => dirty.screens.has(id)));
    const untouchedBefore = new Set(groups.filter((g) => !touchedByCall(g)).map((g) => g.id));
    const leftovers = !!(board.meta.colExtra || board.meta.rowExtra || board.meta.gapExtra || board.meta.baseColWidth !== undefined);
    await syncScopeBadges(screens, groups);
    if (!groups.length && isGrouped(board)) {
        const orphans = screens.some((s) => (s.meta.layoutId ?? BOARD_GRID) !== layoutOfScreen(s.meta));
        const snapped = orphans ? await regridBoard(board, groups, screens) : [];
        for (const m of snapped) movedIds.add(m.id);
        if (holder && !holder.children.length) holder.remove();
        for (const id of movedIds) dirty?.screens.add(id);
        return { ...INACTIVE, shifted: snapped.length, moved: [...movedIds], snapped };
    }
    if (!groups.length && !(opts.releaseExtras && leftovers)) {
        if (holder && !holder.children.length) holder.remove();
        return INACTIVE;
    }
    reconcile(groups, screens, true);

    const cells = cellsOf(screens);
    let extrasChanged = false;
    let shifted = 0;
    const allMoves = () => cells.map((c) => ({ id: c.id, from: { col: c.col, row: c.row }, to: { col: c.col, row: c.row } }));
    let snapped: RefitResult['snapped'] = [];
    const pushed = new Set<string>();
    if (isGrouped(board)) {
        if (groups.length) {
            snapped = await regridBoard(board, groups, screens);
            for (const m of snapped) movedIds.add(m.id);
            const placed = await placeGroups(board, groups, screens, opts.baseline ?? dirty?.baseline, opts.pushCap, opts.staleArrowsOf);
            for (const id of placed.screenIds) movedIds.add(id);
            for (const r of placed.refused) opts.pushCap?.refused.set(r.id, r);
            for (const id of placed.groupIds) if (untouchedBefore.has(id)) pushed.add(id);
            shifted = snapped.length + placed.screenIds.size;
        }
    } else if (spacingOf(board.meta) === 'uniform') {
        const base = basePitchOf(board.meta);
        const needs = groups.length ? groupBoundaryNeeds(groups.map(recOf), cells, { ...base, screenW: board.meta.screenW, screenH: board.meta.screenH }) : { col: 0, row: 0 };
        const more = opts.pitchExtra ?? { col: 0, row: 0 };
        const pitch = pitchFromNeeds(base, { col: needs.col + more.col, row: needs.row + more.row });
        const m = board.meta;
        const dirty = !samePitch(pitch, { colWidth: m.colWidth, rowHeight: m.rowHeight }) || !!(m.colExtra || m.rowExtra || m.gapExtra) || m.spacing !== 'uniform';
        if (dirty) {
            applyPitch(board, base, pitch, groups.length > 0);
            shifted = (await applyMoves(board, screens, allMoves(), undefined, movedIds)).length;
            extrasChanged = true;
        }
    } else {
        if (!groups.length) setGapExtra(board, null);
        const restored = board.meta.baseColWidth !== undefined || board.meta.baseRowHeight !== undefined;
        if (restored) applyBanded(board);
        const desired = groupBoundaryExtras(groups.map(recOf), cells, board.meta, opts.bonus ?? board.meta.gapExtra);
        if (restored || !sameExtras(board.meta.colExtra, desired.colExtra) || !sameExtras(board.meta.rowExtra, desired.rowExtra)) {
            const moves = restored ? allMoves() : extrasMoves(cells, board.meta, desired);
            applyExtras(board, desired);
            shifted = (await applyMoves(board, screens, moves, undefined, movedIds)).length;
            extrasChanged = true;
        }
    }
    if (!groups.length) {
        if (holder && !holder.children.length) holder.remove();
        for (const id of movedIds) dirty?.screens.add(id);
        return { ...INACTIVE, extrasChanged, shifted, moved: [...movedIds], snapped };
    }

    const layer = ensureHolder(board);
    if (!board.node.locked) board.node.locked = true;
    unlockLayers([layer]);
    setPluginDataIfChanged(layer, BOARD_BACKUP_KEY, JSON.stringify({ meta: board.meta, name: board.node.name, rect: rectOf(board.node) }));
    for (const id of movedIds) dirty?.screens.add(id);
    await snapBadges(screens, dirty ? dirty.screens : null);
    const { prints, fitted } = await measureBoxes(board, groups, screens, opts.staleArrowsOf);
    const parentsFirst = orderParentsFirst(groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), g }))).map((x) => x.g);

    const emptyGroups: string[] = [];
    const boxes: RefitResult['boxes'] = [];
    const scopeById = new Map(groups.map((g) => [g.id, g.meta]));
    const painted: string[] = [];
    for (const g of parentsFirst) {
        const fit = fitted.get(g.id);
        if (!fit) {
            if (g.rect.visible) g.rect.visible = false;
            if (g.title && g.title.visible) g.title.visible = false;
            emptyGroups.push(g.id);
            continue;
        }
        unlockLayers([g.rect, g.title]);
        let title = fit.title;
        if (!dirty || dirty.groups.has(g.id) || !drawnAt(g, fit)) {
            title = await paintGroup(layer, g, fit, scopeLook(effectiveScope(g.meta, scopeById), g.meta.style));
            unlockLayers([g.rect, g.title]);
            painted.push(g.id);
        }
        boxes.push({ id: g.id, name: g.meta.name, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), box: fit.box, title, strokeWeight: g.meta.style.strokeWeight });
    }
    const wrapped = groups.filter((g) => fitted.has(g.id));
    wrapGroups(layer, wrapped);
    if (!wrappersIntact(layer, wrapped)) {
        for (const g of parentsFirst) {
            if (!fitted.has(g.id)) continue;
            layer.appendChild(g.rect);
            if (g.title) layer.appendChild(g.title);
        }
        wrapGroups(layer, wrapped, true);
    }
    for (const id of painted) dirty?.groups.add(id);

    const contents: ConflictContent[] = [];
    for (const s of screens) {
        const p = prints.get(s.node.id) as Footprint;
        contents.push({ kind: 'screen', id: s.node.id, rect: p.frame, ...(s.meta.flowGroupId ? { ownerGroupId: s.meta.flowGroupId } : {}) });
        if (p.route && s.meta.routeId) contents.push({ kind: 'route', id: s.meta.routeId, rect: p.route });
        if (p.badge && s.meta.badgeId) contents.push({ kind: 'badge', id: s.meta.badgeId, rect: p.badge });
    }
    for (const a of listArrows(board)) {
        const label = await sceneById(a.meta.labelId);
        if (label) contents.push({ kind: 'label', id: a.meta.labelId, rect: rectOf(label) });
    }
    const conflictGroups: ConflictGroup[] = boxes.map((b) => ({ id: b.id, ...(b.parentId ? { parentId: b.parentId } : {}), box: b.box, title: b.title, strokeWeight: b.strokeWeight }));
    const issues = groupConflicts(conflictGroups, contents);
    const nesting = validateNesting(conflictGroups);
    const extent = unionRect(boxes.flatMap((b) => [b.box, b.title]));

    const recs = groups.map(recOf);
    const familyOf = (id: string): string[] => {
        const kin = new Set(descendantsOf(recs, id));
        return [...(groups.find((g) => g.id === id)?.meta.screenIds ?? []), ...groups.filter((k) => kin.has(k.id)).flatMap((k) => k.meta.screenIds)];
    };
    const cellOfId = new Map(cells.map((c) => [c.id, { col: c.col, row: c.row }]));
    const blocks: Block[] = [
        ...boxes.map((b) => ({
            id: b.id,
            rect: unionRect([b.box, b.title]) as Rect,
            cells: familyOf(b.id).flatMap((id) => (cellOfId.has(id) ? [cellOfId.get(id) as { col: number; row: number }] : [])),
            grouped: true,
            ...(b.parentId ? { parentId: b.parentId } : {}),
        })),
        ...screens
            .filter((s) => !groups.some((g) => g.meta.screenIds.includes(s.node.id)))
            .map((s) => ({ id: s.node.id, rect: (prints.get(s.node.id) as Footprint).content, cells: [{ col: s.meta.col, row: s.meta.row }], grouped: false })),
    ];
    const deficits = gapDeficits(blocks);

    const summary: JsonObject = {
        count: groups.length,
        extrasChanged,
        shifted,
        ...(snapped.length ? { snapped: json(snapped) } : {}),
        ...(issues.length ? { issues: json(issues) } : {}),
        ...(nesting.length ? { nesting: json(nesting) } : {}),
        ...(emptyGroups.length ? { emptyGroups } : {}),
    };
    const pushedIds = [...pushed];
    if (pushedIds.length) summary.pushed = pushedIds;
    return { active: true, extent, extrasChanged, shifted, moved: [...movedIds], painted, pushed: pushedIds, snapped, issues, nesting, emptyGroups, deficits, boxes, summary: hasDeficits(deficits) ? { ...summary, gapDeficits: json(deficits) } : summary };
}


type Measured = { prints: Map<string, Footprint>; fitted: Map<string, FittedBox> };

/** Every screen's footprint, and every group's box fitted around its members, its internal arrows and its children. */
async function measureBoxes(board: Board, groups: LoadedGroup[], screens: Screen[], staleArrowsOf: ReadonlySet<string> = new Set()): Promise<Measured> {
    const prints = new Map<string, Footprint>();
    const breathe = yielder(40);
    for (const s of screens) {
        prints.set(s.node.id, await footprintOf(s));
        await breathe();
    }
    const arrowRects = await internalArrowsOf(board, staleArrowsOf);
    const inside = internalArrowRects(groups.map(recOf), arrowRects);
    const membersOf = (g: LoadedGroup): Rect[] => [
        ...g.meta.screenIds.flatMap((id) => {
            const p = prints.get(id);
            return p ? [p.content] : [];
        }),
        ...(inside.get(g.id) ?? []),
    ];
    const fitted = fitTree(
        groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), metrics: metricsOf(g.meta.style) })),
        (id) => membersOf(groups.find((g) => g.id === id) as LoadedGroup),
    );
    return { prints, fitted };
}

/** The grid lookup for a loaded set of groups. */
export const groupGrids = (board: Board, groups: readonly LoadedGroup[]): GridLookup => gridLookup(board, groups.map((g) => ({ id: g.id, ...(g.meta.layout ? { layout: g.meta.layout } : {}) })));

/**
 * Grouped boards: brings layout ids and cells in line with membership (`planRegrid`). New group grids start at their
 * members' top-left; screens that joined a grid take the nearest cell, and a joiner off the pitch is moved onto it. Returns the
 * screens that had to move.
 */
async function regridBoard(board: Board, groups: LoadedGroup[], screens: Screen[]): Promise<RefitResult['snapped']> {
    const plan = planRegrid(
        board.meta,
        screens.map((s) => {
            const r = rectOf(s.node);
            return { id: s.node.id, flowGroupId: s.meta.flowGroupId ?? null, ...(s.meta.layoutId ? { layoutId: s.meta.layoutId } : {}), col: s.meta.col, row: s.meta.row, x: r.x, y: r.y };
        }),
        groups.map((g) => ({ id: g.id, ...(g.meta.layout ? { layout: g.meta.layout } : {}) })),
    );
    for (const [id, layout] of plan.layouts) {
        const g = groups.find((x) => x.id === id);
        if (!g) continue;
        g.meta = { ...g.meta, layout };
        writeGroup(g);
    }
    const grids = groupGrids(board, groups);
    const out: RefitResult['snapped'] = [];
    for (const [id, cell] of plan.cells) {
        const s = screens.find((x) => x.node.id === id);
        if (!s) continue;
        if (plan.snapped.includes(id)) {
            const want = cellRectIn(grids(cell.layoutId), cell.col, cell.row, { width: board.meta.screenW, height: board.meta.screenH });
            const have = rectOf(s.node);
            await shiftScreen(s, want.x - have.x, want.y - have.y);
            out.push({ id, name: s.node.name, to: { ...cell } });
        }
        s.meta = { ...s.meta, ...cell };
        writeScreen(s.node, s.meta);
    }
    return out;
}

/** `a` less what a baseline already moved by; null when nothing is left. */
function minus(a: { dx: number; dy: number }, base: { dx: number; dy: number } | undefined): { dx: number; dy: number } | null {
    const d = { dx: a.dx - (base?.dx ?? 0), dy: a.dy - (base?.dy ?? 0) };
    return d.dx === 0 && d.dy === 0 ? null : d;
}

/**
 * Grouped boards: groups stay where they are, and a box that has grown into a sibling pushes it right or down by the least
 * amount that restores `GROUP_CLEAR`, cascading (`planGroupPush`, pure). A push moves the group's own screens and its grid
 * origin; a child group goes with its parent. With a `baseline` (the push the board needed before the change) only the part
 * beyond it is applied: an overlap that was already there is reported, not repaired. Returns the screens and groups that moved.
 */
async function placeGroups(board: Board, groups: LoadedGroup[], screens: Screen[], baseline?: GroupPushPlan | null, cap?: PushCap, staleArrowsOf: ReadonlySet<string> = new Set()): Promise<{ screenIds: Set<string>; groupIds: Set<string>; refused: PushedGroup[] }> {
    const screenIds = new Set<string>();
    const groupIds = new Set<string>();
    const refused = new Map<string, PushedGroup>();
    const groupOf = (screenId: string): LoadedGroup | undefined => groups.find((g) => g.meta.screenIds.includes(screenId));
    const frozen = new Set((baseline?.overlaps ?? []).flat());
    const tooFar = (g: LoadedGroup | undefined, d: { dx: number; dy: number }): boolean => {
        if (g && frozen.has(g.id)) return true;
        if (!cap || cap.allow || !g || !beyondCap(d, cap.limit)) return false;
        if (!refused.has(g.id)) refused.set(g.id, { id: g.id, name: g.meta.name, screens: g.meta.screenIds.length, dx: d.dx, dy: d.dy });
        return true;
    };
    const contents = new Map<string, Rect>();
    for (const s of screens) contents.set(s.node.id, (await footprintOf(s)).content);
    const arrows = await internalArrowsOf(board, staleArrowsOf);
    const plan = planGroupPush(
        groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), screenIds: g.meta.screenIds, ...(g.meta.layout ? { layout: g.meta.layout } : {}), metrics: metricsOf(g.meta.style) })),
        contents,
        arrows,
    );
    for (const [id, full] of plan.screens) {
        const s = screens.find((x) => x.node.id === id);
        const d = minus(full, baseline?.screens.get(id));
        if (!s || !d || tooFar(groupOf(id), d)) continue;
        await shiftScreen(s, d.dx, d.dy);
        screenIds.add(id);
    }
    for (const [id, full] of plan.layoutShifts) {
        const g = groups.find((x) => x.id === id);
        const d = minus(full, baseline?.layoutShifts.get(id));
        if (!g || !d || !g.meta.layout || tooFar(g, d)) continue;
        g.meta = { ...g.meta, layout: { originX: g.meta.layout.originX + d.dx, originY: g.meta.layout.originY + d.dy } };
        writeGroup(g);
        groupIds.add(id);
    }
    return { screenIds, groupIds, refused: [...refused.values()] };
}

/** The loaded groups as the pure planner's input. */
export const pushGroupsOf = (groups: readonly LoadedGroup[]): PushGroup[] =>
    groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}), screenIds: g.meta.screenIds, ...(g.meta.layout ? { layout: g.meta.layout } : {}), metrics: metricsOf(g.meta.style) }));

/** A group that a simulated push moves, and how far. */
export type PushedGroup = { id: string; name: string; screens: number; dx: number; dy: number };

/** A limit on how far a refit may push a group beyond its baseline. Pushes over `limit` are skipped and listed in `refused` unless `allow`. */
export type PushCap = { limit: number; allow: boolean; refused: Map<string, PushedGroup> };

/** What a settle pass needs to leave existing overlaps alone: the push the board needed as drawn, and the cap on new pushes. */
export type PushGuard = { baseline?: GroupPushPlan | null; cap?: PushCap };

/** What a grouped board's refit and push would do, simulated in memory (no writes). */
export type PushPreview = {
    plan: GroupPushPlan;
    /** Screens the push shifts (not the ones the change itself moves). */
    shifted: string[];
    /** Every group the push moves, with its distance. */
    moving: PushedGroup[];
    /** Groups whose fitted box or title differs from what is drawn, so the refit repaints them. */
    repainted: string[];
    /** Whether the board background would grow to hold the screens and boxes. */
    boardResized: boolean;
    /** The push the board needs as it stands, before the change. `plan`, `shifted`, `moving` and `delta` count only what the change adds to it. */
    baseline: GroupPushPlan;
    /** Screens the change makes the push move, with the distance beyond the baseline. */
    delta: Map<string, { dx: number; dy: number }>;
    /** Overlaps the board already had, which the change neither causes nor repairs. */
    preexisting: Preexisting[];
};

/** A layout problem the board already had. Only `group-overlaps-group` is detected by the push planner. */
export type Preexisting = { kind: 'group-overlaps-group'; ids: string[] };

/**
 * Simulates the refit and push of a grouped board with `planGroupPush` and writes nothing. `frames` are the new frames of screens
 * the change moves (their footprint follows), `groups` replaces the stored membership (a create, update or screen move), and
 * `extra` adds content that does not exist yet (a duplicate). Arrows with an end on a moved screen are not measured: they are redrawn
 * by the real call, and their old rects would only stretch a box over lines that moved.
 */
export async function previewPush(board: Board, screens: readonly Screen[], groups: readonly LoadedGroup[], change: { frames?: ReadonlyMap<string, Rect>; groups?: readonly PushGroup[]; extra?: ReadonlyMap<string, Rect> } = {}): Promise<PushPreview> {
    const contents = new Map<string, Rect>(change.extra ?? []);
    const asIs = new Map<string, Rect>();
    const frames = new Map<string, Rect>();
    for (const s of screens) {
        const print = await footprintOf(s);
        const to = change.frames?.get(s.node.id);
        const [dx, dy] = to ? [to.x - print.frame.x, to.y - print.frame.y] : [0, 0];
        contents.set(s.node.id, { ...print.content, x: print.content.x + dx, y: print.content.y + dy });
        asIs.set(s.node.id, print.content);
        frames.set(s.node.id, to ? { ...to } : print.frame);
    }
    const drawn = await internalArrowsOf(board);
    const arrows: PushArrow[] = drawn.map((a) => (change.frames?.has(a.from) || change.frames?.has(a.to) ? { ...a, rects: [] } : a));
    const defs = change.groups ?? pushGroupsOf(groups);
    const plan = planGroupPush(defs, contents, arrows);
    const baseDefs = pushGroupsOf(groups);
    const baseline = planGroupPush(baseDefs, asIs, drawn);
    const shiftOfGroup = (p: GroupPushPlan, g: PushGroup): { dx: number; dy: number } | null => {
        for (const id of g.screenIds) {
            const d = p.screens.get(id);
            if (d) return d;
        }
        return p.layoutShifts.get(g.id) ?? null;
    };
    const baseShift = new Map(baseDefs.flatMap((g) => {
        const d = shiftOfGroup(baseline, g);
        return d ? [[g.id, d] as const] : [];
    }));
    const moving: PushedGroup[] = defs.flatMap((g) => {
        const d = shiftOfGroup(plan, g);
        const left = d ? { dx: d.dx - (baseShift.get(g.id)?.dx ?? 0), dy: d.dy - (baseShift.get(g.id)?.dy ?? 0) } : null;
        return left && (left.dx !== 0 || left.dy !== 0) ? [{ id: g.id, name: groups.find((x) => x.id === g.id)?.meta.name ?? g.id, screens: g.screenIds.length, dx: left.dx, dy: left.dy }] : [];
    });
    const delta = new Map<string, { dx: number; dy: number }>();
    for (const [id, d] of plan.screens) {
        const b = baseline.screens.get(id);
        const left = { dx: d.dx - (b?.dx ?? 0), dy: d.dy - (b?.dy ?? 0) };
        if (left.dx !== 0 || left.dy !== 0) delta.set(id, left);
    }
    const differs = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 || Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5;
    const repainted = [...plan.boxes].flatMap(([id, fit]) => {
        const g = groups.find((x) => x.id === id);
        const was = baseline.boxes.get(id);
        const onlyBaseline = !!was && baseShift.has(id) && !differs(was.box, fit.box) && !differs(was.title, fit.title);
        return !g || !g.title || (!onlyBaseline && (differs(rectOf(g.rect), fit.box) || differs(rectOf(g.title), fit.title))) ? [id] : [];
    });
    for (const [id, d] of delta) {
        const f = frames.get(id);
        if (f) frames.set(id, { ...f, x: f.x + d.dx, y: f.y + d.dy });
    }
    const frame = rectOf(board.node);
    const need = boundsOfRects(board.meta, [...frames.values()]);
    const extent = unionRect([...plan.boxes.values()].flatMap((b) => [b.box, b.title]));
    const grown = growBounds(frame, extent ? [extent] : [], board.meta.margin);
    const boardResized = need.x + need.width - frame.x > frame.width + 0.5 || need.y + need.height - frame.y > frame.height + 0.5 || differs(grown, frame);
    const preexisting: Preexisting[] = baseline.overlaps.map(([a, b]) => ({ kind: 'group-overlaps-group', ids: [a, b] }));
    return { plan, shifted: [...delta.keys()].sort(), moving, repainted, boardResized, baseline, delta, preexisting };
}

/**
 * The groups a simulated push moves that the change did not mean to touch: not holding a target screen, not one of `own`, and not
 * an ancestor or descendant of either. Growing the target's own group and its parent is fine, pushing siblings is not.
 */
export function strayPushes(preview: PushPreview, groups: readonly LoadedGroup[], targets: ReadonlySet<string>, own: readonly string[] = []): PushedGroup[] {
    const mine = new Set(own);
    for (const g of groups) if (g.meta.screenIds.some((id) => targets.has(id))) mine.add(g.id);
    const recs = groups.map(recOf);
    for (const id of [...mine]) {
        for (const up of ancestorsOf(recs, id)) mine.add(up);
        for (const down of descendantsOf(recs, id)) mine.add(down);
    }
    return preview.moving.filter((m) => !mine.has(m.id));
}

/** The error a refused push reports: which groups would move, how far, and the two ways out. */
export function pushRefusal(tool: string, stray: readonly PushedGroup[]): string {
    const list = stray.map((g) => `"${g.name}" (${g.id}, ${g.screens} screen${g.screens === 1 ? '' : 's'}, ${g.dx} px right, ${g.dy} px down)`).join('; ');
    return `${tool} would push ${stray.length} other group${stray.length === 1 ? '' : 's'}: ${list}. Nothing was changed. Pass allowPush: true to allow it (only with the user's OK), or choose a different cell.`;
}

/** Dry-run touched for a grouped board: the preview's pushed groups, shifted screens and repainted boxes added to what the change itself touches. */
export function addPreviewTo(dirty: Dirty, preview: PushPreview, seedGroups: ReadonlySet<string>, groups: readonly LoadedGroup[]): string[] {
    const pushed = strayPushes(preview, groups, dirty.screens, [...seedGroups]).map((m) => m.id);
    for (const id of preview.shifted) dirty.screens.add(id);
    for (const m of preview.moving) dirty.groups.add(m.id);
    for (const id of preview.repainted) {
        dirty.groups.add(id);
        for (let up = groups.find((g) => g.id === id)?.meta.parentId; up; up = groups.find((g) => g.id === up)?.meta.parentId) dirty.groups.add(up);
    }
    return pushed.sort();
}

/** Each arrow's ends and the rects of its label and line, for boxes that must wrap arrows running inside them. */
export async function internalArrowsOf(board: Board, staleFor: ReadonlySet<string> = new Set()): Promise<{ from: string; to: string; rects: Rect[] }[]> {
    const out: { from: string; to: string; rects: Rect[] }[] = [];
    for (const a of listArrows(board)) {
        if (staleFor.has(a.meta.from) || staleFor.has(a.meta.to)) continue;
        const nodes = await Promise.all([sceneById(a.meta.labelId), sceneById(a.meta.vectorId)]);
        out.push({ from: a.meta.from, to: a.meta.to, rects: nodes.flatMap((n) => (n ? [rectOf(n)] : [])) });
    }
    return out;
}

/**
 * After arrows were rerouted, refit again: boxes now wrap the labels that landed inside them, and the conflict check sees the
 * final label positions. Repeats (redraw, refit) until the boxes stop changing, at most 6 times (`runSettle`). It also grows
 * the board by whatever the drawn boxes still lack (gap-fix.ts); the growth is recomputed from the base on every call, so
 * the pitch neither ratchets up across calls nor stays grown once the need is gone. Returns the last fit.
 */
async function settleBoard(board: Board, screens: Screen[], first: RefitResult, reroute: JsonObject, dirty: Dirty | null, tally?: Tally, guard: PushGuard = {}): Promise<{ fit: RefitResult; reroute: JsonObject; passes: number }> {
    if (isGrouped(board)) return settleGrouped(board, screens, first, reroute, dirty, tally, guard);
    const scoped = dirty ? { dirty } : {};
    const uniform = spacingOf(board.meta) === 'uniform';
    const out = await runSettle<RefitResult, JsonObject>(
        {
            uniform,
            base: basePitchOf(board.meta),
            bonus: board.meta.gapExtra ?? { colExtra: [], rowExtra: [] },
            setBonus: (b) => setGapExtra(board, b),
            refit: (g) => refitGroups(board, screens, { ...(uniform ? { pitchExtra: g.more } : { bonus: g.bonus }), ...scoped }),
            redraw: async (f) => {
                await resizeBoard(board, screens, false, f.extent);
                return tallyReroute(tally, await rerouteBoards([board]));
            },
            sameBoxes: (a, b) => sameBoxes(a.boxes, b.boxes),
        },
        first,
        reroute,
    );
    if (out.fit.active) await resizeBoard(board, screens, false, out.fit.extent);
    return out;
}

const MAX_GROUPED_PASSES = 3;

/**
 * Grouped boards have no pitch or extras to converge: after the arrows are drawn, refit once more so boxes wrap the labels
 * that landed inside them (and a box that grew pushes its neighbours), and redraw only when a box changed.
 */
export async function settleGrouped(board: Board, screens: Screen[], first: RefitResult, reroute: JsonObject, dirty: Dirty | null, tally?: Tally, guard: PushGuard = {}): Promise<{ fit: RefitResult; reroute: JsonObject; passes: number }> {
    let fit = first;
    let drawn = reroute;
    let passes = 0;
    while (passes < MAX_GROUPED_PASSES) {
        const next = await refitGroups(board, screens, { ...(dirty ? { dirty } : {}), ...(guard.baseline ? { baseline: guard.baseline } : {}), ...(guard.cap ? { pushCap: guard.cap } : {}) });
        passes++;
        const same = sameBoxes(fit.boxes, next.boxes);
        fit = next;
        if (same && next.shifted === 0) break;
        await resizeBoard(board, screens, false, next.extent);
        drawn = tallyReroute(tally, await rerouteBoards([board]));
    }
    if (fit.active) await resizeBoard(board, screens, false, fit.extent);
    return { fit, reroute: drawn, passes };
}

/**
 * Refit, grow the background (never shrink it), then plan every arrow around the new boxes and write only the ones whose route
 * changed. It plans all of them, not just the arrows `dirty` reaches, so a grown box cannot end up across an arrow nobody asked
 * about: `rerouteBoards` keeps every drawn route that is still valid and skips its write. Then settle. The tail of every group
 * tool. Returns what it wrote as `touched`.
 */
async function syncBoard(board: Board, screens: Screen[], dirty: Dirty, opts: { releaseExtras?: boolean } = {}): Promise<{ fit: RefitResult; size: { width: number; height: number }; reroute: JsonObject; touched: Touched }> {
    const before = boardFrameOf(board);
    const tally = newTally();
    const first = await refitGroups(board, screens, { ...opts, dirty });
    await resizeBoard(board, screens, false, first.extent);
    const rerouted = tallyReroute(tally, await rerouteBoards([board]));
    const { fit, reroute } = await settleBoard(board, screens, first, rerouted, dirty, tally);
    const size = await resizeBoard(board, screens, false, fit.extent);
    return { fit, size, reroute, touched: buildTouched({ board, before, dirty, fit: { painted: [...first.painted, ...fit.painted], pushed: [...first.pushed, ...fit.pushed] }, tally }) };
}

const rerouteBrief = (r: JsonObject): JsonObject => ({ rerouted: r.rerouted ?? 0, errors: r.errors ?? [], warnings: r.warnings ?? [] });

const strList = (args: JsonObject, key: string): string[] | undefined => {
    const v = args[key];
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '').map(norm) : undefined;
};

type Target = { board: Board; screens: Screen[]; picked: string[] };

/** The board and the screens a create_flow_group call means: screenIds, else cells, else the selection. */
async function resolveTarget(args: JsonObject): Promise<Target | { error: string }> {
    const ids = strList(args, 'screenIds');
    const cells = Array.isArray(args.cells) ? args.cells : undefined;
    let boardId = str(args, 'boardId');
    const selected = figma.currentPage.selection.filter((n): n is FrameNode => n.type === 'FRAME');
    if (!boardId) {
        const hint = ids?.[0] ?? (cells ? undefined : selected[0]?.id);
        const node = hint ? await sceneById(hint) : null;
        boardId = node ? (readMeta(node, SCREEN_KEY, parseScreenMeta)?.boardId ?? undefined) : undefined;
    }
    if (!boardId) {
        const boards = await boardsFor({});
        if (boards.length === 1) boardId = (boards[0] as Board).node.id;
    }
    if (!boardId) return { error: 'Could not tell which board. Pass boardId, or select screens on an adopted board.' };
    const board = await loadBoard(boardId);
    const { screens } = await loadScreens(board);
    let picked: string[];
    if (ids) picked = ids;
    else if (cells) {
        picked = [];
        for (const c of cells) {
            const col = typeof c === 'object' && c !== null && !Array.isArray(c) ? c.col : undefined;
            const row = typeof c === 'object' && c !== null && !Array.isArray(c) ? c.row : undefined;
            const hit = screens.find((s) => s.meta.col === col && s.meta.row === row);
            if (!hit) return { error: `No screen at cell (${String(col)}, ${String(row)}).` };
            picked.push(hit.node.id);
        }
    } else {
        picked = selected.map((n) => n.id).filter((id) => screens.some((s) => s.node.id === id));
        if (!picked.length) return { error: 'Pass screenIds or cells, or select screens of the board.' };
    }
    return { board, screens, picked };
}

const describeScreens = (screens: Screen[], ids: readonly string[]): JsonObject[] =>
    ids.flatMap((id) => {
        const s = screens.find((x) => x.node.id === id);
        return s ? [{ id, name: s.node.name, col: s.meta.col, row: s.meta.row }] : [];
    });

const boxOf = (fit: RefitResult, id: string): JsonObject => {
    const b = fit.boxes.find((x) => x.id === id);
    return b ? { box: { ...b.box }, title: { ...b.title } } : {};
};

/** Removes screens a nested group took from whichever of its ancestors (`lineage`: the parent and above) held them. */
function takeFromParent(groups: LoadedGroup[], lineage: readonly string[], taken: readonly string[]): void {
    if (!taken.length) return;
    for (const id of lineage) {
        const holder = groups.find((g) => g.id === id);
        if (!holder || !holder.meta.screenIds.some((s) => taken.includes(s))) continue;
        holder.meta = { ...holder.meta, screenIds: holder.meta.screenIds.filter((s) => !taken.includes(s)) };
        writeGroup(holder);
    }
}

export const createFlowGroup: Handler = async (args) => {
    const name = str(args, 'name');
    if (!name) return fail('create_flow_group needs name.');
    const dryRun = bool(args, 'dryRun', false);
    const parentId = str(args, 'parentId')?.replace('-', ':');
    const target = await resolveTarget(args);
    if ('error' in target) return fail(target.error);
    const { board, screens, picked } = target;
    const groups = await loadGroups(board);
    reconcile(groups, screens, !dryRun);

    const plan = planCreateGroup(groups.map(recOf), { name, screenIds: picked, parentId }, new Set(screens.map((s) => s.node.id)));
    if (!plan.ok) return fail(plan.error);
    const lineage = lineageOf(groups.map(recOf), plan.parentId);
    const base = defaultStyle(depthUnder(groups.map(recOf), plan.parentId));
    const styled = mergeStyle(base, args.style);
    if (!styled.ok) return fail(styled.error);
    const scoped = scopeFromInput(args.scope);
    if (!scoped.ok) return fail(scoped.error);

    const allowPush = bool(args, 'allowPush', false);
    const newDefs: PushGroup[] = [
        ...pushGroupsOf(groups).map((g) => (lineage.includes(g.id) ? { ...g, screenIds: g.screenIds.filter((id) => !plan.takeFromParent.includes(id)) } : g)),
        { id: 'new', ...(plan.parentId ? { parentId: plan.parentId } : {}), screenIds: plan.screenIds, metrics: metricsOf(styled.style) },
    ];
    const preview = isGrouped(board) && groups.length ? await previewPush(board, screens, groups, { groups: newDefs }) : null;
    if (!dryRun && preview && !allowPush) {
        const stray = strayPushes(preview, groups, new Set(plan.screenIds), ['new', ...lineage]);
        if (stray.length) return fail(pushRefusal('create_flow_group', stray));
    }

    if (dryRun) {
        const planned = (shifted: readonly string[], resized: boolean): JsonObject => {
            const dirty = newDirty({ screens: [...plan.screenIds, ...shifted], groups: ['new', ...lineage] });
            return touchedJson({ screens: [...dirty.screens].sort(), arrows: [...(arrowScope(board, dirty) ?? [])].sort(), groups: [...dirty.groups].sort(), pushed: [], boardResized: resized, rippled: [] });
        };
        const next: GroupRec[] = [
            ...groups.map(recOf).map((g) => (lineage.includes(g.id) ? { ...g, screenIds: g.screenIds.filter((id) => !plan.takeFromParent.includes(id)) } : g)),
            { id: 'new', name: plan.name, ...(plan.parentId ? { parentId: plan.parentId } : {}), screenIds: plan.screenIds, style: styled.style },
        ];
        if (isGrouped(board)) {
            const dirty = newDirty({ screens: plan.screenIds, groups: ['new', ...lineage] });
            const stray = preview ? strayPushes(preview, groups, new Set(plan.screenIds), ['new', ...lineage]) : [];
            const pushed = preview ? addPreviewTo(dirty, preview, new Set(['new', ...lineage]), groups) : [];
            const touched: Touched = { screens: [...dirty.screens].sort(), arrows: [...(arrowScope(board, dirty) ?? [])].sort(), groups: [...dirty.groups].sort(), pushed, boardResized: preview?.boardResized ?? false, rippled: [] };
            return ok({
                dryRun: true,
                boardId: board.node.id,
                name: plan.name,
                ...(plan.parentId ? { parentId: plan.parentId } : {}),
                screens: describeScreens(screens, plan.screenIds),
                movedFromParent: plan.takeFromParent,
                spacing: 'grouped',
                screensShifted: preview?.shifted.length ?? 0,
                ...(stray.length && !allowPush ? { needsAllowPush: true, pushes: stray.map((g) => ({ id: g.id, name: g.name, screens: g.screens, dx: g.dx, dy: g.dy })) } : {}),
                ...(preview?.preexisting.length ? { preexisting: preview.preexisting.map((p) => ({ kind: p.kind, ids: [...p.ids] })) } : {}),
                touched: touchedJson(touched),
            });
        }
        const base = { ...basePitchOf(board.meta), screenW: board.meta.screenW, screenH: board.meta.screenH };
        if (spacingOf(board.meta) === 'uniform') {
            const pitch = pitchFromNeeds(base, groupBoundaryNeeds(next, cellsOf(screens), base));
            return ok({
                dryRun: true,
                boardId: board.node.id,
                name: plan.name,
                ...(plan.parentId ? { parentId: plan.parentId } : {}),
                screens: describeScreens(screens, plan.screenIds),
                movedFromParent: plan.takeFromParent,
                spacing: 'uniform',
                pitch: { colWidth: pitch.colWidth, rowHeight: pitch.rowHeight },
                screensShifted: samePitch(pitch, { colWidth: board.meta.colWidth, rowHeight: board.meta.rowHeight }) ? 0 : screens.length,
                touched: planned(samePitch(pitch, { colWidth: board.meta.colWidth, rowHeight: board.meta.rowHeight }) ? [] : screens.map((s) => s.node.id), !samePitch(pitch, { colWidth: board.meta.colWidth, rowHeight: board.meta.rowHeight })),
            });
        }
        const extras = groupBoundaryExtras(next, cellsOf(screens), board.meta);
        return ok({
            dryRun: true,
            boardId: board.node.id,
            name: plan.name,
            ...(plan.parentId ? { parentId: plan.parentId } : {}),
            screens: describeScreens(screens, plan.screenIds),
            movedFromParent: plan.takeFromParent,
            extras: { colExtra: bandsJson(extras.colExtra), rowExtra: bandsJson(extras.rowExtra) },
            screensShifted: extrasMoves(cellsOf(screens), board.meta, extras).length,
            touched: planned(extrasMoves(cellsOf(screens), board.meta, extras).map((m) => m.id), extrasMoves(cellsOf(screens), board.meta, extras).length > 0),
        });
    }

    const layer = ensureHolder(board);
    const rect = figma.createRectangle();
    layer.appendChild(rect);
    const title = figma.createFrame();
    layer.appendChild(title);
    const meta: GroupMeta = {
        boardId: board.node.id,
        name: plan.name,
        screenIds: plan.screenIds,
        rectId: rect.id,
        titleId: title.id,
        ...(plan.parentId ? { parentId: plan.parentId } : {}),
        ...(scoped.value ? { scope: scoped.value } : {}),
        style: styled.style,
    };
    const created: LoadedGroup = { id: rect.id, rect, title, meta };
    writeGroup(created);
    takeFromParent(groups, lineage, plan.takeFromParent);
    for (const id of plan.screenIds) {
        const s = screens.find((x) => x.node.id === id);
        if (s) setFlowGroup(s, rect.id);
    }

    const seedDirty = newDirty({ screens: plan.screenIds, groups: [rect.id, ...lineage] });
    seedDirty.baseline = preview?.baseline ?? null;
    const { fit, size, reroute, touched } = await syncBoard(board, screens, seedDirty);
    return ok({
        groupId: rect.id,
        titleId: title.id,
        boardId: board.node.id,
        name: plan.name,
        ...(plan.parentId ? { parentId: plan.parentId } : {}),
        ...(scoped.value ? { scope: scoped.value } : {}),
        screens: describeScreens(screens, plan.screenIds),
        ...boxOf(fit, rect.id),
        extras: { colExtra: bandsJson(board.meta.colExtra), rowExtra: bandsJson(board.meta.rowExtra) },
        screensShifted: fit.shifted,
        ...(fit.snapped.length ? { snapped: json(fit.snapped) } : {}),
        board: size,
        issues: json(fit.issues),
        nesting: json(fit.nesting),
        reroute: rerouteBrief(reroute),
        touched: touchedJson(touched),
    });
};

/** The board, screens and groups around one group. `write: false` (dry runs) reconciles stored membership in memory only. */
export async function groupContext(groupId: string, write = true): Promise<{ board: Board; screens: Screen[]; groups: LoadedGroup[]; group: LoadedGroup } | { error: string }> {
    const node = await sceneById(groupId);
    const meta = node ? readMeta(node, GROUP_KEY, parseGroupMeta) : null;
    if (!node || !meta) return { error: `${groupId} is not a flow group. Use the groupId from create_flow_group or describe_board.` };
    const board = await loadBoard(meta.boardId);
    const { screens } = await loadScreens(board);
    const groups = await loadGroups(board);
    reconcile(groups, screens, write);
    const group = groups.find((g) => g.id === node.id);
    return group ? { board, screens, groups, group } : { error: `${groupId} is not in the flow groups of its board.` };
}

export const updateFlowGroup: Handler = async (args) => {
    const groupId = str(args, 'groupId');
    if (!groupId) return fail('update_flow_group needs groupId.');
    const ctx = await groupContext(groupId);
    if ('error' in ctx) return fail(ctx.error);
    const { board, screens, groups, group } = ctx;
    const parentArg = args.parentId;
    if (parentArg !== undefined && parentArg !== null && typeof parentArg !== 'string') return fail('parentId must be a group id or null.');

    const plan = planUpdateGroup(
        groups.map(recOf),
        group.id,
        { name: str(args, 'name'), add: strList(args, 'add'), remove: strList(args, 'remove'), parentId: typeof parentArg === 'string' ? parentArg.replace('-', ':') : parentArg },
        new Set(screens.map((s) => s.node.id)),
    );
    if (!plan.ok) return fail(plan.error);
    const styled = mergeStyle(group.meta.style, args.style);
    if (!styled.ok) return fail(styled.error);
    const scoped = scopeFromInput(args.scope);
    if (!scoped.ok) return fail(scoped.error);

    const recs = groups.map(recOf);
    const lineage = lineageOf(recs, plan.parentId);
    const lineageBefore = lineageOf(recs, group.meta.parentId);
    const subtree = descendantsOf(recs, group.id);
    if (isGrouped(board) && !bool(args, 'allowPush', false)) {
        const defs: PushGroup[] = pushGroupsOf(groups).map((g) => {
            if (g.id === group.id) {
                const { parentId: _was, ...rest } = g;
                return { ...rest, screenIds: plan.screenIds, metrics: metricsOf(styled.style), ...(plan.parentId ? { parentId: plan.parentId } : {}) };
            }
            return lineage.includes(g.id) ? { ...g, screenIds: g.screenIds.filter((id) => !plan.takeFromParent.includes(id)) } : g;
        });
        const preview = await previewPush(board, screens, groups, { groups: defs });
        const own = [group.id, ...lineage, ...lineageBefore, ...subtree];
        const stray = strayPushes(preview, groups, new Set([...plan.removed, ...plan.screenIds]), own);
        if (stray.length) return fail(pushRefusal('update_flow_group', stray));
    }

    const before = group.meta.screenIds;
    const { parentId: _old, scope: oldScope, ...rest } = group.meta;
    const scope = scoped.value === undefined ? oldScope : (scoped.value ?? undefined);
    group.meta = { ...rest, name: plan.name, screenIds: plan.screenIds, ...(plan.parentId ? { parentId: plan.parentId } : {}), ...(scope ? { scope } : {}), style: styled.style };
    writeGroup(group);
    takeFromParent(groups, lineage, plan.takeFromParent);
    for (const id of plan.removed) {
        const s = screens.find((x) => x.node.id === id);
        if (s) setFlowGroup(s, null);
    }
    for (const id of plan.screenIds) {
        const s = screens.find((x) => x.node.id === id);
        if (s) setFlowGroup(s, group.id);
    }

    const changed = [...plan.removed, ...plan.screenIds.filter((id) => !before.includes(id))];
    const { fit, size, reroute, touched } = await syncBoard(board, screens, newDirty({ screens: changed, groups: [group.id, ...lineage, ...lineageBefore, ...subtree] }));
    return ok({
        groupId: group.id,
        boardId: board.node.id,
        name: plan.name,
        ...(plan.parentId ? { parentId: plan.parentId } : {}),
        ...(scope ? { scope } : {}),
        screens: describeScreens(screens, plan.screenIds),
        ...boxOf(fit, group.id),
        extras: { colExtra: bandsJson(board.meta.colExtra), rowExtra: bandsJson(board.meta.rowExtra) },
        screensShifted: fit.shifted,
        ...(fit.snapped.length ? { snapped: json(fit.snapped) } : {}),
        board: size,
        issues: json(fit.issues),
        nesting: json(fit.nesting),
        reroute: rerouteBrief(reroute),
        touched: touchedJson(touched),
    });
};

export const deleteFlowGroup: Handler = async (args) => {
    const groupId = str(args, 'groupId');
    if (!groupId) return fail('delete_flow_group needs groupId.');
    const ctx = await groupContext(groupId);
    if ('error' in ctx) return fail(ctx.error);
    const { board, screens, groups, group } = ctx;
    const plan = planDeleteGroup(groups.map(recOf), group.id);
    if (!plan.ok) return fail(plan.error);

    for (const id of plan.promote) {
        const kid = groups.find((g) => g.id === id);
        if (!kid) continue;
        const { parentId: _p, ...rest } = kid.meta;
        kid.meta = { ...rest, ...(plan.newParentId ? { parentId: plan.newParentId } : {}) };
        writeGroup(kid);
    }
    for (const id of plan.screenIds) {
        const s = screens.find((x) => x.node.id === id);
        if (s) setFlowGroup(s, null);
    }
    group.rect.remove();
    if (group.title) group.title.remove();

    const remaining = groups.length - 1;
    const { fit, size, reroute, touched } = await syncBoard(board, screens, newDirty({ screens: plan.screenIds, groups: [...plan.promote, ...(plan.newParentId ? [plan.newParentId, ...ancestorsOf(groups.map(recOf), plan.newParentId)] : []), ...plan.promote.flatMap((id) => descendantsOf(groups.map(recOf), id))] }), { releaseExtras: remaining === 0 });
    return ok({
        deleted: group.id,
        boardId: board.node.id,
        freedScreens: plan.screenIds,
        promoted: plan.promote,
        extras: { colExtra: bandsJson(board.meta.colExtra), rowExtra: bandsJson(board.meta.rowExtra) },
        screensShifted: fit.shifted,
        board: size,
        issues: json(fit.issues),
        reroute: rerouteBrief(reroute),
        touched: touchedJson(touched),
    });
};

/**
 * Validates the `group` argument of move_screen / duplicate_screen: a flow group id on the same board, or "none". Returns
 * the id to assign, null for none, or an error. Used before any node is touched.
 */
export async function checkGroupArg(boardId: string, raw: string): Promise<{ ok: true; groupId: string | null } | { ok: false; error: string }> {
    if (raw === 'none') return { ok: true, groupId: null };
    const board = await loadBoard(boardId);
    const id = raw.replace('-', ':');
    const groups = await loadGroups(board);
    if (!groups.some((g) => g.id === id)) return { ok: false, error: `${raw} is not a flow group on board ${boardId}.` };
    return { ok: true, groupId: id };
}

/** Moves one screen into a group (null = none) in storage, marking the screen and the groups that changed in `dirty`. The caller then refits (`finish`, or `joinAndRefit`). */
export async function setScreenGroup(board: Board, screens: Screen[], screenId: string, groupId: string | null, dirty?: Dirty): Promise<{ ok: true } | { ok: false; error: string }> {
    const groups = await loadGroups(board);
    reconcile(groups, screens, true);
    const plan = planAssign(groups.map(recOf), screenId, groupId);
    if (!plan.ok) return plan;
    for (const c of plan.changes) {
        const g = groups.find((x) => x.id === c.id);
        if (!g) continue;
        g.meta = { ...g.meta, screenIds: c.screenIds };
        writeGroup(g);
    }
    const s = screens.find((x) => x.node.id === screenId);
    if (s) setFlowGroup(s, groupId);
    if (dirty) {
        dirty.screens.add(screenId);
        for (const c of plan.changes) dirty.groups.add(c.id);
        if (groupId) dirty.groups.add(groupId);
    }
    return { ok: true };
}

/**
 * After duplicate_screen: files the copy in `groupId` (when given), then refits, grows the background and reroutes. Skips
 * everything on a board without groups, so such boards behave as before. Returns null when skipped.
 */
export async function joinAndRefit(boardId: string, screenId: string, groupId: string | null): Promise<{ summary: JsonObject; touched: Touched } | { error: string } | null> {
    const board = await loadBoard(boardId);
    if (!(await loadGroups(board)).length) return null;
    const { screens } = await loadScreens(board);
    if (groupId) {
        const r = await setScreenGroup(board, screens, screenId, groupId);
        if (!r.ok) return { error: r.error };
    }
    const { fit, size, reroute, touched } = await syncBoard(board, screens, newDirty({ screens: [screenId], groups: groupId ? [groupId] : [] }));
    return { summary: { ...fit.summary, board: size, reroute: rerouteBrief(reroute) }, touched };
}

/** reroute_flow: refits every grouped board first, so a hand-moved screen pulls its box along. */
/**
 * Converts a board from one shared grid to group-local grids (`migrateToGrouped`), snapping only members that sit off the pitch: each group's grid
 * starts at its members' top-left, every screen gets its local cell, and the shared extras, base pitch and bands go. A dry
 * run changes nothing and reports the planned `moves`. Members that banded extras left off their grid's pitch are snapped once to the
 * nearest free cell; the refit that follows pushes neighbouring groups if a box grew into them.
 */
async function convertToGrouped(board: Board, screens: Screen[], groups: LoadedGroup[], dryRun: boolean): Promise<JsonObject> {
    const plan = migrateToGrouped(
        board.meta,
        screens.map((s) => {
            const r = rectOf(s.node);
            return { id: s.node.id, flowGroupId: s.meta.flowGroupId ?? null, x: r.x, y: r.y };
        }),
        groups.map((g) => ({ id: g.id, ...(g.meta.parentId ? { parentId: g.meta.parentId } : {}) })),
    );
    const report: JsonObject = {
        boardId: board.node.id,
        dryRun,
        from: spacingOf(board.meta),
        grids: plan.grids.map((g) => ({ id: g.id, ...(g.id === BOARD_GRID ? {} : { name: groups.find((x) => x.id === g.id)?.meta.name ?? g.id }), originX: g.originX, originY: g.originY })),
        screensMoved: plan.moves.length,
        moves: plan.moves.map((m) => ({ id: m.id, name: screens.find((s) => s.node.id === m.id)?.node.name ?? m.id, from: { ...m.from }, to: { ...m.to }, cell: { layoutId: m.layoutId, col: m.col, row: m.row } })),
        offGrid: plan.offGrid.map((id) => ({ id, name: screens.find((s) => s.node.id === id)?.node.name ?? id })),
    };
    if (dryRun) return report;
    for (const g of plan.grids) {
        if (g.id === BOARD_GRID) continue;
        const group = groups.find((x) => x.id === g.id);
        if (!group) continue;
        group.meta = { ...group.meta, layout: { originX: g.originX, originY: g.originY } };
        writeGroup(group);
    }
    const loose = plan.grids.find((g) => g.id === BOARD_GRID);
    const { colExtra: _c, rowExtra: _r, gapExtra: _g, baseColWidth: _bc, baseRowHeight: _br, ...rest } = board.meta;
    board.meta = { ...rest, spacing: 'grouped', ...(loose ? { originX: loose.originX, originY: loose.originY } : {}) };
    writeBoardMeta(board);
    for (const s of screens) {
        const cell = plan.cells.get(s.node.id);
        if (!cell) continue;
        const move = plan.moves.find((m) => m.id === s.node.id);
        if (move) {
            const have = rectOf(s.node);
            await shiftScreen(s, move.to.x - have.x, move.to.y - have.y);
        }
        s.meta = { ...s.meta, ...cell };
        writeScreen(s.node, s.meta);
    }
    return report;
}

export const rerouteFlowWithGroups: Handler = async (args) => {
    const boards = await boardsFor(args);
    const mode = str(args, 'spacing');
    if (mode !== undefined && mode !== 'uniform' && mode !== 'banded' && mode !== 'grouped') return fail('spacing must be "uniform", "banded" or "grouped".');
    const dryRun = bool(args, 'dryRun', false);
    const conversions: JsonObject[] = [];
    if (mode === 'grouped') {
        for (const board of boards) {
            if (isGrouped(board)) continue;
            const groups = await loadGroups(board);
            if (!groups.length) return fail(`Board ${board.node.id} has no flow groups: spacing "grouped" lays each group out on its own grid. Create groups first.`);
            const { screens } = await loadScreens(board, { full: !dryRun });
            reconcile(groups, screens, !dryRun);
            conversions.push(await convertToGrouped(board, screens, groups, dryRun));
        }
        if (dryRun) return ok({ dryRun: true, conversions });
    } else if (mode) {
        if (boards.some((b) => isGrouped(b))) return fail('A grouped board cannot go back to uniform or banded spacing: its screens have group-local cells.');
        for (const board of boards) setSpacing(board, mode);
    }
    const full = args.full === true;
    const only = strList(args, 'arrowIds');
    const fits: JsonObject[] = [];
    const stale: JsonObject[] = [];
    const preexisting: JsonObject[] = [];
    const guards = new Map<string, PushGuard>();
    const first = new Map<string, { fit: RefitResult; dirty: Dirty; before: Rect; tally: Tally }>();
    for (const board of boards) {
        if (!(await loadGroups(board)).length) continue;
        const dirty = newDirty({ arrows: only ?? [] });
        const before = boardFrameOf(board);
        const loaded = await loadScreens(board, full ? { full: true } : { dirty });
        const preview = isGrouped(board) ? await previewPush(board, loaded.screens, await loadGroups(board)) : null;
        const guard: PushGuard = preview ? { baseline: preview.baseline, cap: { limit: PUSH_CAP, allow: bool(args, 'allowPush', false), refused: new Map() } } : {};
        if (preview?.preexisting.length) preexisting.push(...preview.preexisting.map((p) => ({ boardId: board.node.id, kind: p.kind, ids: [...p.ids] })));
        guards.set(board.node.id, guard);
        stale.push(...loaded.stale.filter((s) => !s.fixed).map((s) => ({ boardId: board.node.id, ...s, fixedTo: { ...s.fixedTo } })));
        const fit = await refitGroups(board, loaded.screens, { ...(full ? {} : { dirty }), ...(guard.baseline ? { baseline: guard.baseline } : {}), ...(guard.cap ? { pushCap: guard.cap } : {}) });
        await resizeBoard(board, loaded.screens, false, fit.extent);
        first.set(board.node.id, { fit, dirty, before, tally: newTally() });
    }
    const reply = await rerouteFlow(args);
    const touched: Touched[] = [];
    for (const board of boards) {
        const start = first.get(board.node.id);
        if (!start) continue;
        const { screens } = await loadScreens(board, full ? { full: true } : { dirty: start.dirty });
        const settled = await settleBoard(board, screens, start.fit, {}, full ? null : start.dirty, start.tally, guards.get(board.node.id));
        await resizeBoard(board, screens, false, settled.fit.extent);
        touched.push(buildTouched({ board, before: start.before, dirty: start.dirty, fit: settled.fit, tally: start.tally }));
        fits.push({ boardId: board.node.id, spacing: spacingOf(board.meta), pitch: { colWidth: board.meta.colWidth, rowHeight: board.meta.rowHeight }, settlePasses: settled.passes, ...settled.fit.summary });
    }
    if (!reply.ok || typeof reply.result !== 'object' || reply.result === null || Array.isArray(reply.result)) return reply;
    const base = reply.result;
    const own = typeof base.touched === 'object' && base.touched !== null && !Array.isArray(base.touched) ? (base.touched as JsonObject) : {};
    const ownIds = (k: string): string[] => (Array.isArray(own[k]) ? (own[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    const merged = mergeTouched({ screens: [], arrows: ownIds('arrows'), groups: [], pushed: [], boardResized: false, rippled: ownIds('rippled') }, ...touched);
    const refused = [...guards.values()].flatMap((g) => [...(g.cap?.refused.values() ?? [])]);
    const refusedJson: JsonObject = refused.length ? { pushRefused: refused.map((g) => ({ id: g.id, name: g.name, screens: g.screens, dx: g.dx, dy: g.dy })), pushRefusedNote: `These groups overlap another and were left where they are: moving them would push them more than ${PUSH_CAP} px. Move them by hand (move_group) or pass allowPush: true with the user's OK.` } : {};
    return ok({ ...base, ...(fits.length ? { groups: fits } : {}), ...(preexisting.length ? { preexisting } : {}), ...refusedJson, ...(conversions.length ? { conversions } : {}), ...(stale.length ? { stale } : {}), touched: touchedJson(merged) });
};

/** connect: after the arrow and its label exist, refit and report any box the label now crosses. */
export const connectWithGroups: Handler = async (args) => {
    const reply = await connect(args);
    if (!reply.ok || typeof reply.result !== 'object' || reply.result === null || Array.isArray(reply.result)) return reply;
    const fromId = str(args, 'from');
    const from = fromId ? await sceneById(fromId) : null;
    const boardId = str(args, 'boardId') ?? (from ? readMeta(from, SCREEN_KEY, parseScreenMeta)?.boardId : undefined);
    if (!boardId) return reply;
    const board = await loadBoard(boardId);
    if (!(await loadGroups(board)).length) return reply;
    const { screens } = await loadScreens(board);
    const arrowId = typeof reply.result.arrowGroupId === 'string' ? reply.result.arrowGroupId : null;
    const dirty = newDirty({ arrows: arrowId ? [arrowId] : [] });
    const before = boardFrameOf(board);
    const tally = newTally();
    let fit = await refitGroups(board, screens, { dirty });
    let reroute: JsonObject | null = null;
    if (fit.extrasChanged) {
        await resizeBoard(board, screens, false, fit.extent);
        reroute = tallyReroute(tally, await rerouteBoards([board]));
    }
    fit = (await settleBoard(board, screens, fit, {}, dirty, tally)).fit;
    const own = reply.result.touched;
    const connected = typeof own === 'object' && own !== null && !Array.isArray(own) ? (own as JsonObject) : {};
    const ids = (k: string): string[] => (Array.isArray(connected[k]) ? (connected[k] as unknown[]).filter((x): x is string => typeof x === 'string') : []);
    const touched = buildTouched({ board, before, dirty, fit, tally, extraArrows: [...ids('arrows'), ...(arrowId ? [arrowId] : [])] });
    return ok({ ...reply.result, groups: fit.summary, ...(reroute ? { reroute: rerouteBrief(reroute) } : {}), touched: touchedJson({ ...touched, rippled: [...new Set([...touched.rippled, ...ids('rippled')])].sort() }) }, { logs: reply.logs });
};

export type GroupSpec = { key: string; name: string; screenIds: string[]; parentKey?: string };
export type BatchCreated = { key: string; groupId: string; titleId: string; name: string };

/**
 * Creates several groups (parents before children) with one refit and reroute at the end, for adopt_flow_groups.
 * A spec the membership rules refuse is reported in `errors` and skipped.
 */
export async function createGroupsBatch(board: Board, screens: Screen[], specs: readonly GroupSpec[]): Promise<{ created: BatchCreated[]; errors: string[]; fit: RefitResult | null; reroute: JsonObject | null; touched: Touched | null }> {
    const groups = await loadGroups(board);
    reconcile(groups, screens, true);
    const onBoard = new Set(screens.map((s) => s.node.id));
    const created: BatchCreated[] = [];
    const errors: string[] = [];
    const idOf = new Map<string, string>();
    for (const spec of specs) {
        const parentId = spec.parentKey ? idOf.get(spec.parentKey) : undefined;
        if (spec.parentKey && !parentId) {
            errors.push(`${spec.name}: its parent group was not created.`);
            continue;
        }
        const plan = planCreateGroup(groups.map(recOf), { name: spec.name, screenIds: spec.screenIds, parentId }, onBoard);
        if (!plan.ok) {
            errors.push(`${spec.name}: ${plan.error}`);
            continue;
        }
        const layer = ensureHolder(board);
        const rect = figma.createRectangle();
        layer.appendChild(rect);
        const title = figma.createFrame();
        layer.appendChild(title);
        const meta: GroupMeta = { boardId: board.node.id, name: plan.name, screenIds: plan.screenIds, rectId: rect.id, titleId: title.id, ...(plan.parentId ? { parentId: plan.parentId } : {}), style: defaultStyle(depthUnder(groups.map(recOf), plan.parentId)) };
        const made: LoadedGroup = { id: rect.id, rect, title, meta };
        writeGroup(made);
        takeFromParent(groups, lineageOf(groups.map(recOf), plan.parentId), plan.takeFromParent);
        groups.push(made);
        for (const id of plan.screenIds) {
            const s = screens.find((x) => x.node.id === id);
            if (s) setFlowGroup(s, rect.id);
        }
        idOf.set(spec.key, rect.id);
        created.push({ key: spec.key, groupId: rect.id, titleId: title.id, name: plan.name });
    }
    if (!created.length) return { created, errors, fit: null, reroute: null, touched: null };
    const picked = specs.flatMap((sp) => sp.screenIds);
    const { fit, reroute, touched } = await syncBoard(board, screens, newDirty({ screens: picked, groups: created.map((c) => c.groupId) }));
    return { created, errors, fit, reroute, touched };
}
