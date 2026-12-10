import { afterEach, expect, test } from 'bun:test';

import type { JsonObject } from '../shared/protocol';
import { rectOf } from './flow';
import { moveScreen } from './gridtools';
import { buildFixture, type Fixture } from './test-utils/board-fixture';

let open: Fixture[] = [];
afterEach(() => {
    for (const f of open.reverse()) f.dispose();
    open = [];
});

const boxes = (f: Fixture): Record<string, string> => Object.fromEntries(f.groups.map((g) => { const r = rectOf(f.world.node(g.rectId) as never); return [g.key, `${r.x},${r.y},${r.width},${r.height}`]; }));
const resultOf = (r: { ok: boolean; result?: unknown; error?: string }): JsonObject => {
    if (!r.ok) throw new Error(r.error);
    return r.result as JsonObject;
};

test('moving a screen into a free cell inside a sibling group pushes no group', async () => {
    const f = await buildFixture('grouped');
    open.push(f);
    const g2 = f.groups.find((g) => g.key === 'G2');
    const g1 = f.groups.find((g) => g.key === 'G1');
    if (!g1 || !g2) throw new Error('fixture groups');
    resultOf(await moveScreen({ id: f.screens.E.frameId, col: 2, row: 0 }));
    const before = boxes(f);
    const screensBefore = Object.fromEntries(f.allScreenIds().map((id) => [id, `${f.world.node(id).x},${f.world.node(id).y}`]));
    const reply = resultOf(await moveScreen({ id: f.screens.B.frameId, col: 1, row: 0, group: g2.rectId }));
    expect((reply.touched as JsonObject).pushed).toEqual([]);
    expect(Number((boxes(f).G2 as string).split(',')[1])).toBeLessThanOrEqual(Number((before.G2 as string).split(',')[1]));
    for (const id of f.allScreenIds()) {
        if (id === f.screens.B.frameId) continue;
        expect(`${f.world.node(id).x},${f.world.node(id).y}`).toBe(screensBefore[id] as string);
    }
});
