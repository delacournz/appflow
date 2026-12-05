import { arrowsContainerName } from '../arrow-recovery';
import { labelsContainerName } from '../arrow-labels';
import { loadScreens, resizeBoard } from '../board-ops';
import { groupObstacles, refitGroups } from '../flow-groups';
import { loadBoard, rerouteBoards, setGroupObstacleLoader } from '../flow';
import {
    ARROW_KEY,
    BOARD_KEY,
    FLOW_NAMESPACE,
    GROUP_KEY,
    GROUP_LAYER_KEY,
    SCREEN_KEY,
    STYLE_DEFAULTS,
    arrowGroupName,
    parseArrowMeta,
    parseBoardMeta,
    parseGroupMeta,
    parseScreenMeta,
    type ArrowMeta,
    type BoardMeta,
    type GroupMeta,
    type ScreenMeta,
} from '../flowmeta';
import { badgeSpecFor } from '../scope';
import { badgeName, badgePosition } from '../screen-status';
import { badgeFallbackOffset } from '../screen-group';
import { holderName, rectName, titleName } from '../flow-group-plan';
import { createWorld, installFigma, type FakeNode, type World } from './figma-recorder';

export type Variant = 'uniform' | 'grouped';
export type ScreenKey = 'A' | 'B' | 'C' | 'D' | 'E' | 'F';
export type GroupKey = 'G1' | 'G2';

export type ScreenFx = { key: ScreenKey; name: string; frameId: string; routeId: string; badgeId: string };
export type ArrowFx = { key: string; from: ScreenKey; to: ScreenKey; label: string; groupId: string; vectorId: string; dotId: string; labelId: string };
export type GroupFx = { key: GroupKey; name: string; rectId: string; titleId: string; members: ScreenKey[] };

/** Which layout object a recorded node id belongs to. `layer` is a container (arrows, labels, flow-group holder). */
export type Owner = { kind: 'screen' | 'arrow' | 'group' | 'board' | 'layer'; key: string };

export type Touched = { screens: ScreenKey[]; arrows: string[]; groups: GroupKey[]; boardResized: boolean };

export type Fixture = {
    variant: Variant;
    world: World;
    boardId: string;
    headingId: string;
    arrowsId: string;
    labelsId: string;
    holderId: string | null;
    screens: Record<ScreenKey, ScreenFx>;
    arrows: ArrowFx[];
    groups: GroupFx[];
    screen(key: ScreenKey): FakeNode;
    arrowFx(from: ScreenKey, to: ScreenKey): ArrowFx;
    arrowIdsTouching(key: ScreenKey): string[];
    allScreenIds(): string[];
    /** Every node id belonging to an arrow: group, line, dot and label. */
    arrowNodeIds(a: ArrowFx): string[];
    /** Every node id belonging to a screen: frame, route text, badge group and the badge's children. */
    screenNodeIds(key: ScreenKey): string[];
    /** Every node id belonging to a flow group: box, title and its `Flow group ·` wrapper(s). */
    groupNodeIds(key: GroupKey): string[];
    ownerOf(id: string): Owner | null;
    /** The layout objects written since the last `world.reset()`. `effective` counts only writes that changed a value. */
    touched(opts?: { effective?: boolean }): Touched;
    dispose(): void;
};

export const SCREEN_W = 393;
export const SCREEN_H = 852;
export const COL = 700;
export const ROW = 1112;
const ORIGIN = { x: 1000, y: 2000 };
const MARGIN = 160;
const LABEL_OFFSET = 80;

const NAMES: Record<ScreenKey, string> = { A: 'Welcome', B: 'Sign in', C: 'Home', D: 'Profile', E: 'Settings', F: 'Receipt' };
const KEYS: ScreenKey[] = ['A', 'B', 'C', 'D', 'E', 'F'];

/**
 * Arrows, all running right or down. Uniform cells: A B C on row 0, D E F on row 1.
 * A>B, B>C, A>D, B>E, D>E, E>F, C>F.
 */
const ARROW_DEFS: { from: ScreenKey; to: ScreenKey; label: string }[] = [
    { from: 'A', to: 'B', label: 'Continue' },
    { from: 'B', to: 'C', label: 'Sign in' },
    { from: 'A', to: 'D', label: 'Skip' },
    { from: 'B', to: 'E', label: 'Help' },
    { from: 'D', to: 'E', label: 'Open settings' },
    { from: 'E', to: 'F', label: 'Pay' },
    { from: 'C', to: 'F', label: 'Checkout' },
];

type Placement = { col: number; row: number; group: GroupKey | null; layoutId: string };

const UNIFORM_CELLS: Record<ScreenKey, Placement> = {
    A: { col: 0, row: 0, group: null, layoutId: 'board' },
    B: { col: 1, row: 0, group: null, layoutId: 'board' },
    C: { col: 2, row: 0, group: null, layoutId: 'board' },
    D: { col: 0, row: 1, group: null, layoutId: 'board' },
    E: { col: 1, row: 1, group: null, layoutId: 'board' },
    F: { col: 2, row: 1, group: null, layoutId: 'board' },
};

/** Grouped board: G1 holds A B C on its own grid, G2 holds D E further down, F stays on the board grid. */
const G1_ORIGIN = { x: ORIGIN.x, y: ORIGIN.y };
const G2_ORIGIN = { x: ORIGIN.x, y: ORIGIN.y + 3 * ROW };
const GROUPED_CELLS: Record<ScreenKey, Placement> = {
    A: { col: 0, row: 0, group: 'G1', layoutId: 'G1' },
    B: { col: 1, row: 0, group: 'G1', layoutId: 'G1' },
    C: { col: 2, row: 0, group: 'G1', layoutId: 'G1' },
    D: { col: 0, row: 0, group: 'G2', layoutId: 'G2' },
    E: { col: 1, row: 0, group: 'G2', layoutId: 'G2' },
    F: { col: 4, row: 3, group: null, layoutId: 'board' },
};

function checked<T>(what: string, parsed: T | null): T {
    if (!parsed) throw new Error(`fixture: ${what} failed its flowmeta parser`);
    return parsed;
}

const textOf = (world: World, parent: FakeNode, chars: string, at: { x: number; y: number }, size = 16): FakeNode => {
    const t = world.create('TEXT', { name: chars, x: at.x, y: at.y, props: { fontName: { family: 'Inter', style: 'Regular' }, fontSize: size, textAutoResize: 'WIDTH_AND_HEIGHT', characters: chars } }, parent);
    return t;
};

/**
 * Builds a board the real handlers accept: board data, screen data, arrow data and flow-group data all written the way
 * the plugin writes them and checked with the flowmeta parsers. The recorder is installed as the global `figma`. The
 * arrows are then drawn by the real `rerouteBoards` (and, grouped, the boxes by `refitGroups`) until nothing moves, and
 * the write log is cleared, so the fixture starts "settled" with an empty log. `dispose()` restores the old global.
 */
export async function buildFixture(variant: Variant): Promise<Fixture> {
    const world = createWorld();
    setGroupObstacleLoader(groupObstacles);
    const restore = installFigma(world);
    const grouped = variant === 'grouped';
    const cells = grouped ? GROUPED_CELLS : UNIFORM_CELLS;
    const page = world.page;

    const origin = (p: Placement): { x: number; y: number } => (p.layoutId === 'G1' ? G1_ORIGIN : p.layoutId === 'G2' ? G2_ORIGIN : ORIGIN);
    const frameAt = (k: ScreenKey) => {
        const p = cells[k];
        const o = origin(p);
        return { x: o.x + p.col * COL, y: o.y + p.row * ROW };
    };

    const bg = world.create('RECTANGLE', { name: 'Board background · Checkout flow', x: ORIGIN.x - MARGIN, y: ORIGIN.y - LABEL_OFFSET - MARGIN - 60, width: 3 * COL + 2 * MARGIN, height: 2 * ROW + 2 * MARGIN + LABEL_OFFSET + 60, props: { fills: [{ type: 'SOLID', color: { r: 0.067, g: 0.067, b: 0.067 } }], locked: true } });
    const heading = textOf(world, page, 'Checkout flow', { x: bg.x + MARGIN, y: bg.y + 10 }, 32);

    const screens = {} as Record<ScreenKey, ScreenFx>;
    const screenMeta = {} as Record<ScreenKey, ScreenMeta>;
    let groupLayer: FakeNode | null = null;
    if (grouped) {
        groupLayer = world.create('FRAME', { name: holderName('Checkout flow'), x: bg.x, y: bg.y, width: 1, height: 1, props: { fills: [], clipsContent: false } });
        groupLayer.setSharedPluginData(FLOW_NAMESPACE, GROUP_LAYER_KEY, bg.id);
    }
    const spec = badgeSpecFor({ status: 'not-built' }, false);
    for (const k of KEYS) {
        const at = frameAt(k);
        const frame = world.create('FRAME', { name: NAMES[k], x: at.x, y: at.y, width: SCREEN_W, height: SCREEN_H, props: { fills: [{ type: 'SOLID', color: { r: 1, g: 1, b: 1 } }], clipsContent: true } });
        const route = textOf(world, page, `/${NAMES[k].toLowerCase().replace(/\s+/g, '-')}`, { x: at.x, y: at.y - 72 }, 20);
        const pillW = Math.ceil(spec.text.length * 11 * 0.55) + 16;
        const pos = badgePosition({ x: at.x, y: at.y, width: SCREEN_W, height: SCREEN_H }, { x: route.x, y: route.y, width: route.width, height: route.height }, badgeFallbackOffset(20), { width: pillW, height: 20 });
        const pill = world.create('RECTANGLE', { name: 'Pill', x: pos.x, y: pos.y, width: pillW, height: 20, props: { fills: [{ type: 'SOLID', color: spec.fill }] } });
        const label = textOf(world, page, spec.text, { x: pos.x + 8, y: pos.y + 3 }, 11);
        const badge = world.group([pill, label], page, { name: badgeName(NAMES[k]) });
        screens[k] = { key: k, name: NAMES[k], frameId: frame.id, routeId: route.id, badgeId: badge.id };
    }

    const arrowsFrame = world.create('FRAME', { name: arrowsContainerName(bg.name), x: 0, y: 0, width: 1, height: 1, props: { fills: [], clipsContent: false } });
    const labelsFrame = world.create('FRAME', { name: labelsContainerName(bg.name, arrowsFrame.name), x: 0, y: 0, width: 1, height: 1, props: { fills: [], clipsContent: false } });

    const boardMeta: BoardMeta = {
        v: 1,
        kind: 'board',
        originX: ORIGIN.x,
        originY: ORIGIN.y,
        colWidth: COL,
        rowHeight: ROW,
        spacing: grouped ? 'grouped' : 'uniform',
        screenW: SCREEN_W,
        screenH: SCREEN_H,
        labelOffset: LABEL_OFFSET,
        margin: MARGIN,
        headingId: heading.id,
        arrowsGroupId: arrowsFrame.id,
        labelsGroupId: labelsFrame.id,
        arrowStyle: { strokeVariableId: null, color: { r: 0.576, g: 0.839, b: 0.933 }, weight: 2, cornerRadius: 20 },
    };
    bg.setSharedPluginData(FLOW_NAMESPACE, BOARD_KEY, JSON.stringify(checked('board meta', parseBoardMeta(JSON.stringify(boardMeta)))));

    const groups: GroupFx[] = [];
    if (grouped && groupLayer) {
        const defs: { key: GroupKey; name: string; members: ScreenKey[]; layout: { originX: number; originY: number } }[] = [
            { key: 'G1', name: 'Onboarding', members: ['A', 'B', 'C'], layout: { originX: G1_ORIGIN.x, originY: G1_ORIGIN.y } },
            { key: 'G2', name: 'Account', members: ['D', 'E'], layout: { originX: G2_ORIGIN.x, originY: G2_ORIGIN.y } },
        ];
        for (const d of defs) {
            const rect = world.create('RECTANGLE', { name: rectName(d.name), props: { fills: [] } }, groupLayer);
            const title = world.create('FRAME', { name: titleName(d.name), width: 100, height: 40 }, groupLayer);
            const meta: GroupMeta = {
                boardId: bg.id,
                name: d.name,
                screenIds: d.members.map((m) => screens[m].frameId),
                rectId: rect.id,
                titleId: title.id,
                layout: d.layout,
                scope: { kind: 'in-scope' },
                style: { color: '#FFFFFF', strokeWeight: STYLE_DEFAULTS.strokeWeight, titleSize: 40, padding: STYLE_DEFAULTS.padding, titleFill: STYLE_DEFAULTS.titleFill, titleColor: STYLE_DEFAULTS.titleColor },
            };
            rect.setSharedPluginData(FLOW_NAMESPACE, GROUP_KEY, JSON.stringify(checked('group meta', parseGroupMeta(JSON.stringify(meta)))));
            groups.push({ key: d.key, name: d.name, rectId: rect.id, titleId: title.id, members: d.members });
        }
    }
    const groupIdOf = (k: ScreenKey): string | null => {
        const g = cells[k].group;
        return g ? (groups.find((x) => x.key === g)?.rectId ?? null) : null;
    };

    for (const k of KEYS) {
        const p = cells[k];
        const gid = groupIdOf(k);
        const meta: ScreenMeta = {
            v: 1,
            kind: 'screen',
            boardId: bg.id,
            col: p.col,
            row: p.row,
            labelId: null,
            routeId: screens[k].routeId,
            groupId: null,
            badgeId: screens[k].badgeId,
            build: { status: 'not-built' },
            ...(grouped ? { flowGroupId: gid, layoutId: gid ?? 'board' } : {}),
        };
        screenMeta[k] = checked('screen meta', parseScreenMeta(JSON.stringify(meta)));
        world.node(screens[k].frameId).setSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY, JSON.stringify(screenMeta[k]));
    }

    const arrows: ArrowFx[] = [];
    const style = boardMeta.arrowStyle;
    for (const d of ARROW_DEFS) {
        const vector = world.create('VECTOR', { name: `Arrow · ${d.label}`, props: { fills: [], strokes: [{ type: 'SOLID', color: style.color }], strokeWeight: style.weight, strokeJoin: 'MITER' } }, arrowsFrame);
        const dot = world.create('ELLIPSE', { name: 'Start', width: 10, height: 10, props: { fills: [{ type: 'SOLID', color: style.color }] } }, arrowsFrame);
        const label = world.create('FRAME', { name: `Label · ${d.label}`, props: { layoutMode: 'HORIZONTAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'AUTO', paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6, cornerRadius: 6, fills: [{ type: 'SOLID', color: { r: 0.039, g: 0.039, b: 0.039 } }] } }, labelsFrame);
        world.create('TEXT', { name: d.label, props: { fontName: { family: 'Inter', style: 'Medium' }, fontSize: 16, textAutoResize: 'WIDTH_AND_HEIGHT', characters: d.label } }, label);
        const grp = world.group([vector, dot], arrowsFrame, { name: arrowGroupName(NAMES[d.from], NAMES[d.to], d.label) });
        const meta: ArrowMeta = { v: 1, kind: 'arrow', boardId: bg.id, from: screens[d.from].frameId, to: screens[d.to].frameId, trigger: null, label: d.label, mode: 'auto', vectorId: vector.id, dotId: dot.id, labelId: label.id };
        grp.setSharedPluginData(FLOW_NAMESPACE, ARROW_KEY, JSON.stringify(checked('arrow meta', parseArrowMeta(JSON.stringify(meta)))));
        arrows.push({ key: `${d.from}>${d.to}`, from: d.from, to: d.to, label: d.label, groupId: grp.id, vectorId: vector.id, dotId: dot.id, labelId: label.id });
    }

    /**
     * refitGroups rebuilds every `Flow group · …` wrapper on each call (new ids), so "settled" means no value changed on
     * any node that is not one of those wrappers.
     */
    const isWrapper = (id: string): boolean => world.node(id).name.startsWith('Flow group ·');
    const settle = async (): Promise<void> => {
        for (let pass = 0; pass < 6; pass++) {
            const board = await loadBoard(bg.id);
            const { screens: loaded } = await loadScreens(board);
            const from = world.log.length;
            const fit = await refitGroups(board, loaded);
            await resizeBoard(board, loaded, false, fit.extent);
            await rerouteBoards([board], null, { force: true });
            const moved = world.log.slice(from).filter((w) => w.changed && !isWrapper(w.nodeId) && ['set', 'resize', 'pluginData', 'vectorNetwork'].includes(w.op));
            if (!moved.length) return;
        }
        throw new Error('fixture: the board did not settle in 6 passes');
    };
    await rerouteBoards([await loadBoard(bg.id)], null, { force: true });
    await settle();
    await settle();
    world.reset();

    const index = new Map<string, Owner>();
    for (const s of Object.values(screens)) for (const id of [s.frameId, s.routeId, s.badgeId]) index.set(id, { kind: 'screen', key: s.key });
    for (const a of arrows) for (const id of [a.groupId, a.vectorId, a.dotId, a.labelId]) index.set(id, { kind: 'arrow', key: a.key });
    for (const g of groups) for (const id of [g.rectId, g.titleId]) index.set(id, { kind: 'group', key: g.key });
    for (const id of [bg.id, heading.id]) index.set(id, { kind: 'board', key: 'board' });
    for (const id of [arrowsFrame.id, labelsFrame.id, ...(groupLayer ? [groupLayer.id] : [])]) index.set(id, { kind: 'layer', key: id });

    const ownerOf = (id: string): Owner | null => {
        for (const up of world.ancestry(id)) {
            const hit = index.get(up);
            if (hit) return hit;
        }
        const node = world.node(id);
        if (node.type === 'GROUP') {
            const inner = node.findOne((n) => index.has(n.id));
            if (inner) return index.get(inner.id) ?? null;
        }
        return null;
    };

    const fixture: Fixture = {
        variant,
        world,
        boardId: bg.id,
        headingId: heading.id,
        arrowsId: arrowsFrame.id,
        labelsId: labelsFrame.id,
        holderId: groupLayer?.id ?? null,
        screens,
        arrows,
        groups,
        screen: (k) => world.node(screens[k].frameId),
        arrowFx: (from, to) => {
            const hit = arrows.find((a) => a.from === from && a.to === to);
            if (!hit) throw new Error(`fixture: no arrow ${from}>${to}`);
            return hit;
        },
        arrowIdsTouching: (k) => arrows.filter((a) => a.from === k || a.to === k).map((a) => a.groupId),
        allScreenIds: () => KEYS.map((k) => screens[k].frameId),
        arrowNodeIds: (a) => [a.groupId, a.vectorId, a.dotId, a.labelId, ...world.node(a.labelId).findAll().map((n) => n.id)],
        screenNodeIds: (k) => [screens[k].frameId, screens[k].routeId, screens[k].badgeId, ...world.node(screens[k].badgeId).findAll().map((n) => n.id)],
        groupNodeIds: (k) => {
            const g = groups.find((x) => x.key === k);
            if (!g) return [];
            const wrappers = world.ancestry(g.rectId).filter((id) => id !== g.rectId && id !== groupLayer?.id && world.node(id).type === 'GROUP');
            return [g.rectId, g.titleId, ...wrappers];
        },
        ownerOf,
        touched: (opts) => {
            const screensT = new Set<ScreenKey>();
            const arrowsT = new Set<string>();
            const groupsT = new Set<GroupKey>();
            let boardResized = false;
            for (const w of world.writes(opts)) {
                const o = ownerOf(w.nodeId);
                if (!o) continue;
                if (o.kind === 'screen') screensT.add(o.key as ScreenKey);
                else if (o.kind === 'arrow') arrowsT.add(arrows.find((a) => a.key === o.key)?.groupId ?? o.key);
                else if (o.kind === 'group') groupsT.add(o.key as GroupKey);
                else if (o.kind === 'board' && w.nodeId === bg.id && w.op === 'resize') boardResized = true;
            }
            return { screens: [...screensT], arrows: [...arrowsT], groups: [...groupsT], boardResized };
        },
        dispose: restore,
    };
    return fixture;
}
