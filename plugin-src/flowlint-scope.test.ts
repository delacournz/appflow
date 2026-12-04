import { afterEach, describe, expect, test } from 'bun:test';

import type { JsonObject } from '../shared/protocol';
import { lintFlowLayout } from './flowlint';
import { buildFixture, type Fixture, type Variant } from './test-utils/board-fixture';
import type { MainReply } from './types';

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
    if (!reply.ok) throw new Error(String((reply as { error?: unknown }).error));
    return reply.result as JsonObject;
};
const lint = async (args: JsonObject): Promise<JsonObject> => resultOf(await lintFlowLayout(args));

describe('lint_flow_layout scope resolution (AFMIN-F4)', () => {
    for (const variant of ['uniform', 'grouped'] as const) {
        test(`${variant}: a board background resolves to its arrows, screens and groups`, async () => {
            const f = await fixture(variant);
            const page = await lint({});
            const board = await lint({ nodeId: f.boardId });
            expect(board.checked).toBe(f.arrows.length);
            expect(board.checked).toBe(page.checked);
            expect(board.screensChecked).toBe(6);
            expect(board.globalErrorCount).toBe(page.globalErrorCount);
            expect(board.passed).toBe(page.passed);
            expect(board.resolvedFrom).toBe(f.boardId);
            expect(board.scopeError).toBeUndefined();
        });

        test(`${variant}: a screen, an arrows container and an arrow vector resolve to the same board`, async () => {
            const f = await fixture(variant);
            const a = f.arrows[0];
            if (!a) throw new Error('fixture has no arrows');
            for (const nodeId of [f.screens.C.frameId, f.arrowsId, a.groupId, a.vectorId]) {
                const r = await lint({ nodeId });
                expect(r.checked).toBe(f.arrows.length);
                expect(r.boards).toEqual([f.boardId]);
            }
        });
    }

    test('the page lints the same arrows as before', async () => {
        const f = await fixture('uniform');
        const r = await lint({ nodeId: f.world.page.id });
        expect(r.checked).toBe(f.arrows.length);
        expect(r.passed).toBe(true);
    });

    test('a hand-broken arrow on the board is reported when linting the background', async () => {
        const f = await fixture('uniform');
        f.screen('B').x -= 3 * 700;
        const r = await lint({ nodeId: f.boardId });
        expect(r.checked).toBe(f.arrows.length);
        expect(r.screensChecked).toBe(6);
        expect(r.globalErrorCount).toBe((await lint({})).globalErrorCount);
    });

    test('ids scoping still narrows issues but keeps the board-wide globalErrorCount', async () => {
        const f = await fixture('uniform');
        const r = await lint({ nodeId: f.boardId, ids: [f.screens.E.frameId] });
        expect(r.scopedTo).toEqual([f.screens.E.frameId]);
        expect(typeof r.globalErrorCount).toBe('number');
    });

    test('an empty unrelated frame never passes: scopeError says what to pass instead', async () => {
        const f = await fixture('uniform');
        const empty = f.world.create('FRAME', { name: 'Empty', x: 9000, y: 9000, width: 100, height: 100 });
        const r = await lint({ nodeId: empty.id });
        expect(r.checked).toBe(0);
        expect(r.passed).toBe(false);
        expect(String(r.scopeError)).toContain('adopted board');
    });
});
