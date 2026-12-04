import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens } from '../board-ops';
import { loadBoard, listArrows, rerouteBoards } from '../flow';
import { refitGroups } from '../flow-groups';
import { moveScreen } from '../gridtools';
import { ARROW_KEY, BOARD_KEY, FLOW_NAMESPACE, GROUP_KEY, SCREEN_KEY, parseArrowMeta, parseBoardMeta, parseGroupMeta, parseScreenMeta } from '../flowmeta';
import { buildFixture, type Fixture, type Variant } from './board-fixture';
import { drawnPoints } from './figma-recorder';

let open: Fixture | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

const build = async (v: Variant): Promise<Fixture> => {
    open = await buildFixture(v);
    return open;
};

describe.each(['uniform', 'grouped'] as const)('%s fixture', (variant) => {
    test('has 6 screens, 7 arrows, and 2 flow groups when grouped, all with parseable plugin data', async () => {
        const f = await build(variant);
        const w = f.world;
        expect(Object.keys(f.screens)).toHaveLength(6);
        expect(f.arrows).toHaveLength(7);
        expect(f.groups).toHaveLength(variant === 'grouped' ? 2 : 0);
        expect(parseBoardMeta(w.node(f.boardId).getSharedPluginData(FLOW_NAMESPACE, BOARD_KEY))?.spacing).toBe(variant);
        for (const s of Object.values(f.screens)) expect(parseScreenMeta(w.node(s.frameId).getSharedPluginData(FLOW_NAMESPACE, SCREEN_KEY))?.boardId).toBe(f.boardId);
        for (const a of f.arrows) expect(parseArrowMeta(w.node(a.groupId).getSharedPluginData(FLOW_NAMESPACE, ARROW_KEY))?.vectorId).toBe(a.vectorId);
        for (const g of f.groups) expect(parseGroupMeta(w.node(g.rectId).getSharedPluginData(FLOW_NAMESPACE, GROUP_KEY))?.screenIds).toHaveLength(g.members.length);
    });

    test('starts settled with an empty write log, no stale screens and every arrow drawn left to right or downwards', async () => {
        const f = await build(variant);
        expect(f.world.log).toEqual([]);
        const board = await loadBoard(f.boardId);
        const { stale } = await loadScreens(board);
        expect(stale).toEqual([]);
        expect(listArrows(board)).toHaveLength(7);
        for (const a of f.arrows) {
            const pts = drawnPoints(f.world.node(a.vectorId));
            expect(pts.length).toBeGreaterThanOrEqual(2);
            for (const [i, p] of pts.slice(1).entries()) {
                const prev = pts[i] as { x: number; y: number };
                expect(p.x).toBeGreaterThanOrEqual(prev.x - 0.5);
                expect(p.y).toBeGreaterThanOrEqual(prev.y - 0.5);
            }
        }
    });

    test('the real rerouteBoards runs on the fake and writes nothing when every arrow is already drawn', async () => {
        const f = await build(variant);
        const board = await loadBoard(f.boardId);
        const reply = await rerouteBoards([board]);
        expect(reply.rerouted).toBe(0);
        expect(reply.unchanged).toBe(7);
        expect(reply.errors).toEqual([]);
        expect(f.world.writes()).toEqual([]);
    });

    test('the real rerouteBoards with force redraws every arrow', async () => {
        const f = await build(variant);
        const reply = await rerouteBoards([await loadBoard(f.boardId)], null, { force: true });
        expect(reply.rerouted).toBe(7);
        expect(reply.unchanged).toBe(0);
        const owners = [...f.world.writtenIds()].map((id) => f.ownerOf(id)?.kind);
        expect(new Set(owners)).toEqual(new Set(['arrow']));
        expect(f.world.writes({ effective: true })).toEqual([]);
    });

    test('the real moveScreen runs on the fake: the screen moves and its arrows are redrawn', async () => {
        const f = await build(variant);
        const before = f.screen('E').absoluteTransform[1][2];
        const reply = await moveScreen({ id: f.screens.E.frameId, col: 1, row: variant === 'uniform' ? 2 : 1 });
        expect(reply.ok).toBe(true);
        expect(f.screen('E').absoluteTransform[1][2]).toBeGreaterThan(before);
        const t = f.touched();
        expect(t.screens).toEqual(['E']);
        expect(t.arrows.length).toBeGreaterThanOrEqual(3);
    });
});

describe('grouped fixture', () => {
    test('the real refitGroups paints boxes around each group and records writes to them', async () => {
        const f = await build('grouped');
        const board = await loadBoard(f.boardId);
        const { screens } = await loadScreens(board);
        const fit = await refitGroups(board, screens);
        expect(fit.active).toBe(true);
        expect(fit.boxes.map((b) => b.id).sort()).toEqual(f.groups.map((g) => g.rectId).sort());
        expect([...fit.painted].sort()).toEqual(f.groups.map((g) => g.rectId).sort());
        expect(f.touched().groups).toEqual([]);
    });
});
