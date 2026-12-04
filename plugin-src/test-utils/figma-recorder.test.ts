import { afterEach, describe, expect, test } from 'bun:test';

import { createWorld, drawnPoints, type FakeNode, type World } from './figma-recorder';

let restore: (() => void) | null = null;
afterEach(() => {
    restore?.();
    restore = null;
});

const frameIn = (w: World, name: string, x = 0, y = 0, parent?: FakeNode): FakeNode => w.create('FRAME', { name, x, y, width: 100, height: 50 }, parent);

describe('writes are recorded', () => {
    test('setters log prev, value and whether the value changed', () => {
        const w = createWorld();
        const n = frameIn(w, 'a', 10, 20);
        w.reset();
        n.x = 15;
        n.x = 15;
        n.locked = true;
        expect(w.writesTo(n.id).map((r) => [r.op, 'prop' in r ? r.prop : '', r.changed])).toEqual([
            ['set', 'x', true],
            ['set', 'x', false],
            ['set', 'locked', true],
        ]);
        expect(w.writesTo(n.id)[0]).toMatchObject({ prev: 10, value: 15 });
    });

    test('resize, plugin data, vector network, characters and names are recorded', async () => {
        const w = createWorld();
        const f = frameIn(w, 'f');
        const v = w.create('VECTOR', { name: 'v' });
        const t = w.create('TEXT', { name: 't', props: { characters: 'hi', fontSize: 10 } });
        w.reset();
        f.resize(100, 50);
        f.resize(120, 50);
        f.setSharedPluginData('ns', 'k', 'one');
        f.setSharedPluginData('ns', 'k', 'one');
        await (v as unknown as { setVectorNetworkAsync(n: unknown): Promise<void> }).setVectorNetworkAsync({ vertices: [{ x: 0, y: 0 }], segments: [], regions: [] });
        t.characters = 'bye';
        f.name = 'g';
        expect(w.writesTo(f.id).map((r) => [r.op, r.changed])).toEqual([['resize', false], ['resize', true], ['pluginData', true], ['pluginData', false], ['set', true]]);
        expect(w.writesTo(v.id).map((r) => r.op)).toEqual(['vectorNetwork']);
        expect(w.writesTo(t.id)[0]).toMatchObject({ prop: 'characters', prev: 'hi', value: 'bye' });
        expect(f.getSharedPluginData('ns', 'k')).toBe('one');
        expect(f.getSharedPluginData('ns', 'missing')).toBe('');
    });

    test('effective filters out writes that changed nothing; noopWrites lists them', () => {
        const w = createWorld();
        const n = frameIn(w, 'a', 5, 5);
        w.reset();
        n.x = 5;
        n.y = 9;
        expect(w.writes().length).toBe(2);
        expect(w.writes({ effective: true }).length).toBe(1);
        expect(w.noopWrites().map((r) => r.nodeId)).toEqual([n.id]);
        expect(w.writtenIds({ effective: true })).toEqual(new Set([n.id]));
    });

    test('reset clears the log and keeps the nodes', () => {
        const w = createWorld();
        const n = frameIn(w, 'a');
        n.x = 3;
        w.reset();
        expect(w.writes()).toEqual([]);
        expect(w.node(n.id).x).toBe(3);
    });

    test('unknown properties and unknown setters throw instead of passing silently', () => {
        const w = createWorld();
        const n = frameIn(w, 'a');
        expect(() => n.bogus).toThrow(/no property "bogus"/);
        expect(() => {
            (n as unknown as Record<string, unknown>).bogus = 1;
        }).toThrow(/cannot set "bogus"/);
        expect(() => w.node('9:9')).toThrow(/no node 9:9/);
    });
});

describe('expectUntouched', () => {
    test('passes for nodes with no writes and names the offender when one was written', () => {
        const w = createWorld();
        const a = frameIn(w, 'a');
        const b = frameIn(w, 'b');
        w.reset();
        b.x = 1;
        expect(() => w.expectUntouched([a.id])).not.toThrow();
        expect(() => w.expectUntouched([a.id, b.id])).toThrow(/b \(.*\) set x/);
    });

    test('with effective, a no-op write is not a violation', () => {
        const w = createWorld();
        const a = frameIn(w, 'a', 4, 4);
        w.reset();
        a.x = 4;
        expect(() => w.expectUntouched([a.id])).toThrow(/\[no-op\]/);
        expect(() => w.expectUntouched([a.id], { effective: true })).not.toThrow();
    });
});

describe('tree operations', () => {
    test('appendChild and insertChild log both ends; re-inserting at the same index is a no-op write', () => {
        const w = createWorld();
        const parent = frameIn(w, 'p');
        const a = frameIn(w, 'a', 0, 0, parent);
        const b = frameIn(w, 'b', 0, 0, parent);
        w.reset();
        parent.insertChild(1, b);
        expect(w.writesTo(parent.id)[0]).toMatchObject({ op: 'insertChild', changed: false });
        expect(w.writesTo(b.id)[0]).toMatchObject({ op: 'reparent', changed: false });
        parent.insertChild(0, b);
        expect(parent.children.map((c) => c.id)).toEqual([b.id, a.id]);
        expect(w.writesTo(a.id)).toEqual([]);
        expect(w.writes({ effective: true }).map((r) => r.nodeId).sort()).toEqual([parent.id, b.id].sort());
    });

    test('moving a node to a new parent keeps its local x and y, like Figma', () => {
        const w = createWorld();
        const one = frameIn(w, 'one', 100, 100);
        const two = frameIn(w, 'two', 500, 500);
        const n = frameIn(w, 'n', 10, 10, one);
        expect(n.absoluteTransform[0][2]).toBe(110);
        two.appendChild(n);
        expect(n.x).toBe(10);
        expect(n.absoluteTransform[0][2]).toBe(510);
        expect(one.children).toEqual([]);
    });

    test('remove detaches the subtree and marks it removed', () => {
        const w = createWorld();
        const p = frameIn(w, 'p');
        const c = frameIn(w, 'c', 0, 0, p);
        w.reset();
        p.remove();
        expect(p.removed).toBe(true);
        expect(c.removed).toBe(true);
        expect(w.writesTo(p.id)[0]).toMatchObject({ op: 'remove' });
        expect(w.page.children).not.toContain(p);
    });

    test('clone copies props, plugin data and children under new ids, after the original, and logs a create', () => {
        const w = createWorld();
        const p = frameIn(w, 'p', 7, 8);
        p.setSharedPluginData('ns', 'k', 'v');
        const kid = w.create('TEXT', { name: 'kid', props: { characters: 'x', fontSize: 10 } }, p);
        w.reset();
        const c = p.clone();
        expect(c.id).not.toBe(p.id);
        expect(c.x).toBe(7);
        expect(c.getSharedPluginData('ns', 'k')).toBe('v');
        expect(c.children[0]?.id).not.toBe(kid.id);
        expect(c.children[0]?.characters).toBe('x');
        expect(w.page.children.indexOf(c)).toBe(w.page.children.indexOf(p) + 1);
        expect(w.createdIds()).toContain(c.id);
        expect(w.writesTo(c.id)[0]).toMatchObject({ op: 'create', cloneOf: p.id });
    });
});

describe('groups', () => {
    test('a group is the union of its children, keeps absolute positions, and moving it moves them (logged with via)', () => {
        const w = createWorld();
        const frame = frameIn(w, 'host', 1000, 1000);
        const a = frameIn(w, 'a', 10, 10, frame);
        const b = frameIn(w, 'b', 200, 100, frame);
        const g = w.group([a, b], frame, { name: 'grp' });
        expect(g.parent?.id).toBe(frame.id);
        expect(a.absoluteTransform[0][2]).toBe(1010);
        expect([g.x, g.y, g.width, g.height]).toEqual([10, 10, 290, 140]);
        expect(g.absoluteTransform[0][2]).toBe(1010);
        w.reset();
        g.x = 40;
        expect(a.x).toBe(40);
        expect(b.x).toBe(230);
        const kidWrites = w.writes().filter((r) => r.nodeId === a.id);
        expect(kidWrites[0]).toMatchObject({ prop: 'x', via: g.id });
    });

    test('a group whose last child leaves disappears, as in Figma', () => {
        const w = createWorld();
        const a = frameIn(w, 'a');
        const g = w.group([a], w.page, { name: 'g' });
        w.page.appendChild(a);
        expect(g.removed).toBe(true);
        expect(w.page.children).not.toContain(g);
    });

    test('a group child keeps the nearest frame as its coordinate space', () => {
        const w = createWorld();
        const frame = frameIn(w, 'host', 100, 100);
        const a = frameIn(w, 'a', 5, 5, frame);
        w.group([a], frame);
        expect(a.x).toBe(5);
        expect(a.absoluteTransform[0][2]).toBe(105);
    });
});

describe('auto layout and text sizing', () => {
    test('a hugging label frame grows with its text; WIDTH_AND_HEIGHT text measures chars times size', () => {
        const w = createWorld();
        const label = w.create('FRAME', { name: 'label', props: { layoutMode: 'HORIZONTAL', primaryAxisSizingMode: 'AUTO', counterAxisSizingMode: 'AUTO', paddingLeft: 12, paddingRight: 12, paddingTop: 6, paddingBottom: 6 } });
        const t = w.create('TEXT', { name: 't', props: { characters: 'abcd', fontSize: 20, textAutoResize: 'WIDTH_AND_HEIGHT' } }, label);
        expect(t.width).toBeCloseTo(4 * 20 * 0.55);
        expect(label.width).toBeCloseTo(t.width + 24);
        t.characters = 'abcdefgh';
        expect(label.width).toBeCloseTo(8 * 20 * 0.55 + 24);
    });
});

describe('global figma', () => {
    test('install exposes the fake figma; getNodeByIdAsync skips removed nodes; restore puts the old global back', async () => {
        const w = createWorld();
        const n = frameIn(w, 'n');
        const g = globalThis as { figma?: unknown };
        const before = g.figma;
        restore = w.install();
        const fig = g.figma as { currentPage: FakeNode; getNodeByIdAsync(id: string): Promise<FakeNode | null>; createFrame(): FakeNode; group(n: FakeNode[], p: FakeNode): FakeNode };
        expect(fig.currentPage).toBe(w.page);
        expect(await fig.getNodeByIdAsync(n.id)).toBe(n);
        expect(await fig.getNodeByIdAsync('0:0')).toBeNull();
        const made = fig.createFrame();
        expect(w.createdIds()).toContain(made.id);
        n.remove();
        expect(await fig.getNodeByIdAsync(n.id)).toBeNull();
        restore();
        restore = null;
        expect(g.figma).toBe(before);
    });
});

describe('snapshots', () => {
    test('changedSince lists exactly the nodes whose state differs, so writes the log missed would show', () => {
        const w = createWorld();
        const a = frameIn(w, 'a');
        const b = frameIn(w, 'b');
        const before = w.snapshot();
        b.x = 9;
        expect(w.changedSince(before)).toEqual([b.id]);
        expect(w.changedSince(before)).not.toContain(a.id);
    });
});

describe('drawnPoints', () => {
    test('returns the route points in absolute coordinates and drops chevron sub-paths', async () => {
        const w = createWorld();
        const host = frameIn(w, 'host', 500, 500);
        const v = w.create('VECTOR', { name: 'v', x: 20, y: 30 }, host);
        await (v as unknown as { setVectorNetworkAsync(n: unknown): Promise<void> }).setVectorNetworkAsync({
            vertices: [
                { x: 0, y: 0, strokeCap: 'NONE' },
                { x: 100, y: 0, strokeCap: 'ARROW_LINES' },
                { x: 50, y: -5, strokeCap: 'ROUND' },
            ],
            segments: [{ start: 0, end: 1 }],
            regions: [],
        });
        expect(drawnPoints(v)).toEqual([
            { x: 520, y: 530 },
            { x: 620, y: 530 },
        ]);
    });
});
