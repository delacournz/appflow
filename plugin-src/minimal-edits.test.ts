/**
 * Acceptance tests for AFMIN (minimal board edits), plan: ~/.claude/plans/AFMIN-minimal-board-edits.md.
 *
 * Every test drives the REAL handlers against the fake figma in test-utils (a settled board with an empty write log) and
 * asserts which nodes were written. The tests of a phase are skipped until that phase lands, so `bun test` stays green.
 *
 * To un-skip a phase: add it to LIVE below (or run once with `AFMIN_PHASES=P2,P3 bun test plugin-src/minimal-edits.test.ts`
 * to see it red before you start). Un-skipped, every test of the phase fails against today's code for the reason in its name.
 *
 * Fixture: A B C on the top row, D E F below; arrows A>B B>C A>D B>E D>E E>F C>F. Grouped variant: G1 = A B C,
 * G2 = D E, F on the board grid. Moves used: E one row down (uniform: a free cell below; grouped: its group's next row).
 */
import { afterEach, describe, expect, test } from 'bun:test';

import type { JsonObject, JsonValue } from '../shared/protocol';
import { loadScreens } from './board-ops';
import { connect, loadBoard, raiseArrows, rerouteBoards, rerouteFlow } from './flow';
import { createFlowGroup, refitGroups } from './flow-groups';
import { lintFlowLayout } from './flowlint';
import { compactBoard, insertColumns, moveScreen } from './gridtools';
import { rerouteFlowWithGroups } from './flow-groups';
import { sharedRunLength } from './route-avoid';
import { buildFixture, type ArrowFx, type Fixture, type ScreenKey, type Variant } from './test-utils/board-fixture';
import { drawnPoints } from './test-utils/figma-recorder';
import type { MainReply } from './types';

type Phase = 'P2' | 'P3' | 'P4' | 'P5';

/** Phases whose acceptance tests run. Add a phase here when it is implemented. */
const LIVE: readonly Phase[] = ['P2', 'P3', 'P4', 'P5'];

const live = (phase: Phase): boolean => LIVE.includes(phase) || (process.env.AFMIN_PHASES ?? '').split(',').includes(phase);
const accept = (phase: Phase, name: string, fn: () => Promise<void>): void => {
    (live(phase) ? test : test.skip)(`AFMIN-${phase}: ${name}`, fn);
};

let open: Fixture[] = [];
afterEach(() => {
    for (const f of open.reverse()) f.dispose();
    open = [];
});
const fixture = async (v: Variant): Promise<Fixture> => {
    const f = await buildFixture(v);
    open.push(f);
    return f;
};

const resultOf = (reply: MainReply): JsonObject => {
    if (!reply.ok) throw new Error(`handler failed: ${reply.error}`);
    return reply.result as JsonObject;
};
const objAt = (o: JsonObject, key: string): JsonObject => o[key] as JsonObject;
const idsAt = (o: JsonObject, key: string): string[] => ((o[key] ?? []) as JsonValue[]).map(String).sort();

/** E one row down: a free cell on the uniform board, the next row of its own group on the grouped one. */
const moveE = (f: Fixture): Promise<MainReply> => moveScreen({ id: f.screens.E.frameId, col: 1, row: f.variant === 'uniform' ? 2 : 1 });

const arrowsTouching = (f: Fixture, key: ScreenKey): ArrowFx[] => f.arrows.filter((a) => a.from === key || a.to === key);
const arrowsNotTouching = (f: Fixture, key: ScreenKey): ArrowFx[] => f.arrows.filter((a) => a.from !== key && a.to !== key);
const nodesOf = (f: Fixture, arrows: ArrowFx[]): string[] => arrows.flatMap((a) => f.arrowNodeIds(a));
const sorted = (xs: Iterable<string>): string[] => [...xs].sort();

describe.each(['uniform', 'grouped'] as const)('P2 skip writes for unchanged arrows (%s)', (variant) => {
    accept('P2', `${variant}: rerouteBoards on an unchanged board writes no node at all`, async () => {
        const f = await fixture(variant);
        await rerouteBoards([await loadBoard(f.boardId)]);
        expect(f.world.writes()).toEqual([]);
    });

    accept('P2', `${variant}: rerouteBoards reports changed ids and an unchanged count; rerouted equals the changed count`, async () => {
        const f = await fixture(variant);
        const reply = await rerouteBoards([await loadBoard(f.boardId)]);
        expect(reply.changed).toEqual([]);
        expect(reply.unchanged).toBe(7);
        expect(reply.rerouted).toBe(0);
    });

    accept('P2', `${variant}: moving one screen writes no arrow that does not touch it`, async () => {
        const f = await fixture(variant);
        const idle = nodesOf(f, arrowsNotTouching(f, 'E'));
        expect(idle.length).toBeGreaterThan(0);
        expect(resultOf(await moveE(f))).toBeDefined();
        f.world.expectUntouched(idle);
    });

    accept('P2', `${variant}: moving one screen leaves no arrow write that repeats a value the node already had`, async () => {
        const f = await fixture(variant);
        await moveE(f);
        expect(f.world.noopWrites().filter((w) => f.ownerOf(w.nodeId)?.kind === 'arrow')).toEqual([]);
    });

    accept('P2', `${variant}: the arrows rerouteBoards reports as changed are exactly the arrows written`, async () => {
        const f = await fixture(variant);
        const reroute = objAt(resultOf(await moveE(f)), 'reroute');
        expect(idsAt(reroute, 'changed')).toEqual(sorted(f.touched().arrows));
        expect(f.touched().arrows.length).toBeLessThan(7);
    });

    accept('P2', `${variant}: raiseArrows does not insertChild when the stacking is already right`, async () => {
        const f = await fixture(variant);
        raiseArrows(await loadBoard(f.boardId));
        expect(f.world.writes()).toEqual([]);
    });
});

describe('P3 sticky lanes', () => {
    accept('P3', 'connect lands in a lane no drawn arrow already uses', async () => {
        const f = await fixture('uniform');
        const drawn = f.arrows.map((a) => drawnPoints(f.world.node(a.vectorId)));
        const reply = resultOf(await connect({ from: f.screens.A.frameId, to: f.screens.E.frameId, label: 'Shortcut' }));
        const mine = reply.points as { x: number; y: number }[];
        for (const pts of drawn) expect(sharedRunLength(mine, pts)).toBe(0);
    });

    accept('P3', 'adding an arrow writes only the new arrow and the ids it reports as rippled', async () => {
        const f = await fixture('uniform');
        const existing = new Set(f.arrows.flatMap((a) => f.arrowNodeIds(a)));
        const reply = resultOf(await connect({ from: f.screens.A.frameId, to: f.screens.E.frameId, label: 'Shortcut' }));
        const rippled = idsAt(reply, 'rippled');
        const allowed = new Set([...rippled.flatMap((id) => (f.arrows.find((a) => a.groupId === id) ? f.arrowNodeIds(f.arrows.find((a) => a.groupId === id) as ArrowFx) : [])), ...f.world.createdIds(), String(reply.arrowGroupId)]);
        const strays = [...f.world.writtenIds()].filter((id) => existing.has(id) && !allowed.has(id));
        expect(strays).toEqual([]);
        f.world.expectUntouched(f.allScreenIds());
        expect(rippled.length).toBeLessThanOrEqual(2);
    });

    accept('P3', 'a plain reroute after connect changes nothing: connect and the board plan agree', async () => {
        const f = await fixture('uniform');
        await connect({ from: f.screens.A.frameId, to: f.screens.E.frameId, label: 'Shortcut' });
        f.world.reset();
        await rerouteBoards([await loadBoard(f.boardId)]);
        expect(f.world.writes({ effective: true })).toEqual([]);
    });

    accept('P3', 'arrows that stay valid keep their drawn route verbatim when a neighbour moves', async () => {
        const f = await fixture('grouped');
        const keep = arrowsNotTouching(f, 'E');
        const before = new Map(keep.map((a) => [a.key, JSON.stringify(f.world.node(a.vectorId).vectorNetwork)]));
        await moveE(f);
        for (const a of keep) expect(JSON.stringify(f.world.node(a.vectorId).vectorNetwork)).toBe(before.get(a.key) as string);
    });

    accept('P3', 'reroute_flow with full true still replans every arrow but rewrites a line only when it differs', async () => {
        const f = await fixture('uniform');
        const reply = resultOf(await rerouteFlow({ boardId: f.boardId, full: true }));
        expect(idsAt(reply, 'reroutedIds')).toEqual(sorted(f.arrows.map((a) => a.groupId)));
        f.world.expectUntouched(f.allScreenIds());
        expect(f.world.writes()).toEqual([]);
    });

    accept('P3', 'reroute_flow with full true repairs a line that was dragged off its route', async () => {
        const f = await fixture('uniform');
        const a = f.arrows[0] as (typeof f.arrows)[number];
        const before = JSON.stringify(f.world.node(a.vectorId).vectorNetwork);
        await f.world.node(a.vectorId).setVectorNetworkAsync({ vertices: [{ x: 0, y: 0 }, { x: 5, y: 5 }], segments: [{ start: 0, end: 1 }], regions: [] });
        await rerouteFlow({ boardId: f.boardId, full: true });
        expect(JSON.stringify(f.world.node(a.vectorId).vectorNetwork)).toBe(before);
    });
});

describe('P4 scoped refit, badges, heal', () => {
    accept('P4', 'uniform move_screen touches only the moved screen, its arrows and the board background', async () => {
        const f = await fixture('uniform');
        await moveE(f);
        const t = f.touched();
        expect(t.screens).toEqual(['E']);
        expect(sorted(t.arrows)).toEqual(sorted(arrowsTouching(f, 'E').map((a) => a.groupId)));
        expect(t.groups).toEqual([]);
        for (const k of ['A', 'B', 'C', 'D', 'F'] as const) f.world.expectUntouched(f.screenNodeIds(k));
    });

    accept('P4', 'grouped move_screen touches only the screen, its arrows and its own group box', async () => {
        const f = await fixture('grouped');
        const g1 = f.groupNodeIds('G1');
        await moveE(f);
        const t = f.touched();
        expect(t.screens).toEqual(['E']);
        expect(t.groups).toEqual(['G2']);
        expect(sorted(t.arrows)).toEqual(sorted(arrowsTouching(f, 'E').map((a) => a.groupId)));
        f.world.expectUntouched(g1);
        for (const k of ['A', 'B', 'C', 'D', 'F'] as const) f.world.expectUntouched(f.screenNodeIds(k));
    });

    accept('P4', 'create_flow_group does not rewrite the boxes of other groups', async () => {
        const f = await fixture('grouped');
        const others = [...f.groupNodeIds('G1'), ...f.groupNodeIds('G2')];
        const reply = await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId] });
        expect(reply.ok).toBe(true);
        f.world.expectUntouched(others);
        const idle = f.arrows.filter((a) => a.from !== 'F' && a.to !== 'F');
        f.world.expectUntouched(nodesOf(f, idle));
    });

    accept('P4', 'a stale screen the call is not about is reported, not rewritten', async () => {
        const f = await fixture('uniform');
        f.screen('D').x += 420;
        f.world.reset();
        const reply = resultOf(await moveScreen({ id: f.screens.A.frameId, col: 0, row: 2 }));
        f.world.expectUntouched(f.screenNodeIds('D'));
        const stale = (reply.stale as JsonObject[]).find((s) => s.id === f.screens.D.frameId);
        expect(stale?.fixed).toBe(false);
    });

    accept('P4', 'refitGroups with nothing dirty writes no box, badge, backup or screen meta', async () => {
        const f = await fixture('grouped');
        const board = await loadBoard(f.boardId);
        const { screens } = await loadScreens(board);
        const none = { dirty: { screens: new Set<string>(), arrows: new Set<string>(), groups: new Set<string>() } } as Parameters<typeof refitGroups>[2];
        await refitGroups(board, screens, none);
        expect(f.world.writes()).toEqual([]);
    });

    accept('P4', 'the board background grows with a move and does not shrink when the screen comes back', async () => {
        const f = await fixture('uniform');
        const bg = f.world.node(f.boardId);
        await moveE(f);
        const grown = bg.height;
        f.world.reset();
        await moveScreen({ id: f.screens.E.frameId, col: 1, row: 1 });
        expect(bg.height).toBe(grown);
        expect(f.touched().boardResized).toBe(false);
    });

    accept('P4', `moving one screen leaves no write at all that repeats a value the node already had`, async () => {
        const f = await fixture('grouped');
        await moveE(f);
        expect(f.world.noopWrites()).toEqual([]);
    });

    accept('P4', 'plugin data is only written when its JSON differs', async () => {
        const f = await fixture('grouped');
        await moveE(f);
        expect(f.world.noopWrites().filter((w) => w.op === 'pluginData')).toEqual([]);
    });
});

describe('P5 touched report and scope flags', () => {
    const touchedOf = (reply: JsonObject): { screens: string[]; arrows: string[]; groups: string[]; boardResized: boolean; rippled: string[] } => {
        expect(reply.touched, 'the reply has no touched summary').toBeDefined();
        const t = objAt(reply, 'touched');
        return { screens: idsAt(t, 'screens'), arrows: idsAt(t, 'arrows'), groups: idsAt(t, 'groups'), boardResized: t.boardResized as boolean, rippled: idsAt(t, 'rippled') };
    };

    accept('P5', 'move_screen replies with the screens, arrows and groups it actually wrote', async () => {
        const f = await fixture('grouped');
        const reply = touchedOf(resultOf(await moveE(f)));
        const t = f.touched();
        expect(reply.screens).toEqual(sorted(t.screens.map((k) => f.screens[k].frameId)));
        expect(reply.arrows).toEqual(sorted(t.arrows));
        expect(reply.groups).toEqual(sorted(t.groups.map((k) => f.groups.find((g) => g.key === k)?.rectId as string)));
        expect(reply.boardResized).toBe(t.boardResized);
    });

    accept('P5', 'connect and create_flow_group replies carry touched', async () => {
        const f = await fixture('grouped');
        const made = touchedOf(resultOf(await connect({ from: f.screens.A.frameId, to: f.screens.E.frameId, label: 'Shortcut' })));
        expect(made.arrows).toContain(String(f.world.createdIds().map((id) => f.world.node(id)).find((n) => n.type === 'GROUP' && n.name.startsWith('Flow ·'))?.id));
        const grouped = touchedOf(resultOf(await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId] })));
        expect(grouped.screens).toContain(f.screens.F.frameId);
    });

    accept('P5', 'reroute_flow is diff-only by default: untouched on an unchanged board, only the drifted arrows after a hand move', async () => {
        const f = await fixture('uniform');
        const none = resultOf(await rerouteFlow({ boardId: f.boardId }));
        expect(f.world.writes()).toEqual([]);
        expect(touchedOf(none).arrows).toEqual([]);
        f.screen('E').y += 300;
        f.world.reset();
        await rerouteFlow({ boardId: f.boardId });
        expect(sorted(f.touched().arrows)).toEqual(sorted(arrowsTouching(f, 'E').map((a) => a.groupId)));
    });

    accept('P5', 'reroute_flow full true reports every arrow as replanned on an unchanged board, and writes none', async () => {
        const f = await fixture('uniform');
        const reply = resultOf(await rerouteFlow({ boardId: f.boardId, full: true }));
        expect(sorted(touchedOf(reply).arrows)).toEqual(sorted(f.arrows.map((a) => a.groupId)));
        expect(f.touched().arrows).toEqual([]);
    });

    accept('P5', 'dryRun on move_screen writes nothing and predicts what the real call touches', async () => {
        const dry = await fixture('uniform');
        const predicted = touchedOf(resultOf(await moveScreen({ id: dry.screens.E.frameId, col: 1, row: 2, dryRun: true })));
        expect(dry.world.writes()).toEqual([]);
        const real = await fixture('uniform');
        const actual = touchedOf(resultOf(await moveE(real)));
        expect(predicted.screens.length).toBe(actual.screens.length);
        expect(predicted.arrows.length).toBe(actual.arrows.length);
        expect(predicted.boardResized).toBe(actual.boardResized);
    });

    accept('P5', 'lint_flow_layout with ids reports only around them, adds the global error count and writes nothing', async () => {
        const f = await fixture('uniform');
        const reply = resultOf(await lintFlowLayout({ ids: [f.screens.E.frameId] }));
        f.world.expectUntouched([...f.allScreenIds(), ...nodesOf(f, f.arrows)]);
        expect(typeof reply.globalErrorCount).toBe('number');
        const scoped = new Set([f.screens.E.frameId, ...arrowsTouching(f, 'E').flatMap((a) => [a.groupId, a.vectorId])]);
        for (const issue of (reply.issues as JsonObject[]).concat(reply.layoutIssues as JsonObject[])) expect(scoped.has(String(issue.id ?? issue.arrowId ?? issue.arrowGroupId ?? issue.screenId))).toBe(true);
    });
    accept('P5', 'dryRun on insert_columns, compact_board and create_flow_group writes nothing and reports touched', async () => {
        for (const variant of ['uniform', 'grouped'] as const) {
            const f = await fixture(variant);
            const inserted = touchedOf(resultOf(await insertColumns({ boardId: f.boardId, after: 0, count: 1, dryRun: true })));
            expect(inserted.screens.length).toBeGreaterThan(0);
            const compacted = touchedOf(resultOf(await compactBoard({ boardId: f.boardId, dryRun: true })));
            expect(compacted.rippled).toEqual([]);
            const created = touchedOf(resultOf(await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId], dryRun: true })));
            expect(created.screens).toContain(f.screens.F.frameId);
            expect(f.world.writes()).toEqual([]);
        }
    });

    accept('P5', 'insert_columns replies with the screens it shifted and the arrows it redrew', async () => {
        const f = await fixture('uniform');
        const dry = touchedOf(resultOf(await insertColumns({ boardId: f.boardId, after: 0, count: 1, dryRun: true })));
        const real = touchedOf(resultOf(await insertColumns({ boardId: f.boardId, after: 0, count: 1 })));
        expect(real.screens).toEqual(dry.screens);
        expect(real.screens).toEqual(sorted(f.touched().screens.map((k) => f.screens[k].frameId)));
        expect(real.screens).not.toContain(f.screens.A.frameId);
    });

    accept('P5', 'reroute_flow on a grouped board is diff-only by default and reports touched; full true repaints every arrow', async () => {
        const f = await fixture('grouped');
        const none = touchedOf(resultOf(await rerouteFlowWithGroups({ boardId: f.boardId })));
        expect(none.arrows).toEqual([]);
        expect(f.world.writes({ effective: true })).toEqual([]);
        f.world.reset();
        const full = touchedOf(resultOf(await rerouteFlowWithGroups({ boardId: f.boardId, full: true })));
        expect(full.arrows).toEqual(sorted(f.arrows.map((a) => a.groupId)));
    });

    accept('P5', 'a group box that grows over an arrow nobody asked about re-plans that arrow (group tools plan every arrow)', async () => {
        const f = await fixture('grouped');
        const idle = f.arrowFx('A', 'B');
        const net = f.world.node(idle.vectorId);
        const fr = f.screen('F');
        net.x = fr.x - 60;
        net.y = fr.y - 300;
        net.vectorNetwork = {
            vertices: [
                { x: 0, y: 0, strokeCap: 'NONE', strokeJoin: 'MITER', cornerRadius: 20 },
                { x: 0, y: 600, strokeCap: 'ARROW_LINES', strokeJoin: 'MITER', cornerRadius: 20 },
            ],
            segments: [{ start: 0, end: 1 }],
            regions: [],
        };
        f.world.reset();
        const reply = touchedOf(resultOf(await createFlowGroup({ name: 'Receipt', screenIds: [f.screens.F.frameId], allowPush: true })));
        expect(reply.arrows).toContain(idle.groupId);
        const points = drawnPoints(f.world.node(idle.vectorId));
        expect(points.every((p) => Math.abs(p.x - (fr.x - 60)) > 1 || p.y < fr.y - 400 || p.y > fr.y + 800)).toBe(true);
    });
});
