import { describe, expect, test } from 'bun:test';

import {
    boundaryExtras,
    CHILD_TITLE_SCALE,
    edgeOf,
    fitBox,
    GROUP_CLEAR,
    GROUP_PAD,
    GROUP_STROKE,
    groupConflicts,
    memberContentRect,
    ROUTE_TOP,
    strokeBands,
    defaultMetrics,
    fitTree,
    TITLE_SIZE_FLOOR,
    titleLineOf,
    TITLE_LABEL_CLEAR,
    TITLE_PAD_Y,
    titleHeightOf,
    TITLE_SIZE,
    validateNesting,
    type BoundaryGroup,
    type Cell,
    type ConflictContent,
    type ConflictGroup,
} from './flow-group';
import { depthOf } from './group-tree';
import type { Rect } from './rect';
import { trackStart, type Band } from './tracks';

const W = 393;
const H = 852;
const COL = 700;
const ROW = 1112;
const LANE = 160;
const BASE = { colWidth: COL, rowHeight: ROW, screenW: W, screenH: H };
const EDGE = GROUP_PAD + GROUP_STROKE;

type Extras = { colExtra: Band[]; rowExtra: Band[] };
/** The extra before track `at` (the largest band there), or undefined when none. */
const at = (bands: Band[], track: number): number | undefined => {
    const px = bands.filter((b) => b.at === track).map((b) => b.px);
    return px.length ? Math.max(...px) : undefined;
};
const frameAt = (col: number, row: number, e: Extras): Rect => ({
    x: 1000 + trackStart(col, COL, e.colExtra, row),
    y: 2000 + trackStart(row, ROW, e.rowExtra, col),
    width: W,
    height: H,
});
const routeOf = (f: Rect): Rect => ({ x: f.x, y: f.y - 72, width: 160, height: 28 });
const cellsOf = (...pairs: [number, number][]): Cell[] => pairs.map(([col, row]) => ({ col, row }));

type SimGroup = { id: string; parentId?: string; cells: Cell[] };

/** Lay screens out with extras, fit every box/title and gather conflicts. */
function simulate(groups: SimGroup[], ungrouped: Cell[], e: Extras) {
    const contents: ConflictContent[] = [];
    const contentOf = new Map<string, Rect>();
    const addScreen = (c: Cell, owner?: string) => {
        const f = frameAt(c.col, c.row, e);
        const id = `s${c.col}_${c.row}`;
        contents.push({ kind: 'screen', id, rect: f, ownerGroupId: owner });
        contents.push({ kind: 'route', id: `r${id}`, rect: routeOf(f), ownerGroupId: owner });
        contentOf.set(id, memberContentRect(f, routeOf(f)));
        return id;
    };
    const ids = new Map<string, string[]>();
    for (const g of groups) ids.set(g.id, g.cells.map((c) => addScreen(c, g.id)));
    for (const c of ungrouped) addScreen(c);
    const fitted = new Map<string, ConflictGroup>();
    const rectsOf = (g: SimGroup) => (ids.get(g.id) ?? []).map((i) => contentOf.get(i) as Rect);
    const fits = fitTree(groups.map((g) => ({ id: g.id, ...(g.parentId ? { parentId: g.parentId } : {}), metrics: defaultMetrics(depthOf(groups, g.id)) })), (id) => rectsOf(groups.find((x) => x.id === id) as SimGroup));
    for (const g of groups) {
        const f = fits.get(g.id);
        if (f) fitted.set(g.id, { id: g.id, ...(g.parentId ? { parentId: g.parentId } : {}), box: f.box, title: f.title });
    }
    return { groups: [...fitted.values()], contents };
}

const toBoundary = (g: SimGroup): BoundaryGroup => ({ id: g.id, parentId: g.parentId, cells: g.cells });
const extrasFor = (groups: SimGroup[], ungrouped: Cell[]): Extras =>
    boundaryExtras({ groups: groups.map(toBoundary), ungrouped, base: BASE, laneBand: LANE });
const none: Extras = { colExtra: [], rowExtra: [] };

describe('memberContentRect', () => {
    test('covers frame plus route line and frame title clearance above', () => {
        const f: Rect = { x: 100, y: 500, width: W, height: H };
        const r = memberContentRect(f);
        expect(r).toEqual({ x: 100, y: 500 - ROUTE_TOP, width: W, height: H + ROUTE_TOP });
        expect(ROUTE_TOP).toBe(100);
    });
    test('grows to hold a wide route label and a badge', () => {
        const f: Rect = { x: 100, y: 500, width: W, height: H };
        const route: Rect = { x: 100, y: 428, width: 600, height: 28 };
        const badge: Rect = { x: 650, y: 420, width: 80, height: 28 };
        const r = memberContentRect(f, route, badge);
        expect(r.x + r.width).toBe(730);
        expect(r.y).toBeLessThanOrEqual(420 - 28);
    });
});

describe('defaultMetrics', () => {
    test('title size steps down per depth and stops at the floor', () => {
        expect([0, 1, 2, 3, 6].map((d) => defaultMetrics(d).titleSize)).toEqual([TITLE_SIZE, Math.round(TITLE_SIZE * CHILD_TITLE_SCALE), TITLE_SIZE_FLOOR, TITLE_SIZE_FLOOR, TITLE_SIZE_FLOOR]);
        expect(defaultMetrics().titleSize).toBe(TITLE_SIZE);
        expect(defaultMetrics(2).padding).toBe(GROUP_PAD);
    });
});

describe('fitTree', () => {
    const m = (id: string, x: number): Rect => ({ x, y: 0, width: W, height: H });
    test('a grandparent wraps its child box and title, which wrap the grandchild box and title', () => {
        const nodes = [
            { id: 'gp', metrics: defaultMetrics(0) },
            { id: 'p', parentId: 'gp', metrics: defaultMetrics(1) },
            { id: 'c', parentId: 'p', metrics: defaultMetrics(2) },
        ];
        const fits = fitTree(nodes, (id) => (id === 'gp' ? [m('gp', 0)] : id === 'p' ? [m('p', 700)] : [m('c', 1400)]));
        const [gp, p, c] = ['gp', 'p', 'c'].map((id) => fits.get(id) as { box: Rect; title: Rect });
        const edge = (d: number) => edgeOf(defaultMetrics(d));
        expect(c.box.x).toBe(1400 - edge(2));
        expect(p.box.x + p.box.width).toBe(c.box.x + c.box.width + edge(1));
        expect(p.box.y).toBe(c.title.y - edge(1));
        expect(gp.box.x + gp.box.width).toBe(p.box.x + p.box.width + edge(0));
        expect(gp.box.y).toBe(p.title.y - edge(0));
        expect(gp.box.y).toBeLessThan(c.title.y);
    });
    test('a group with no screens takes its box from its children only; one with nothing is absent', () => {
        const nodes = [{ id: 'gp', metrics: defaultMetrics(0) }, { id: 'p', parentId: 'gp', metrics: defaultMetrics(1) }, { id: 'c', parentId: 'p', metrics: defaultMetrics(2) }, { id: 'empty', metrics: defaultMetrics(0) }];
        const fits = fitTree(nodes, (id) => (id === 'c' ? [m('c', 0)] : []));
        expect([...fits.keys()].sort()).toEqual(['c', 'gp', 'p']);
    });
});

describe('fitBox', () => {
    test('pads members by PAD+STROKE and sits the title bar flush on the box top, same x and width', () => {
        const m: Rect = { x: 1000, y: 2000, width: W, height: H };
        const { box, title } = fitBox([m]);
        expect(box).toEqual({ x: 1000 - EDGE, y: 2000 - EDGE, width: W + 2 * EDGE, height: H + 2 * EDGE });
        const th = titleHeightOf(TITLE_SIZE);
        expect(title.height).toBe(th);
        expect(title.y + title.height).toBe(box.y);
        expect(title.x).toBe(box.x);
        expect(title.width).toBe(box.width);
        expect(th).toBe(titleLineOf(TITLE_SIZE) + 2 * TITLE_PAD_Y);
    });
    test('parent grows over child box and child title', () => {
        const a: Rect = { x: 0, y: 0, width: W, height: H };
        const b: Rect = { x: 700, y: 0, width: W, height: H };
        const kid = fitBox([b], [], defaultMetrics(1));
        const parent = fitBox([a], [{ id: 'k', ...kid }]);
        expect(parent.box.x + parent.box.width).toBeGreaterThanOrEqual(kid.box.x + kid.box.width + EDGE);
        expect(parent.box.y).toBeLessThanOrEqual(kid.title.y - EDGE);
    });
});

describe('style-aware geometry', () => {
    const m: Rect = { x: 1000, y: 2000, width: W, height: H };
    const style = { padding: 100, strokeWeight: 20, titleSize: 40 };

    test('fitBox uses the group padding, stroke and title size', () => {
        const { box, title } = fitBox([m], [], style);
        expect(box).toEqual({ x: 880, y: 1880, width: W + 240, height: H + 240 });
        expect(title.height).toBe(titleHeightOf(40));
    });
    test('strokeBands follow the stroke weight', () => {
        const box: Rect = { x: 0, y: 0, width: 1000, height: 800 };
        const [top, bottom] = strokeBands(box, 20);
        expect(top.height).toBe(20 + 2 * GROUP_CLEAR);
        expect(bottom.y).toBe(800 - 20 - GROUP_CLEAR);
    });
    test('boundaryExtras uses each group metrics, wider padding means wider gaps', () => {
        const groups = (metrics?: typeof style): BoundaryGroup[] => [
            { id: 'A', cells: cellsOf([0, 0]), ...(metrics ? { metrics } : {}) },
            { id: 'B', cells: cellsOf([1, 0]), ...(metrics ? { metrics } : {}) },
        ];
        const base = boundaryExtras({ groups: groups(), ungrouped: [], base: BASE, laneBand: LANE });
        const wide = boundaryExtras({ groups: groups({ ...style, padding: 300 }), ungrouped: [], base: BASE, laneBand: LANE });
        expect(at(wide.colExtra, 1) ?? 0).toBeGreaterThan(at(base.colExtra, 1) ?? 0);
        const edge = 300 + 20;
        expect(at(wide.colExtra, 1)).toBe(2 * edge + 2 * GROUP_CLEAR + LANE - (COL - W));
    });
    test('groupConflicts flags content within CLEAR of a thick stroke', () => {
        const { box, title } = fitBox([m], [], style);
        const inner = box.x + 20 + GROUP_CLEAR - 5;
        const g: ConflictGroup = { id: 'g', box, title, strokeWeight: 20 };
        const near: ConflictContent = { kind: 'route', id: 'r', rect: { x: inner, y: box.y + 400, width: 10, height: 10 } };
        expect(groupConflicts([g], [near]).length).toBeGreaterThan(0);
        const thin = { ...g, strokeWeight: 4 };
        expect(groupConflicts([thin], [near])).toEqual([]);
    });
    test('content within CLEAR above the title bar is a conflict', () => {
        const { box, title } = fitBox([m], [], style);
        const g: ConflictGroup = { id: 'g', box, title, strokeWeight: 20 };
        const above: ConflictContent = { kind: 'route', id: 'r', rect: { x: box.x + 50, y: title.y - GROUP_CLEAR + 10 - 10, width: 20, height: 10 } };
        expect(groupConflicts([g], [above]).length).toBeGreaterThan(0);
        const far: ConflictContent = { ...above, rect: { ...above.rect, y: title.y - GROUP_CLEAR - 20 } };
        expect(groupConflicts([g], [far])).toEqual([]);
    });
});

describe('strokeBands', () => {
    test('four bands inflated by CLEAR around the stroke', () => {
        const box: Rect = { x: 0, y: 0, width: 1000, height: 800 };
        const bands = strokeBands(box);
        expect(bands).toHaveLength(4);
        expect(bands[0]).toEqual({ x: -GROUP_CLEAR, y: -GROUP_CLEAR, width: 1000 + 2 * GROUP_CLEAR, height: GROUP_STROKE + 2 * GROUP_CLEAR });
        const interior: Rect = { x: GROUP_STROKE + GROUP_CLEAR, y: GROUP_STROKE + GROUP_CLEAR, width: 100, height: 100 };
        expect(bands.every((b) => !(interior.x < b.x + b.width && b.x < interior.x + 100 && interior.y < b.y + b.height && b.y < interior.y + 100))).toBe(true);
    });
});

describe('boundaryExtras', () => {
    test('no groups, no extras', () => {
        expect(extrasFor([], cellsOf([0, 0], [0, 1]))).toEqual(none);
    });
    test('one group, nothing around it, no extras', () => {
        expect(extrasFor([{ id: 'A', cells: cellsOf([0, 0], [1, 0]) }], [])).toEqual(none);
    });
    test('stacked groups: row gap grows by the title band and boxes stay clear (screenshot bug)', () => {
        const groups: SimGroup[] = [
            { id: 'A', cells: cellsOf([0, 0], [1, 0], [2, 0]) },
            { id: 'B', cells: cellsOf([0, 1], [1, 1]) },
        ];
        const bad = simulate(groups, [], none);
        expect(groupConflicts(bad.groups, bad.contents).length).toBeGreaterThan(0);

        const e = extrasFor(groups, []);
        const needed = 2 * EDGE + 2 * GROUP_CLEAR + titleHeightOf(TITLE_SIZE) + ROUTE_TOP;
        expect(at(e.rowExtra, 1)).toBe(Math.max(0, needed + LANE - (ROW - H)));
        expect(e.colExtra).toEqual([]);
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('side-by-side groups: column gap grows, no title height', () => {
        const groups: SimGroup[] = [
            { id: 'A', cells: cellsOf([0, 0], [0, 1]) },
            { id: 'B', cells: cellsOf([1, 0], [1, 1]) },
        ];
        const e = extrasFor(groups, []);
        expect(e.rowExtra).toEqual([]);
        expect(at(e.colExtra, 1)).toBe(2 * EDGE + 2 * GROUP_CLEAR + LANE - (COL - W));
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('group next to ungrouped content gets clearance on that edge only', () => {
        const groups: SimGroup[] = [{ id: 'A', cells: cellsOf([0, 0]) }];
        const ungrouped = cellsOf([1, 0]);
        const e = extrasFor(groups, ungrouped);
        expect(at(e.colExtra, 1)).toBe(EDGE + GROUP_CLEAR + LANE - (COL - W));
        const tight = boundaryExtras({ groups: groups.map(toBoundary), ungrouped, base: BASE, laneBand: 300 });
        expect(at(tight.colExtra, 1)).toBe(EDGE + GROUP_CLEAR + 300 - (COL - W));
        const ok = simulate(groups, ungrouped, e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('ungrouped content above a group: title band needed', () => {
        const groups: SimGroup[] = [{ id: 'B', cells: cellsOf([0, 1]) }];
        const ungrouped = cellsOf([0, 0]);
        const e = extrasFor(groups, ungrouped);
        expect(at(e.rowExtra, 1)).toBeGreaterThan(0);
        const ok = simulate(groups, ungrouped, e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('L-shape group (2 on top, 7 below) with a group underneath', () => {
        const top = cellsOf([0, 0], [1, 0]);
        const bottom = cellsOf(...[0, 1, 2, 3, 4, 5, 6].map((c): [number, number] => [c, 1]));
        const groups: SimGroup[] = [
            { id: 'P', cells: [...top, ...bottom] },
            { id: 'D', cells: cellsOf([0, 2], [1, 2]) },
        ];
        const e = extrasFor(groups, []);
        expect(at(e.rowExtra, 2)).toBeGreaterThan(0);
        expect(at(e.rowExtra, 1)).toBeUndefined();
        expect(e.colExtra).toEqual([]);
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('nested: parent with two children stacked inside, parent above another group', () => {
        const groups: SimGroup[] = [
            { id: 'Acc', cells: [] },
            { id: 'Pk', parentId: 'Acc', cells: cellsOf([0, 0], [1, 0]) },
            { id: 'Dev', parentId: 'Acc', cells: cellsOf([0, 1], [1, 1]) },
            { id: 'Other', cells: cellsOf([0, 2]) },
        ];
        const e = extrasFor(groups, []);
        const childTitle = titleHeightOf(defaultMetrics(1).titleSize);
        const childNeeded = 2 * EDGE + 2 * GROUP_CLEAR + childTitle + ROUTE_TOP;
        expect(at(e.rowExtra, 1)).toBe(Math.max(0, childNeeded + LANE - (ROW - H)));
        const parentNeeded = 2 * EDGE + 2 * GROUP_CLEAR + titleHeightOf(TITLE_SIZE) + ROUTE_TOP;
        expect(at(e.rowExtra, 2)).toBeGreaterThanOrEqual(Math.max(0, parentNeeded + LANE - (ROW - H)));
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
        expect(validateNesting(ok.groups)).toEqual([]);
    });
    test('three levels: grandchild stacked in a child, in a parent above another group', () => {
        const groups: SimGroup[] = [
            { id: 'Top', cells: [] },
            { id: 'Mid', parentId: 'Top', cells: cellsOf([0, 0]) },
            { id: 'Leaf', parentId: 'Mid', cells: cellsOf([0, 1], [1, 1]) },
            { id: 'Leaf2', parentId: 'Mid', cells: cellsOf([0, 2]) },
            { id: 'Other', cells: cellsOf([0, 3]) },
        ];
        const e = extrasFor(groups, []);
        expect(at(e.rowExtra, 1)).toBeGreaterThan(0);
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
        expect(validateNesting(ok.groups)).toEqual([]);
        const top = ok.groups.find((x) => x.id === 'Top') as ConflictGroup;
        const leaf = ok.groups.find((x) => x.id === 'Leaf') as ConflictGroup;
        expect(top.box.y).toBeLessThan(leaf.title.y);
    });
    test('a grandchild group deeper than its parent needs a taller entry gap only by its own title size', () => {
        const groups: SimGroup[] = [
            { id: 'Top', cells: cellsOf([0, 0]) },
            { id: 'Mid', parentId: 'Top', cells: cellsOf([0, 1]) },
            { id: 'Leaf', parentId: 'Mid', cells: cellsOf([0, 2]) },
        ];
        const e = extrasFor(groups, []);
        const need = GROUP_PAD + GROUP_STROKE + GROUP_CLEAR + titleHeightOf(defaultMetrics(2).titleSize) + ROUTE_TOP;
        expect(at(e.rowExtra, 2)).toBe(Math.max(0, need + LANE - (ROW - H)));
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
    });
    test('nested band: child entry directly under parent title row', () => {
        const groups: SimGroup[] = [
            { id: 'Acc', cells: cellsOf([0, 0]) },
            { id: 'Pk', parentId: 'Acc', cells: cellsOf([0, 1]) },
        ];
        const e = extrasFor(groups, []);
        const ok = simulate(groups, [], e);
        expect(groupConflicts(ok.groups, ok.contents)).toEqual([]);
        expect(validateNesting(ok.groups)).toEqual([]);
    });
});

describe('groupConflicts', () => {
    const box: Rect = { x: 0, y: 0, width: 1000, height: 800 };
    const group = (id: string, b: Rect, parentId?: string): ConflictGroup => ({ id, parentId, box: b, title: { x: b.x, y: b.y - 147, width: b.width, height: 115 } });
    const A = group('A', box);

    test('clean layout has no issues', () => {
        const inside: ConflictContent = { kind: 'screen', id: 's1', rect: { x: 200, y: 200, width: 100, height: 100 }, ownerGroupId: 'A' };
        expect(groupConflicts([A], [inside])).toEqual([]);
    });
    test('group-crosses-content: stroke through a route', () => {
        const route: ConflictContent = { kind: 'route', id: 'r1', rect: { x: 500, y: -10, width: 100, height: 28 } };
        expect(groupConflicts([A], [route]).map((i) => i.kind)).toContain('group-crosses-content');
    });
    test('group-crosses-label: stroke through an arrow label', () => {
        const label: ConflictContent = { kind: 'label', id: 'l1', rect: { x: 990, y: 300, width: 60, height: 20 } };
        const issues = groupConflicts([A], [label]);
        expect(issues).toEqual([{ kind: 'group-crosses-label', groupId: 'A', labelId: 'l1' }]);
    });
    test('title-overlaps: a label TITLE_LABEL_CLEAR above a title is fine, one closer is flagged', () => {
        const top = A.title.y;
        const clear: ConflictContent = { kind: 'label', id: 'l2', rect: { x: 400, y: top - TITLE_LABEL_CLEAR - 32, width: 200, height: 32 } };
        const close: ConflictContent = { kind: 'label', id: 'l3', rect: { x: 400, y: top - TITLE_LABEL_CLEAR - 31, width: 200, height: 32 } };
        expect(groupConflicts([A], [clear]).filter((i) => i.kind === 'title-overlaps')).toEqual([]);
        expect(groupConflicts([A], [close]).map((i) => i.kind)).toContain('title-overlaps');
    });
    test('title-overlaps: a screen keeps the full GROUP_CLEAR from a title', () => {
        const near: ConflictContent = { kind: 'route', id: 'r2', rect: { x: 400, y: A.title.y - GROUP_CLEAR - 27, width: 200, height: 28 } };
        expect(groupConflicts([A], [near]).map((i) => i.kind)).toContain('title-overlaps');
    });
    test('group-overlaps-group: partial overlap', () => {
        const B = group('B', { x: 800, y: 300, width: 1000, height: 800 });
        expect(groupConflicts([A, B], []).some((i) => i.kind === 'group-overlaps-group')).toBe(true);
    });
    test('full containment by the declared parent is fine', () => {
        const kid = group('K', { x: 100, y: 200, width: 400, height: 400 }, 'A');
        expect(groupConflicts([A, kid], []).filter((i) => i.kind === 'group-overlaps-group')).toEqual([]);
    });
    test('full containment without a parent link is an overlap', () => {
        const kid = group('K', { x: 100, y: 200, width: 400, height: 400 });
        expect(groupConflicts([A, kid], []).some((i) => i.kind === 'group-overlaps-group')).toBe(true);
    });
    test('a grandchild fully inside its grandparent through a child is fine, and its screens are not foreign to either', () => {
        const kid = group('K', { x: 100, y: 200, width: 600, height: 500 }, 'A');
        const grand = group('G', { x: 150, y: 250, width: 200, height: 200 }, 'K');
        const s: ConflictContent = { kind: 'screen', id: 's', rect: { x: 200, y: 300, width: 100, height: 100 }, ownerGroupId: 'G' };
        const issues = groupConflicts([A, kid, grand], [s]);
        expect(issues.filter((i) => i.kind === 'group-overlaps-group' || i.kind === 'group-encloses-foreign')).toEqual([]);
    });
    test('a grandchild sticking out of its grandparent is an overlap', () => {
        const kid = group('K', { x: 100, y: 200, width: 600, height: 500 }, 'A');
        const grand = group('G', { x: 900, y: 250, width: 400, height: 200 }, 'K');
        expect(groupConflicts([A, kid, grand], []).some((i) => i.kind === 'group-overlaps-group' && [i.groupId, i.otherId].includes('G') && [i.groupId, i.otherId].includes('A'))).toBe(true);
    });
    test('group-encloses-foreign: non-member screen inside the box', () => {
        const foreign: ConflictContent = { kind: 'screen', id: 'x', rect: { x: 300, y: 300, width: 100, height: 100 } };
        expect(groupConflicts([A], [foreign])).toEqual([{ kind: 'group-encloses-foreign', groupId: 'A', screenId: 'x' }]);
    });
    test('child member inside parent is not foreign', () => {
        const kid = group('K', { x: 100, y: 200, width: 400, height: 400 }, 'A');
        const s: ConflictContent = { kind: 'screen', id: 's', rect: { x: 200, y: 300, width: 100, height: 100 }, ownerGroupId: 'K' };
        expect(groupConflicts([A, kid], [s]).filter((i) => i.kind === 'group-encloses-foreign')).toEqual([]);
    });
    test('title-overlaps: title over another box stroke, a screen and another title', () => {
        const B = group('B', { x: 0, y: 900, width: 1000, height: 800 });
        const kinds = groupConflicts([A, B], []).filter((i) => i.kind === 'title-overlaps');
        expect(kinds.length).toBeGreaterThan(0);
        const screen: ConflictContent = { kind: 'screen', id: 's', rect: { x: 100, y: -140, width: 50, height: 50 }, ownerGroupId: 'Z' };
        expect(groupConflicts([A], [screen]).some((i) => i.kind === 'title-overlaps')).toBe(true);
    });
});

describe('validateNesting', () => {
    const g = (id: string, b: Rect, parentId?: string): ConflictGroup => ({ id, parentId, box: b, title: { x: b.x, y: b.y - 50, width: b.width, height: 40 } });
    const outer: Rect = { x: 0, y: 0, width: 1000, height: 800 };
    test('valid one level', () => {
        expect(validateNesting([g('P', outer), g('C', { x: 50, y: 50, width: 200, height: 200 }, 'P')])).toEqual([]);
    });
    test('any depth is valid while each child sits inside its parent', () => {
        const chain = [g('P', outer), g('C', { x: 50, y: 50, width: 400, height: 400 }, 'P'), g('G', { x: 60, y: 60, width: 100, height: 100 }, 'C'), g('H', { x: 70, y: 70, width: 50, height: 50 }, 'G')];
        expect(validateNesting(chain)).toEqual([]);
    });
    test('a grandchild outside its own parent is flagged', () => {
        const issues = validateNesting([g('P', outer), g('C', { x: 50, y: 50, width: 400, height: 400 }, 'P'), g('G', { x: 600, y: 60, width: 100, height: 100 }, 'C')]);
        expect(issues).toEqual([{ kind: 'child-outside-parent', groupId: 'G', parentId: 'C' }]);
    });
    test('a parent loop is reported on each group in it', () => {
        const issues = validateNesting([g('A', outer, 'B'), g('B', outer, 'A'), g('T', outer, 'A')]);
        expect(issues).toContainEqual({ kind: 'nesting-cycle', groupId: 'A' });
        expect(issues).toContainEqual({ kind: 'nesting-cycle', groupId: 'B' });
        expect(issues.filter((i) => i.kind === 'nesting-cycle' && i.groupId === 'T')).toEqual([]);
    });
    test('child outside parent', () => {
        const issues = validateNesting([g('P', outer), g('C', { x: 900, y: 50, width: 400, height: 400 }, 'P')]);
        expect(issues).toContainEqual({ kind: 'child-outside-parent', groupId: 'C', parentId: 'P' });
    });
    test('missing parent', () => {
        expect(validateNesting([g('C', outer, 'nope')])).toEqual([{ kind: 'parent-missing', groupId: 'C', parentId: 'nope' }]);
    });
});
