import { afterEach, describe, expect, test } from 'bun:test';

import { loadScreens, resizeBoard } from './board-ops';
import { loadBoard, rerouteBoards } from './flow';
import { refitGroups, rerouteFlowWithGroups } from './flow-groups';
import { ARROW_KEY, FLOW_NAMESPACE, parseArrowMeta } from './flowmeta';
import { screensCrossed } from './route-avoid';
import { drawnPoints } from './test-utils/figma-recorder';
import { buildBig, type Big } from './test-utils/big-board';

/** A drawn arrow never runs through a screen that is not one of its two ends, whatever the groups around it do. */
let open: Big | null = null;
afterEach(() => {
    open?.dispose();
    open = null;
});

async function settle(big: Big): Promise<void> {
    await rerouteBoards([await loadBoard(big.boardId)], null, { force: true });
    const board = await loadBoard(big.boardId);
    const { screens } = await loadScreens(board, { full: true });
    const fit = await refitGroups(board, screens);
    await resizeBoard(board, screens, false, fit.extent);
    for (let i = 0; i < 3; i++) await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
}

/** Arrows whose drawn line crosses a screen other than its ends. */
function crossing(big: Big): string[] {
    const rect = (id: string) => {
        const n = big.world.node(id);
        return { x: n.absoluteTransform[0][2], y: n.absoluteTransform[1][2], width: n.width, height: n.height };
    };
    const all = big.screenIds.map(rect);
    return big.arrowIds.filter((id) => {
        const g = big.world.node(id);
        const meta = parseArrowMeta(g.getSharedPluginData(FLOW_NAMESPACE, ARROW_KEY));
        if (!meta) return false;
        return screensCrossed(drawnPoints(big.world.node(meta.vectorId)), all, [rect(meta.from), rect(meta.to)]) > 0;
    });
}

describe('no drawn arrow crosses a screen', () => {
    test('on a settled board with long links back to the left', async () => {
        const big = buildBig({ pitchX: 3100, pitchY: 3900, backLinks: true });
        open = big;
        await settle(big);
        expect(crossing(big)).toEqual([]);
    }, 60000);

    test('after a group is dragged out of the board and the board is rerouted in full', async () => {
        const big = buildBig({ pitchX: 3100, pitchY: 3900, backLinks: true });
        open = big;
        await settle(big);
        for (const id of big.groupScreens[10] as string[]) {
            const f = big.world.node(id);
            f.x += 40000;
        }
        await rerouteFlowWithGroups({ boardId: big.boardId, full: true });
        if (process.env.DBG) {
            for (const id of crossing(big)) {
                const meta = parseArrowMeta(big.world.node(id).getSharedPluginData(FLOW_NAMESPACE, ARROW_KEY))!;
                const nn = (i: string) => { const n = big.world.node(i); return [n.absoluteTransform[0][2], n.absoluteTransform[1][2], n.width, n.height]; };
                console.log(id, meta.from, nn(meta.from), meta.to, nn(meta.to), JSON.stringify(drawnPoints(big.world.node(meta.vectorId))));
            }
        }
        expect(crossing(big)).toEqual([]);
    }, 60000);
});
