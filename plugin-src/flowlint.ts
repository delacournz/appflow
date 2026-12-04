import type { JsonObject } from '../shared/protocol';
import { listArrows, loadBoard, readMeta } from './flow';
import { BOARD_KEY, parseBoardMeta } from './flowmeta';
import { boardLayoutLint } from './layout-lint';
import { isScene, requireNode, walk } from './nodes';
import { type Handler, num, ok, str } from './types';

/** Flow arrows must read left to right: right, down or up, never left. */

export type Pt = { x: number; y: number };
type Vertex = { x: number; y: number; strokeCap?: string };
type Segment = { start: number; end: number };
export type Heading = 'right' | 'left' | 'up' | 'down';
export type ArrowIssue = 'points-left' | 'runs-left';

const isHead = (v: Vertex) => typeof v.strokeCap === 'string' && v.strokeCap.startsWith('ARROW');

/**
 * The vertices of a single-line arrow, ordered from the tail to the arrowhead. Walks back from the arrowhead, so
 * parts not joined to the line (direction chevrons) are ignored. `null` when the vector has no single arrowhead or branches.
 */
export function orderPath(vertices: readonly Vertex[], segments: readonly Segment[]): Pt[] | null {
    const heads = vertices.map((v, i) => (isHead(v) ? i : -1)).filter((i) => i >= 0);
    if (heads.length !== 1) return null;
    const links = vertices.map(() => [] as number[]);
    for (const s of segments) {
        links[s.start]?.push(s.end);
        links[s.end]?.push(s.start);
    }
    if (links.some((l) => l.length > 2)) return null;
    const head = heads[0] as number;
    if (links[head]?.length !== 1) return null;
    const order = [head];
    let prev = -1;
    let at = head;
    for (;;) {
        const next = (links[at] ?? []).find((n) => n !== prev);
        if (next === undefined) break;
        if (order.length > vertices.length) return null;
        prev = at;
        at = next;
        order.push(at);
    }
    return order.reverse().map((i) => {
        const v = vertices[i] as Vertex;
        return { x: v.x, y: v.y };
    });
}

/**
 * Where the arrowhead points, and whether any part of the path travels left. One leftward run is allowed: the run along
 * a row gap in the bottom-exit detour (`routeViaGap`): the path first drops from the source's bottom, the ONLY leftward
 * segment is the second one, and the head points right (left-edge entry) or down (top entry).
 */
export function classifyArrow(points: readonly Pt[], tolerance = 1): { heading: Heading; issues: ArrowIssue[] } {
    const a = points[points.length - 2] as Pt;
    const b = points[points.length - 1] as Pt;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const heading: Heading = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    const issues: ArrowIssue[] = [];
    const leftward = points.slice(1).flatMap((p, i) => (p.x - (points[i] as Pt).x < -tolerance ? [i] : []));
    const p0 = points[0] as Pt;
    const p1 = points[1] as Pt;
    const gapRun = leftward.length === 1 && leftward[0] === 1 && Math.abs(p1.x - p0.x) <= tolerance && p1.y - p0.y > tolerance && (heading === 'right' || heading === 'down');
    if (heading === 'left' && dx < -tolerance) issues.push('points-left');
    else if (leftward.length && !gapRun) issues.push('runs-left');
    return { heading, issues };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '').map((x) => x.replace('-', ':')) : []);

/**
 * The ids a scoped lint reports on: the given screens and arrows, plus every arrow with an end on a given screen (its group, line,
 * dot and label). A layout issue is in scope when any id it names is in this set.
 */
async function scopeOf(boardNodes: readonly BaseNode[], ids: readonly string[]): Promise<Set<string>> {
    const scope = new Set(ids);
    for (const node of boardNodes) {
        for (const a of listArrows(await loadBoard(node.id))) {
            const mine = [a.group.id, a.meta.vectorId, a.meta.dotId, a.meta.labelId];
            if (ids.includes(a.meta.from) || ids.includes(a.meta.to) || mine.some((id) => ids.includes(id))) for (const id of mine) scope.add(id);
        }
    }
    return scope;
}

const inScope = (issue: JsonObject, scope: Set<string>): boolean => Object.entries(issue).some(([k, v]) => k !== 'boardId' && typeof v === 'string' && scope.has(v));

/**
 * Reports every arrow vector under a node (or the current page) that points or runs left, plus the board layout checks. With `ids`
 * (screen or arrow ids) only the issues that name one of them, or an arrow ending on one, are returned; `globalErrorCount` is the
 * number of errors on the whole page either way, so a scoped call still shows whether anything is broken elsewhere. Read-only.
 */
export const lintFlowLayout: Handler = async (args: JsonObject) => {
    const id = str(args, 'nodeId');
    const root = id ? await requireNode(id) : figma.currentPage;
    const tolerance = num(args, 'tolerance') ?? 1;
    const wanted = strings(args.ids);
    const issues: JsonObject[] = [];
    let checked = 0;
    const boardMetas = ('children' in root ? [root, ...root.children] : [root]).flatMap((n) => readMeta(n, BOARD_KEY, parseBoardMeta) ?? []);
    const maxLeftHop = Math.max(0, ...boardMetas.map((m) => m.colWidth - m.screenW));
    for (const n of walk(root, 100_000)) {
        if (n.type !== 'VECTOR' || !isScene(n)) continue;
        const net = n.vectorNetwork;
        const local = orderPath(net.vertices, net.segments);
        if (!local) continue;
        checked++;
        const [[a, b, tx], [c, d, ty]] = n.absoluteTransform;
        const abs = local.map((p) => ({ x: Math.round(a * p.x + b * p.y + tx), y: Math.round(c * p.x + d * p.y + ty) }));
        const result = classifyArrow(abs, tolerance);
        if (result.issues.length) {
            issues.push({ id: n.id, name: n.name, heading: result.heading, issues: result.issues, from: abs[0] as Pt, to: abs[abs.length - 1] as Pt });
        }
    }
    const layoutIssues: JsonObject[] = [];
    const counts: Record<string, number> = {};
    const boardNodes = 'children' in root ? [root, ...root.children].filter((n) => readMeta(n, BOARD_KEY, parseBoardMeta)) : [];
    for (const n of boardNodes) {
        const r = await boardLayoutLint(await loadBoard(n.id));
        if (!r) continue;
        layoutIssues.push(...r.issues.map((i) => ({ boardId: r.boardId, ...i })));
        for (const [k, v] of Object.entries(r.counts)) counts[k] = (counts[k] ?? 0) + v;
    }
    const globalErrorCount = issues.length + layoutIssues.filter((i) => i.severity !== 'info').length;
    let scope: Set<string> | null = null;
    if (wanted.length) {
        scope = await scopeOf(boardNodes, wanted);
        const keep = scope;
        const inside = issues.filter((i) => keep.has(String(i.id)));
        const insideLayout = layoutIssues.filter((i) => inScope(i, keep));
        issues.splice(0, issues.length, ...inside);
        layoutIssues.splice(0, layoutIssues.length, ...insideLayout);
        for (const k of Object.keys(counts)) delete counts[k];
        for (const i of insideLayout) counts[String(i.kind)] = (counts[String(i.kind)] ?? 0) + 1;
    }
    return ok({
        checked,
        ...(scope ? { scopedTo: wanted } : {}),
        globalErrorCount,
        passed: issues.length === 0 && layoutIssues.every((i) => i.severity === 'info'),
        issues,
        layoutIssues,
        counts,
        fix: layoutIssues.some((i) => i.severity !== 'info')
            ? 'Run reroute_flow or move_screen so refit redraws the boxes; never hand-move a group box. Arrow lines may cross only the boxes of groups that hold their source or target.'
            : issues.length
            ? 'Move the target screen right of (or directly below/above) its source, then redraw the arrow so every segment moves right, down or up.'
            : null,
    });
};
