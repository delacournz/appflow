/**
 * Figma comments. The Plugin API cannot read comments, so they come from the
 * REST API (`GET /v1/files/:key/comments`), which needs a personal access
 * token with the `file_comments:read` scope. When the plugin is connected to
 * the same file, it names the screen and layer each comment is pinned to and
 * gives the bounds for a `within` filter.
 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import * as z from 'zod/v4';

export type Rect = { x: number; y: number; width: number; height: number };

/** Where a commented node sits: its name, the top-level screen holding it, and its absolute top-left. */
export type Place = { name: string; screen: { id: string; name: string } | null; x: number; y: number };

const user = z.object({ handle: z.string() }).loose();
const frameOffset = z.object({ node_id: z.string(), node_offset: z.object({ x: z.number(), y: z.number() }) }).loose();
const vector = z.object({ x: z.number(), y: z.number() }).loose();
const rawComment = z
    .object({
        id: z.string(),
        parent_id: z.string().nullish(),
        message: z.string(),
        created_at: z.string(),
        resolved_at: z.string().nullish(),
        user,
        client_meta: z.union([frameOffset, vector]).nullish(),
    })
    .loose();

export type RawComment = z.input<typeof rawComment>;

export function parseComments(body: unknown): z.output<typeof rawComment>[] {
    return z.object({ comments: z.array(rawComment) }).parse(body).comments;
}

type Fetch = (url: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function fetchComments(fileKey: string, token: string, fetcher: Fetch = fetch): Promise<z.output<typeof rawComment>[]> {
    const res = await fetcher(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/comments?as_md=true`, { headers: { 'X-Figma-Token': token } });
    if (res.status === 403) throw new Error('Figma refused the token (403). It needs the file_comments:read scope and access to this file.');
    if (res.status === 404) throw new Error(`Figma has no file ${fileKey}, or the token cannot see it (404).`);
    if (!res.ok) throw new Error(`Figma comments request failed: ${res.status} ${await res.text()}`);
    return parseComments(await res.json());
}

/** Posts `message` as a reply in the thread whose root comment is `commentId`. Figma only threads replies on a root comment. */
export async function postReply(fileKey: string, commentId: string, message: string, token: string, fetcher: Fetch = fetch): Promise<Reply> {
    const res = await fetcher(`https://api.figma.com/v1/files/${encodeURIComponent(fileKey)}/comments`, {
        method: 'POST',
        headers: { 'X-Figma-Token': token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, comment_id: commentId }),
    });
    if (res.status === 403) throw new Error('Figma refused the token (403). Replying needs the file_comments:write scope and access to this file.');
    if (res.status === 404) throw new Error(`Figma has no file ${fileKey} or comment ${commentId}, or the token cannot see it (404).`);
    if (res.status === 400) throw new Error(`Figma rejected the reply (400): ${await res.text()}. Reply to the root comment of a thread (the thread id from get_comments), not to a reply.`);
    if (!res.ok) throw new Error(`Figma reply failed: ${res.status} ${await res.text()}`);
    return reply(rawComment.parse(await res.json()));
}

export type Reply = { id: string; author: string; createdAt: string; message: string };
export type Thread = Reply & {
    resolved: boolean;
    node: { id: string; name: string | null } | null;
    screen: { id: string; name: string } | null;
    replies: Reply[];
};

export type ThreadOptions = { includeResolved?: boolean; within?: Rect | null };
export type Threads = { threads: Thread[]; resolvedHidden: number; outside: number };

type Parsed = z.output<typeof rawComment>;

const reply = (c: Parsed): Reply => ({ id: c.id, author: c.user.handle, createdAt: c.created_at, message: c.message });
const byDate = (a: { createdAt: string }, b: { createdAt: string }) => a.createdAt.localeCompare(b.createdAt);

/** The canvas point a comment is pinned at, or null for a comment with no position. */
function point(c: Parsed, places: Record<string, Place>): { x: number; y: number } | null {
    const meta = c.client_meta;
    if (!meta) return null;
    if ('node_id' in meta && 'node_offset' in meta) {
        const p = places[meta.node_id as string];
        const off = meta.node_offset as { x: number; y: number };
        return p ? { x: p.x + off.x, y: p.y + off.y } : null;
    }
    return { x: meta.x as number, y: meta.y as number };
}

const inside = (p: { x: number; y: number }, r: Rect) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height;

/** Groups replies under their root comment, oldest first, names each pin, and applies the resolved and `within` filters. */
export function threadComments(raw: RawComment[], places: Record<string, Place>, opts: ThreadOptions): Threads {
    const all = raw.map((c) => rawComment.parse(c));
    const replies = new Map<string, Reply[]>();
    for (const c of all) {
        if (!c.parent_id) continue;
        replies.set(c.parent_id, [...(replies.get(c.parent_id) ?? []), reply(c)]);
    }
    let resolvedHidden = 0;
    let outside = 0;
    const threads: Thread[] = [];
    for (const c of all) {
        if (c.parent_id) continue;
        const resolved = Boolean(c.resolved_at);
        if (resolved && !opts.includeResolved) {
            resolvedHidden++;
            continue;
        }
        if (opts.within) {
            const p = point(c, places);
            if (!p || !inside(p, opts.within)) {
                outside++;
                continue;
            }
        }
        const nodeId = c.client_meta && 'node_id' in c.client_meta ? (c.client_meta.node_id as string) : null;
        const place = nodeId ? places[nodeId] : undefined;
        threads.push({
            ...reply(c),
            resolved,
            node: nodeId ? { id: nodeId, name: place?.name ?? null } : null,
            screen: place?.screen ?? null,
            replies: (replies.get(c.id) ?? []).sort(byDate),
        });
    }
    return { threads: threads.sort(byDate), resolvedHidden, outside };
}

/** Plugin code that returns { places, within } for the commented node ids and the optional `within` node. */
export function placesCode(ids: string[], withinId: string | null): string {
    return `
const ids = ${JSON.stringify(ids)};
const places = {};
for (const id of ids) {
    const n = await figma.getNodeByIdAsync(id);
    if (!n || !('absoluteTransform' in n)) continue;
    let screen = n;
    while (screen.parent && screen.parent.type !== 'PAGE' && screen.parent.type !== 'SECTION') screen = screen.parent;
    const t = n.absoluteTransform;
    places[id] = { name: n.name, screen: { id: screen.id, name: screen.name }, x: t[0][2], y: t[1][2] };
}
let within = null;
const withinId = ${JSON.stringify(withinId)};
if (withinId) {
    const w = await figma.getNodeByIdAsync(withinId);
    if (!w || !('absoluteBoundingBox' in w) || !w.absoluteBoundingBox) throw new Error('No node with bounds: ' + withinId);
    within = w.absoluteBoundingBox;
}
return { places, within };`;
}

/** The token from FIGMA_TOKEN or FIGMA_ACCESS_TOKEN, else the first line of <APPFLOW_HOME or ~/.appflow>/figma-token, else null. */
export async function readFigmaToken(env: Record<string, string | undefined> = process.env): Promise<string | null> {
    const fromEnv = (env.FIGMA_TOKEN ?? env.FIGMA_ACCESS_TOKEN ?? '').trim();
    if (fromEnv) return fromEnv;
    const home = env.APPFLOW_HOME ?? env.FIGMA_BRIDGE_HOME ?? join(homedir(), '.appflow');
    try {
        const line = (await readFile(join(home, 'figma-token'), 'utf8')).split('\n')[0]?.trim() ?? '';
        return line || null;
    } catch {
        return null;
    }
}
