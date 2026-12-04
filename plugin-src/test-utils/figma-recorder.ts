/**
 * A fake Figma document that records every write, for tests that assert which nodes a handler touched.
 *
 * Nodes are Proxies over small records. Every setter the plugin uses (`x`, `y`, `resize`, `fills`, `characters`,
 * `setSharedPluginData`, `setVectorNetworkAsync`, `insertChild`, `appendChild`, `remove`, `locked` ...) lands in
 * `world.log` as a `WriteRecord`, whether or not the value changed (`changed` says which). Reading or writing a
 * property the fake does not know throws, so a gap shows up as an error and never as a silent pass.
 *
 * Geometry model: a node's `x`/`y` are relative to the nearest non-GROUP ancestor, like Figma. A GROUP's own box is the
 * union of its children; moving it moves them (logged on each child with `via` set). Auto-layout frames only size
 * themselves (hug width/height); they do not position children. Text width is `chars * fontSize * 0.55`.
 */
export type NodeKind = 'PAGE' | 'FRAME' | 'GROUP' | 'SECTION' | 'RECTANGLE' | 'ELLIPSE' | 'TEXT' | 'VECTOR';

export type Size = { width: number; height: number };

export type WriteOp =
    | { op: 'set'; prop: string; prev: unknown; value: unknown }
    | { op: 'resize'; prev: Size; value: Size }
    | { op: 'pluginData'; namespace: string; key: string; prev: string; value: string }
    | { op: 'vectorNetwork'; prev: unknown; value: unknown }
    | { op: 'insertChild'; childId: string; index: number; prevIndex: number }
    | { op: 'reparent'; fromParentId: string | null; toParentId: string; index: number }
    | { op: 'remove' }
    | { op: 'create'; kind: NodeKind; cloneOf?: string }
    | { op: 'group'; childIds: string[] };

/** `changed` is false when the write left the value as it was. `via` is the group whose move caused a child's write. */
export type WriteRecord = WriteOp & { seq: number; nodeId: string; changed: boolean; via?: string };

export interface FakeNode {
    readonly id: string;
    readonly type: NodeKind;
    readonly removed: boolean;
    name: string;
    x: number;
    y: number;
    width: number;
    height: number;
    locked: boolean;
    visible: boolean;
    characters: string;
    parent: FakeNode | null;
    children: FakeNode[];
    absoluteTransform: [[number, number, number], [number, number, number]];
    resize(width: number, height: number): void;
    appendChild(child: FakeNode): void;
    insertChild(index: number, child: FakeNode): void;
    remove(): void;
    clone(): FakeNode;
    findOne(test: (n: FakeNode) => boolean): FakeNode | null;
    findAll(test?: (n: FakeNode) => boolean): FakeNode[];
    getSharedPluginData(namespace: string, key: string): string;
    setSharedPluginData(namespace: string, key: string, value: string): void;
    [key: string]: unknown;
}

export type NodeInit = { name?: string; x?: number; y?: number; width?: number; height?: number; props?: Record<string, unknown>; pluginData?: Record<string, string> };

type Rec = {
    id: string;
    type: NodeKind;
    props: Record<string, unknown>;
    pluginData: Map<string, string>;
    parent: FakeNode | null;
    kids: FakeNode[];
    removed: boolean;
    proxy: FakeNode;
};

/** Properties a handler may set. Anything else throws, so unsupported writes are loud. */
const WRITABLE = new Set([
    'name', 'x', 'y', 'visible', 'locked', 'opacity', 'rotation', 'fills', 'strokes', 'strokeWeight', 'strokeAlign', 'strokeJoin', 'strokeCap', 'dashPattern',
    'cornerRadius', 'clipsContent', 'layoutMode', 'primaryAxisSizingMode', 'counterAxisSizingMode', 'primaryAxisAlignItems', 'counterAxisAlignItems',
    'paddingLeft', 'paddingRight', 'paddingTop', 'paddingBottom', 'itemSpacing', 'layoutGrow', 'characters', 'fontName', 'fontSize', 'lineHeight',
    'textAlignHorizontal', 'textAlignVertical', 'textTruncation', 'maxLines', 'textAutoResize', 'reactions', 'vectorNetwork', 'vectorPaths', 'description',
]);

const CONTAINERS = new Set<NodeKind>(['PAGE', 'FRAME', 'GROUP', 'SECTION']);
const HAS_FILLS = new Set<NodeKind>(['FRAME', 'RECTANGLE', 'ELLIPSE', 'TEXT', 'VECTOR', 'SECTION']);
const SIZED = new Set<NodeKind>(['FRAME', 'GROUP', 'SECTION', 'RECTANGLE', 'ELLIPSE', 'TEXT', 'VECTOR']);
const FRAMELIKE = new Set<NodeKind>(['FRAME', 'RECTANGLE', 'ELLIPSE', 'VECTOR']);

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

export type World = {
    readonly page: FakeNode;
    readonly log: readonly WriteRecord[];
    node(id: string): FakeNode;
    find(name: string): FakeNode;
    create(kind: Exclude<NodeKind, 'PAGE' | 'GROUP'>, init?: NodeInit, parent?: FakeNode): FakeNode;
    group(nodes: readonly FakeNode[], parent: FakeNode, init?: NodeInit): FakeNode;
    reset(): void;
    writes(opts?: { effective?: boolean }): WriteRecord[];
    writesTo(id: string, opts?: { effective?: boolean }): WriteRecord[];
    writtenIds(opts?: { effective?: boolean }): Set<string>;
    /** Ids of nodes created (new or cloned) since the last reset. */
    createdIds(): string[];
    noopWrites(): WriteRecord[];
    expectUntouched(ids: Iterable<string>, opts?: { effective?: boolean }): void;
    snapshot(): Snapshot;
    changedSince(before: Snapshot): string[];
    ancestry(id: string): string[];
    install(): () => void;
};

export type Snapshot = Map<string, string>;

export function createWorld(): World {
    const registry = new Map<string, Rec>();
    const log: WriteRecord[] = [];
    let counter = 0;
    let seq = 0;

    const recOf = (n: FakeNode): Rec => {
        const r = registry.get(n.id);
        if (!r) throw new Error(`fake figma: unknown node ${n.id}`);
        return r;
    };
    const push = (nodeId: string, op: WriteOp, changed: boolean, via?: string): void => {
        log.push({ ...op, seq: seq++, nodeId, changed, ...(via ? { via } : {}) });
    };

    function originOf(n: FakeNode): { x: number; y: number } {
        if (n.type === 'PAGE') return { x: 0, y: 0 };
        if (n.type === 'GROUP') return n.parent ? originOf(n.parent) : { x: 0, y: 0 };
        const t = n.absoluteTransform;
        return { x: t[0][2], y: t[1][2] };
    }

    function textSize(r: Rec): Size {
        const mode = r.props.textAutoResize;
        const size = typeof r.props.fontSize === 'number' ? r.props.fontSize : 12;
        const chars = typeof r.props.characters === 'string' ? r.props.characters.length : 0;
        const stored = { width: Number(r.props.width ?? 0), height: Number(r.props.height ?? 0) };
        const lh = r.props.lineHeight as { unit?: string; value?: number } | undefined;
        const line = lh?.unit === 'PIXELS' && typeof lh.value === 'number' ? lh.value : size * 1.25;
        if (mode === 'WIDTH_AND_HEIGHT') return { width: Math.max(1, chars * size * 0.55), height: line };
        if (mode === 'HEIGHT') return { width: stored.width, height: line };
        return stored;
    }

    function sizeOf(r: Rec): Size {
        if (r.type === 'GROUP') {
            if (!r.kids.length) return { width: 0, height: 0 };
            const xs = r.kids.map((k) => k.x);
            const ys = r.kids.map((k) => k.y);
            const x1 = Math.max(...r.kids.map((k) => k.x + k.width));
            const y1 = Math.max(...r.kids.map((k) => k.y + k.height));
            return { width: x1 - Math.min(...xs), height: y1 - Math.min(...ys) };
        }
        if (r.type === 'TEXT') return textSize(r);
        const stored = { width: Number(r.props.width ?? 0), height: Number(r.props.height ?? 0) };
        if (r.type === 'FRAME' && (r.props.layoutMode === 'HORIZONTAL' || r.props.layoutMode === 'VERTICAL') && r.kids.length) {
            const pad = (k: string) => Number(r.props[k] ?? 0);
            const w = r.kids.reduce((s, k) => s + k.width, 0) + pad('paddingLeft') + pad('paddingRight') + pad('itemSpacing') * (r.kids.length - 1);
            const h = Math.max(...r.kids.map((k) => k.height)) + pad('paddingTop') + pad('paddingBottom');
            return { width: r.props.primaryAxisSizingMode === 'AUTO' ? w : stored.width, height: r.props.counterAxisSizingMode === 'AUTO' ? h : stored.height };
        }
        return stored;
    }

    function groupOrigin(r: Rec): { x: number; y: number } {
        return { x: Math.min(...r.kids.map((k) => k.x)), y: Math.min(...r.kids.map((k) => k.y)) };
    }

    function read(r: Rec, name: string): unknown {
        if (name === 'x') return r.type === 'GROUP' ? (r.kids.length ? groupOrigin(r).x : 0) : Number(r.props.x ?? 0);
        if (name === 'y') return r.type === 'GROUP' ? (r.kids.length ? groupOrigin(r).y : 0) : Number(r.props.y ?? 0);
        if (name === 'width') return sizeOf(r).width;
        if (name === 'height') return sizeOf(r).height;
        if (name === 'visible') return r.props.visible ?? true;
        if (name === 'locked') return r.props.locked ?? false;
        if (name === 'opacity') return r.props.opacity ?? 1;
        if (name === 'rotation') return r.props.rotation ?? 0;
        if (name === 'characters') return r.props.characters ?? '';
        if (name === 'reactions') return r.props.reactions ?? [];
        if (name === 'vectorNetwork') return r.props.vectorNetwork ?? { vertices: [], segments: [], regions: [] };
        return r.props[name];
    }

    function write(r: Rec, name: string, value: unknown, via?: string): void {
        const prev = read(r, name);
        push(r.id, { op: 'set', prop: name, prev, value }, !same(prev, value), via);
        if (r.type === 'GROUP' && (name === 'x' || name === 'y')) {
            const delta = Number(value) - Number(prev);
            for (const k of r.kids) write(recOf(k), name, Number(k[name]) + delta, r.id);
            return;
        }
        r.props[name] = value;
    }

    function detach(r: Rec): void {
        const parent = r.parent;
        if (!parent) return;
        const pr = recOf(parent);
        pr.kids = pr.kids.filter((k) => k !== r.proxy);
        r.parent = null;
        if (pr.type === 'GROUP' && !pr.kids.length && !pr.removed) removeRec(pr, r.id);
    }

    function removeRec(r: Rec, via?: string): void {
        push(r.id, { op: 'remove' }, !r.removed, via);
        detach(r);
        const mark = (x: Rec): void => {
            x.removed = true;
            for (const k of x.kids) mark(recOf(k));
        };
        mark(r);
    }

    function place(parentNode: FakeNode, child: FakeNode, index: number | null): void {
        const pr = recOf(parentNode);
        if (!CONTAINERS.has(pr.type)) throw new Error(`fake figma: ${pr.type} ${pr.id} cannot hold children`);
        const cr = recOf(child);
        const fromParent = cr.parent;
        const prevIndex = fromParent === parentNode ? pr.kids.indexOf(child) : -1;
        const sameParentCount = fromParent === parentNode ? pr.kids.length - 1 : pr.kids.length;
        const want = index === null ? sameParentCount : Math.max(0, Math.min(index, sameParentCount));
        const changed = fromParent !== parentNode || prevIndex !== want;
        if (fromParent) {
            const fr = recOf(fromParent);
            fr.kids = fr.kids.filter((k) => k !== child);
            cr.parent = null;
            if (fr.type === 'GROUP' && !fr.kids.length && fromParent !== parentNode) removeRec(fr, cr.id);
        }
        pr.kids.splice(want, 0, child);
        cr.parent = parentNode;
        push(pr.id, { op: 'insertChild', childId: cr.id, index: want, prevIndex }, changed);
        push(cr.id, { op: 'reparent', fromParentId: fromParent?.id ?? null, toParentId: pr.id, index: want }, changed);
    }

    const methods = (r: Rec): Record<string, unknown> => ({
        resize: (width: number, height: number) => {
            if (!SIZED.has(r.type) || r.type === 'GROUP') throw new Error(`fake figma: ${r.type} has no resize`);
            const prev = sizeOf(r);
            push(r.id, { op: 'resize', prev, value: { width, height } }, prev.width !== width || prev.height !== height);
            r.props.width = width;
            r.props.height = height;
        },
        appendChild: (child: FakeNode) => place(r.proxy, child, null),
        insertChild: (index: number, child: FakeNode) => place(r.proxy, child, index),
        remove: () => removeRec(r),
        clone: () => cloneRec(r),
        findOne: (test: (n: FakeNode) => boolean) => descendants(r).find(test) ?? null,
        findAll: (test?: (n: FakeNode) => boolean) => descendants(r).filter((n) => (test ? test(n) : true)),
        getSharedPluginData: (ns: string, key: string) => r.pluginData.get(`${ns}|${key}`) ?? '',
        setSharedPluginData: (namespace: string, key: string, value: string) => {
            const prev = r.pluginData.get(`${namespace}|${key}`) ?? '';
            push(r.id, { op: 'pluginData', namespace, key, prev, value }, prev !== value);
            if (value === '') r.pluginData.delete(`${namespace}|${key}`);
            else r.pluginData.set(`${namespace}|${key}`, value);
        },
        getPluginData: (key: string) => r.pluginData.get(`private|${key}`) ?? '',
        setPluginData: (key: string, value: string) => {
            const prev = r.pluginData.get(`private|${key}`) ?? '';
            push(r.id, { op: 'pluginData', namespace: 'private', key, prev, value }, prev !== value);
            r.pluginData.set(`private|${key}`, value);
        },
        setVectorNetworkAsync: async (net: unknown) => {
            if (r.type !== 'VECTOR') throw new Error(`fake figma: ${r.type} has no vector network`);
            const prev = read(r, 'vectorNetwork');
            push(r.id, { op: 'vectorNetwork', prev, value: net }, !same(prev, net));
            r.props.vectorNetwork = copy(net);
        },
        setReactionsAsync: async (reactions: unknown) => write(r, 'reactions', reactions),
    });

    function descendants(r: Rec): FakeNode[] {
        return r.kids.flatMap((k) => [k, ...descendants(recOf(k))]);
    }

    function make(type: NodeKind, init: NodeInit = {}, parent?: FakeNode | null): FakeNode {
        const id = `1:${++counter}`;
        const defaults = FRAMELIKE.has(type) ? { width: 100, height: 100 } : {};
        const r: Rec = { id, type, props: { ...defaults, name: init.name ?? type.toLowerCase(), x: init.x ?? 0, y: init.y ?? 0, ...(init.width !== undefined ? { width: init.width } : {}), ...(init.height !== undefined ? { height: init.height } : {}), ...init.props }, pluginData: new Map(Object.entries(init.pluginData ?? {})), parent: null, kids: [], removed: false, proxy: undefined as unknown as FakeNode };
        const proxy = new Proxy(r as object, {
            has: (_t, p) => {
                if (typeof p === 'symbol') return false;
                if (['id', 'type', 'removed', 'parent', 'name', 'absoluteTransform', 'remove', 'getSharedPluginData', 'setSharedPluginData', 'getPluginData', 'setPluginData'].includes(p)) return true;
                if (['children', 'appendChild', 'insertChild', 'findOne', 'findAll'].includes(p)) return CONTAINERS.has(r.type);
                if (['x', 'y', 'width', 'height', 'visible', 'locked', 'opacity', 'rotation'].includes(p)) return r.type !== 'PAGE';
                if (p === 'resize' || p === 'clone') return r.type !== 'PAGE' && r.type !== 'GROUP';
                if (['fills', 'strokes', 'strokeWeight', 'dashPattern', 'strokeAlign', 'cornerRadius'].includes(p)) return HAS_FILLS.has(r.type);
                if (p === 'reactions' || p === 'setReactionsAsync') return r.type === 'FRAME';
                if (p === 'setVectorNetworkAsync' || p === 'vectorNetwork') return r.type === 'VECTOR';
                if (p === 'characters' || p === 'fontName' || p === 'fontSize') return r.type === 'TEXT';
                return p in r.props;
            },
            get: (_t, p) => {
                if (typeof p === 'symbol') return undefined;
                if (p === 'id') return r.id;
                if (p === 'type') return r.type;
                if (p === 'removed') return r.removed;
                if (p === 'parent') return r.parent;
                if (p === 'name') return String(r.props.name ?? '');
                if (p === 'children') return r.type === 'PAGE' || CONTAINERS.has(r.type) ? [...r.kids] : undefined;
                if (p === 'selection') return r.props.selection ?? [];
                if (p === 'width') return sizeOf(r).width;
                if (p === 'height') return sizeOf(r).height;
                if (p === 'absoluteTransform') {
                    const o = r.parent ? originOf(r.parent) : { x: 0, y: 0 };
                    return [[1, 0, o.x + Number(read(r, 'x'))], [0, 1, o.y + Number(read(r, 'y'))]];
                }
                if (p === 'then' || p === 'toJSON' || p === 'asymmetricMatch' || p === '$$typeof' || p === 'nodeType' || p === 'tagName') return undefined;
                const m = methods(r)[p];
                if (m) return m;
                if (WRITABLE.has(p)) return read(r, p);
                throw new Error(`fake figma: ${r.type} ${r.id} has no property "${p}" (add it to figma-recorder.ts)`);
            },
            set: (_t, p, v) => {
                if (typeof p !== 'string' || (!WRITABLE.has(p) && p !== 'selection')) throw new Error(`fake figma: cannot set "${String(p)}" on ${r.type} ${r.id} (add it to WRITABLE in figma-recorder.ts)`);
                if (p === 'selection') {
                    r.props.selection = v;
                    return true;
                }
                if (r.type === 'PAGE' && p !== 'name') throw new Error('fake figma: pages only take a name');
                write(r, p, v);
                return true;
            },
        }) as unknown as FakeNode;
        r.proxy = proxy;
        registry.set(id, r);
        const home = parent === undefined ? pageNode : parent;
        if (home) {
            const hr = recOf(home);
            r.parent = home;
            hr.kids.push(proxy);
        }
        return proxy;
    }

    function cloneRec(r: Rec): FakeNode {
        const build = (src: Rec, parent: FakeNode | null): FakeNode => {
            const node = make(src.type, { props: copy(src.props), pluginData: Object.fromEntries([...src.pluginData].map(([k, v]) => [k, v])) }, parent);
            for (const k of src.kids) build(recOf(k), node);
            return node;
        };
        const parent = r.parent;
        const out = build(r, null);
        push(out.id, { op: 'create', kind: r.type, cloneOf: r.id }, true);
        if (parent) {
            const idx = recOf(parent).kids.indexOf(r.proxy);
            const pr = recOf(parent);
            recOf(out).parent = parent;
            pr.kids.splice(idx + 1, 0, out);
        }
        return out;
    }

    const pageNode: FakeNode = make('PAGE', { name: 'Page 1' }, null);
    registry.get(pageNode.id)!.props.selection = [];

    const created = (kind: Exclude<NodeKind, 'PAGE' | 'GROUP'>, init: NodeInit = {}, parent?: FakeNode): FakeNode => {
        const n = make(kind, init, parent ?? pageNode);
        push(n.id, { op: 'create', kind }, true);
        return n;
    };

    const world: World = {
        page: pageNode,
        log,
        node: (id) => {
            const r = registry.get(id);
            if (!r) throw new Error(`fake figma: no node ${id}`);
            return r.proxy;
        },
        find: (name) => {
            const hit = [...registry.values()].find((r) => r.props.name === name && !r.removed);
            if (!hit) throw new Error(`fake figma: no node named "${name}"`);
            return hit.proxy;
        },
        create: created,
        group: (nodes, parent, init = {}) => {
            const first = nodes[0];
            if (!first) throw new Error('fake figma: cannot group nothing');
            const abs = nodes.map((n) => ({ n, x: n.absoluteTransform[0][2], y: n.absoluteTransform[1][2] }));
            const sameParent = nodes.every((n) => n.parent === parent);
            const at = sameParent ? Math.max(...nodes.map((n) => recOf(parent).kids.indexOf(n))) : null;
            const g = make('GROUP', { name: init.name ?? 'Group', ...init }, null);
            push(g.id, { op: 'create', kind: 'GROUP' }, true);
            const gr = recOf(g);
            gr.parent = parent;
            const pr = recOf(parent);
            pr.kids.splice(at === null ? pr.kids.length : at + 1, 0, g);
            const o = originOf(parent);
            for (const a of abs) {
                place(g, a.n, null);
                recOf(a.n).props.x = a.x - o.x;
                recOf(a.n).props.y = a.y - o.y;
            }
            push(g.id, { op: 'group', childIds: nodes.map((n) => n.id) }, true);
            return g;
        },
        reset: () => {
            log.length = 0;
        },
        writes: (opts) => (opts?.effective ? log.filter((w) => w.changed) : [...log]),
        writesTo: (id, opts) => world.writes(opts).filter((w) => w.nodeId === id),
        writtenIds: (opts) => new Set(world.writes(opts).map((w) => w.nodeId).filter((id) => id !== pageNode.id)),
        createdIds: () => log.filter((w) => w.op === 'create').map((w) => w.nodeId),
        noopWrites: () => log.filter((w) => !w.changed && w.nodeId !== pageNode.id),
        expectUntouched: (ids, opts) => {
            const bad = [...ids].flatMap((id) => world.writesTo(id, opts));
            if (!bad.length) return;
            const lines = bad.map((w) => `  ${registry.get(w.nodeId)?.props.name ?? '?'} (${w.nodeId}) ${w.op}${'prop' in w ? ` ${w.prop}` : ''}${w.changed ? '' : ' [no-op]'}`);
            throw new Error(`expected untouched nodes, but ${bad.length} write(s) hit them:\n${lines.join('\n')}`);
        },
        snapshot: () => {
            const out: Snapshot = new Map();
            for (const r of registry.values()) {
                out.set(r.id, JSON.stringify({ removed: r.removed, parent: r.parent?.id ?? null, index: r.parent ? recOf(r.parent).kids.indexOf(r.proxy) : -1, props: r.props, pluginData: [...r.pluginData].sort(), box: r.type === 'PAGE' ? null : [read(r, 'x'), read(r, 'y'), read(r, 'width'), read(r, 'height')] }));
            }
            return out;
        },
        changedSince: (before) => {
            const now = world.snapshot();
            return [...now].filter(([id, s]) => before.get(id) !== s).map(([id]) => id);
        },
        ancestry: (id) => {
            const out: string[] = [];
            let cur: FakeNode | null = world.node(id);
            while (cur) {
                out.push(cur.id);
                cur = cur.parent;
            }
            return out;
        },
        install: () => installFigma(world),
    };
    return world;
}

type Global = { figma?: unknown };
type ObstacleRegistrar = () => void;
let registrar: ObstacleRegistrar | null = null;

/** The plugin's `main.ts` registers how to read group boxes; the harness does the same. Call once from a test file. */
export function registerObstacleLoader(fn: ObstacleRegistrar): void {
    registrar = fn;
}

/** Installs `world` as the global `figma`. Returns a function that restores the previous global. */
export function installFigma(world: World): () => void {
    const g = globalThis as Global;
    const before = g.figma;
    const mixed = Symbol('figma.mixed');
    const kinds = { createFrame: 'FRAME', createRectangle: 'RECTANGLE', createText: 'TEXT', createEllipse: 'ELLIPSE', createVector: 'VECTOR' } as const;
    const fake: Record<string, unknown> = {
        currentPage: world.page,
        mixed,
        getNodeByIdAsync: async (id: string): Promise<FakeNode | null> => {
            try {
                const n = world.node(id);
                return n.removed ? null : n;
            } catch {
                return null;
            }
        },
        group: (nodes: FakeNode[], parent: FakeNode) => world.group(nodes, parent),
        loadFontAsync: async (): Promise<void> => {},
        variables: { getVariableByIdAsync: async (): Promise<null> => null },
    };
    for (const [fn, kind] of Object.entries(kinds)) fake[fn] = () => world.create(kind);
    g.figma = fake;
    registrar?.();
    return () => {
        g.figma = before;
    };
}

/** The route points of an arrow vector as the plugin drew them (chevron sub-paths left out), in absolute coordinates. */
export function drawnPoints(vector: FakeNode): { x: number; y: number }[] {
    const net = vector.vectorNetwork as { vertices: { x: number; y: number; strokeCap?: string }[] };
    const ox = vector.absoluteTransform[0][2];
    const oy = vector.absoluteTransform[1][2];
    return net.vertices.filter((v) => v.strokeCap !== 'ROUND').map((v) => ({ x: v.x + ox, y: v.y + oy }));
}
