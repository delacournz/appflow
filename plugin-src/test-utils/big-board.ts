/**
 * A big grouped board on the fake Figma recorder: 200 screens, 229 arrows, 23 groups (3 nested, with arrows into their parent).
 * Groups sit on a 5-wide grid `pitchX` x `pitchY` apart. Arrows are undrawn: run `rerouteBoards` with `force`, then `refitGroups`, to settle it.
 */
import { arrowsContainerName } from '../arrow-recovery';
import { labelsContainerName } from '../arrow-labels';
import { groupObstacles } from '../flow-groups';
import { setGroupObstacleLoader } from '../flow';
import { ARROW_KEY, BOARD_KEY, FLOW_NAMESPACE, GROUP_KEY, GROUP_LAYER_KEY, SCREEN_KEY, STYLE_DEFAULTS, arrowGroupName, type ArrowMeta, type BoardMeta, type GroupMeta, type ScreenMeta } from '../flowmeta';
import { badgeSpecFor } from '../scope';
import { badgeName, badgePosition } from '../screen-status';
import { badgeFallbackOffset } from '../screen-group';
import { holderName, rectName, titleName } from '../flow-group-plan';
import { createWorld, installFigma, type FakeNode, type World } from './figma-recorder';

export const SCREEN_W = 393;
export const SCREEN_H = 852;
export const COL = 700;
export const ROW = 1112;
const ORIGIN = { x: 1000, y: 2000 };
const MARGIN = 160;
const LABEL_OFFSET = 80;

export type Big = {
    world: World;
    boardId: string;
    arrowsId: string;
    screenIds: string[];
    arrowIds: string[];
    groupRectIds: string[];
    groupScreens: string[][];
    dispose: () => void;
};

type G = { idx: number; name: string; cells: { col: number; row: number }[]; origin: { x: number; y: number }; parent: number | null };

export function buildBig(opts: { plainGroups?: number; plainScreens?: number; pitchX?: number; pitchY?: number; backLinks?: boolean } = {}): Big {
    const world = createWorld();
    setGroupObstacleLoader(groupObstacles);
    const restore = installFigma(world);
    const page = world.page;

    const GRID_COLS = 5;
    const PITCH_X = opts.pitchX ?? 6 * COL + 900;
    const PITCH_Y = opts.pitchY ?? 4 * ROW + 1200;
    const plain = opts.plainGroups ?? 17;
    const plainScreens = opts.plainScreens ?? 10;
    const gs: G[] = [];
    const cellsOf = (n: number, cols: number) => Array.from({ length: n }, (_, k) => ({ col: k % cols, row: Math.floor(k / cols) }));
    let slot = 0;
    const slotOrigin = () => {
        const s = slot++;
        return { x: ORIGIN.x + (s % GRID_COLS) * PITCH_X, y: ORIGIN.y + Math.floor(s / GRID_COLS) * PITCH_Y };
    };
    for (let i = 0; i < plain; i++) gs.push({ idx: gs.length, name: `Flow ${gs.length}`, cells: cellsOf(plainScreens, 4), origin: slotOrigin(), parent: null });
    for (let i = 0; i < 3; i++) {
        const o = slotOrigin();
        const parentIdx = gs.length;
        gs.push({ idx: parentIdx, name: `Parent ${i}`, cells: cellsOf(6, 2), origin: o, parent: null });
        gs.push({ idx: gs.length, name: `Child ${i}`, cells: cellsOf(4, 2), origin: { x: o.x + 3 * COL, y: o.y }, parent: parentIdx });
    }
    // a few top-level groups to reach 23 total
    while (gs.length < 23) gs.push({ idx: gs.length, name: `Flow ${gs.length}`, cells: cellsOf(plainScreens, 4), origin: slotOrigin(), parent: null });

    const extent = { w: GRID_COLS * PITCH_X, h: (Math.ceil(slot / GRID_COLS) + 1) * PITCH_Y };
    const bg = world.create('RECTANGLE', { name: 'Board background · Big flow', x: ORIGIN.x - MARGIN, y: ORIGIN.y - LABEL_OFFSET - MARGIN - 60, width: extent.w + 2 * MARGIN, height: extent.h + 2 * MARGIN + LABEL_OFFSET + 60, props: { fills: [{ type: 'SOLID', color: { r: 0.067, g: 0.067, b: 0.067 } }], locked: true } });
    const heading = world.create('TEXT', { name: 'Big flow', x: bg.x + MARGIN, y: bg.y + 10, props: { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 32, textAutoResize: 'WIDTH_AND_HEIGHT', characters: 'Big flow' } }, page);
    const groupLayer = world.create('FRAME', { name: holderName('Big flow'), x: bg.x, y: bg.y, width: 1, height: 1, props: { fills: [], clipsContent: false } });
    groupLayer.setSharedPluginData(FLOW_NAMESPACE, GROUP_LAYER_KEY, bg.id);

    const spec = badgeSpecFor({ status: 'not-built' }, false);
    const screenIds: string[] = [];
    const screenMeta = new Map<string, ScreenMeta>();
    const groupRectIds: string[] = [];
    const groupScreens: string[][] = [];
    // groups first (rect + title) so ids are known
    const rects = gs.map((g) => world.create('RECTANGLE', { name: rectName(g.name), props: { fills: [] } }, groupLayer));
    const titles = gs.map((g) => world.create('FRAME', { name: titleName(g.name), width: 100, height: 40 }, groupLayer));
    gs.forEach((g, gi) => {
        const ids: string[] = [];
        g.cells.forEach((c, k) => {
            const at = { x: g.origin.x + c.col * COL, y: g.origin.y + c.row * ROW };
            const nm = `${g.name} s${k}`;
            const frame = world.create('FRAME', { name: nm, x: at.x, y: at.y, width: SCREEN_W, height: SCREEN_H, props: { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }], clipsContent: true } });
            const route = world.create('TEXT', { name: `/${nm}`, x: at.x, y: at.y - 72, props: { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 20, textAutoResize: 'WIDTH_AND_HEIGHT', characters: `/${nm}` } }, page);
            const pillW = Math.ceil(spec.text.length * 11 * 0.55) + 16;
            const pos = badgePosition({ x: at.x, y: at.y, width: SCREEN_W, height: SCREEN_H }, { x: route.x, y: route.y, width: route.width, height: route.height }, badgeFallbackOffset(20), { width: pillW, height: 20 });
            const pill = world.create('RECTANGLE', { name: 'Pill', x: pos.x, y: pos.y, width: pillW, height: 20, props: { fills: [{ type: 'SOLID', color: spec.fill }] } });
            const bl = world.create('TEXT', { name: spec.text, x: pos.x + 8, y: pos.y + 3, props: { fontName: { family: 'Inter', style: 'Regular' }, fontSize: 11, textAutoResize: 'WIDTH_AND_HEIGHT', characters: spec.text } }, page);
            const badge = world.group([pill, bl], page, { name: badgeName(nm) });
            const meta: ScreenMeta = { v: 1, kind: 'screen', boardId: bg.id, col: c.col, row: c.row, labelId: null, routeId: route.id, groupId: null, badgeId: badge.id, build: { status: 'not-built' }, flowGroupId: rects[gi]!.id, layoutId: rects[gi]!.id } as ScreenMeta;
            frame.setSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY, JSON.stringify(meta));
            screenMeta.set(frame.id, meta);
            screenIds.push(frame.id);
            ids.push(frame.id);
        });
        groupScreens.push(ids);
    });

    const arrowsFrame = world.create('FRAME', { name: arrowsContainerName(bg.name), x: 0, y: 0, width: 1, height: 1, props: { fills: [], clipsContent: false } });
    const labelsFrame = world.create('FRAME', { name: labelsContainerName(bg.name, arrowsFrame.name), x: 0, y: 0, width: 1, height: 1, props: { fills: [], clipsContent: false } });
    const boardMeta: BoardMeta = {
        v: 1, kind: 'board', originX: ORIGIN.x, originY: ORIGIN.y, colWidth: COL, rowHeight: ROW, spacing: 'grouped', screenW: SCREEN_W, screenH: SCREEN_H, labelOffset: LABEL_OFFSET, margin: MARGIN,
        headingId: heading.id, arrowsGroupId: arrowsFrame.id, labelsGroupId: labelsFrame.id, arrowStyle: { strokeVariableId: null, color: { r: 0.576, g: 0.839, b: 0.933 }, weight: 2, cornerRadius: 20 },
    };
    bg.setSharedPluginData(FLOW_NAMESPACE, BOARD_KEY, JSON.stringify(boardMeta));

    gs.forEach((g, gi) => {
        const meta: GroupMeta = {
            boardId: bg.id, name: g.name, screenIds: groupScreens[gi]!, rectId: rects[gi]!.id, titleId: titles[gi]!.id,
            ...(g.parent !== null ? { parentId: rects[g.parent]!.id } : {}),
            layout: { originX: g.origin.x, originY: g.origin.y }, scope: { kind: 'in-scope' } as GroupMeta['scope'],
            style: { color: '#FFFFFF', strokeWeight: STYLE_DEFAULTS.strokeWeight, titleSize: 40, padding: STYLE_DEFAULTS.padding, titleFill: STYLE_DEFAULTS.titleFill, titleColor: STYLE_DEFAULTS.titleColor },
        };
        rects[gi]!.setSharedPluginData(FLOW_NAMESPACE, GROUP_KEY, JSON.stringify(meta));
        groupRectIds.push(rects[gi]!.id);
    });

    // arrows
    const style = boardMeta.arrowStyle;
    const arrowIds: string[] = [];
    const mkArrow = (from: string, to: string, label: string): void => {
        const vector = world.create('VECTOR', { name: `Arrow · ${label}`, props: { fills: [], strokes: [{ type: 'SOLID', color: style.color }], strokeWeight: style.weight, strokeJoin: 'MITER' } }, arrowsFrame);
        const dot = world.create('ELLIPSE', { name: 'Start', width: 10, height: 10, props: { fills: [{ type: 'SOLID', color: style.color }] } }, arrowsFrame);
        const lab = world.create('FRAME', { name: `Label · ${label}`, props: { layoutMode: 'HORIZONTAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'AUTO', paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6, cornerRadius: 6, fills: [{ type: 'SOLID', color: { r: 0.039, g: 0.039, b: 0.039 } }] } }, labelsFrame);
        world.create('TEXT', { name: label, props: { fontName: { family: 'Inter', style: 'Medium' }, fontSize: 16, textAutoResize: 'WIDTH_AND_HEIGHT', characters: label } }, lab);
        const grp = world.group([vector, dot], arrowsFrame, { name: arrowGroupName(world.node(from).name, world.node(to).name, label) });
        const meta: ArrowMeta = { v: 1, kind: 'arrow', boardId: bg.id, from, to, trigger: null, label, mode: 'auto', vectorId: vector.id, dotId: dot.id, labelId: lab.id };
        grp.setSharedPluginData(FLOW_NAMESPACE, ARROW_KEY, JSON.stringify(meta));
        arrowIds.push(grp.id);
    };
    gs.forEach((g, gi) => {
        const ids = groupScreens[gi]!;
        const cols = g.cells.reduce((m, c) => Math.max(m, c.col), 0) + 1;
        g.cells.forEach((c, k) => {
            if (c.col < cols - 1 && k + 1 < ids.length) mkArrow(ids[k]!, ids[k + 1]!, `Next ${gi}.${k}`);
            if (k + cols < ids.length && k % 2 === 0) mkArrow(ids[k]!, ids[k + cols]!, `Down ${gi}.${k}`);
        });
    });
    // parent -> child arrows (internal to the parent group)
    gs.forEach((g, gi) => {
        if (g.parent === null) return;
        mkArrow(groupScreens[g.parent]![0]!, groupScreens[gi]![0]!, `Into child ${gi}`);
        mkArrow(groupScreens[g.parent]![groupScreens[g.parent]!.length - 1]!, groupScreens[gi]![groupScreens[gi]!.length - 1]!, `Into child end ${gi}`);
    });
    // cross-group arrows: last screen of group g -> first screen of a group to the right (same slot row) or below
    const crossTargets: [number, number][] = [];
    for (let gi = 0; gi < gs.length; gi++) {
        const s = gi % GRID_COLS;
        if (gs[gi]!.parent !== null) continue;
        const next = s < GRID_COLS - 1 ? gi + 1 : gi + GRID_COLS;
        if (next < gs.length && gs[next]!.parent === null) crossTargets.push([gi, next]);
        const far = gi + GRID_COLS + 1;
        if (far < gs.length && s < GRID_COLS - 1 && gs[far]!.parent === null) crossTargets.push([gi, far]);
    }
    for (const [a, b] of crossTargets) mkArrow(groupScreens[a]![groupScreens[a]!.length - 1]!, groupScreens[b]![0]!, `Cross ${a}>${b}`);

    if (opts.backLinks) {
        const links: [number, number][] = [[GRID_COLS + 2, 1], [GRID_COLS * 2 + 3, GRID_COLS + 1], [GRID_COLS * 3 + 1, 0]];
        for (const [a, b] of links) if (gs[a] && gs[b] && gs[a]!.parent === null && gs[b]!.parent === null) mkArrow(groupScreens[a]![groupScreens[a]!.length - 1]!, groupScreens[b]![0]!, `Back ${a}>${b}`);
    }

    return { world, boardId: bg.id, arrowsId: arrowsFrame.id, screenIds, arrowIds, groupRectIds, groupScreens, dispose: restore };
}
