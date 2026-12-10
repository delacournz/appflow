import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens, resizeBoard } from './board-ops';
import { loadBoard, rerouteBoards } from './flow';
import { refitGroups, rerouteFlowWithGroups } from './flow-groups';
import { ARROW_KEY, FLOW_NAMESPACE, parseArrowMeta } from './flowmeta';
import { moveGroup } from './move-group';
import { screensCrossed } from './route-avoid';
import { buildBig, type Big } from './test-utils/big-board';
import { drawnPoints } from './test-utils/figma-recorder';

/** Dropping a group onto a line that belongs to other groups must redraw that line around the group's screens. */
let open: Big | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

describe('move_group redraws the arrows it lands on', () => {
    test('an arrow between two other groups is routed around the moved group', async () => {
        const big = buildBig({ pitchX: 3100, pitchY: 3900 });
        open = big;
        await rerouteBoards([await loadBoard(big.boardId)], null, { force: true });
        const board = await loadBoard(big.boardId);
        const { screens } = await loadScreens(board, { full: true });
        const fit = await refitGroups(board, screens);
        await resizeBoard(board, screens, false, fit.extent);
        for (let i = 0; i < 3; i++) await rerouteFlowWithGroups({ boardId: big.boardId, full: true });

        const rect = (id: string) => {
            const n = big.world.node(id);
            return { x: n.absoluteTransform[0][2], y: n.absoluteTransform[1][2], width: n.width, height: n.height };
        };
        const longest = big.arrowIds
            .map((id) => {
                const meta = parseArrowMeta(big.world.node(id).getSharedPluginData(FLOW_NAMESPACE, ARROW_KEY))!;
                return { id, meta, pts: drawnPoints(big.world.node(meta.vectorId)) };
            })
            .filter((a) => a.pts.length >= 3)
            .sort((a, b) => Math.abs((b.pts[b.pts.length - 1]!.x - b.pts[0]!.x)) - Math.abs(a.pts[a.pts.length - 1]!.x - a.pts[0]!.x))[0]!;
        const owner = (screenId: string) => big.groupScreens.findIndex((g) => g.includes(screenId));
        const mover = big.groupScreens.findIndex((_, gi) => gi !== owner(longest.meta.from) && gi !== owner(longest.meta.to) && gi < 5);
        const run = longest.pts.slice(1).find((p, i) => p.x !== longest.pts[i]!.x && p.y === longest.pts[i]!.y && Math.abs(p.x - longest.pts[i]!.x) > 600);
        expect(run).toBeDefined();
        const at = { x: (run!.x + longest.pts[longest.pts.indexOf(run!) - 1]!.x) / 2, y: run!.y };
        const first = rect(big.groupScreens[mover]![0]!);
        const reply = await moveGroup({ groupId: big.groupRectIds[mover]!, dx: at.x - first.x, dy: at.y - first.y - 100, allowOverlap: true });
        expect(reply.ok).toBe(true);

        const moved = big.groupScreens[mover]!.map(rect);
        const after = drawnPoints(big.world.node(longest.meta.vectorId));
        expect(screensCrossed(after, moved, [])).toBe(0);
    }, 60000);
});
