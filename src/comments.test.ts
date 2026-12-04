import { describe, expect, test } from 'bun:test';

import { fetchComments, parseComments, threadComments, type Place, type RawComment } from './comments';

const comment = (over: Partial<RawComment>): RawComment => ({
    id: '1',
    parent_id: '',
    message: 'Hi',
    created_at: '2026-11-26T10:00:00Z',
    resolved_at: null,
    user: { handle: 'Sam' },
    client_meta: null,
    ...over,
});

const places: Record<string, Place> = {
    '1:1': { name: 'Sign-in methods', screen: { id: '1:1', name: 'Sign-in methods' }, x: 100, y: 100 },
    '1:2': { name: 'Button · Connect', screen: { id: '1:1', name: 'Sign-in methods' }, x: 120, y: 400 },
    '9:9': { name: 'Home', screen: { id: '9:9', name: 'Home' }, x: 5000, y: 5000 },
};

describe('threadComments', () => {
    test('puts replies under their root, oldest first, and names the screen', () => {
        const raw = [
            comment({ id: '2', parent_id: '1', message: 'Agreed', created_at: '2026-11-26T11:00:00Z', user: { handle: 'Kai' } }),
            comment({ id: '1', message: 'Rename this', client_meta: { node_id: '1:2', node_offset: { x: 4, y: 4 } } }),
            comment({ id: '3', message: 'Later one', created_at: '2026-11-27T09:00:00Z' }),
        ];
        const r = threadComments(raw, places, {});
        expect(r.threads.map((t) => t.id)).toEqual(['1', '3']);
        expect(r.threads[0]).toMatchObject({
            author: 'Sam',
            message: 'Rename this',
            resolved: false,
            node: { id: '1:2', name: 'Button · Connect' },
            screen: { id: '1:1', name: 'Sign-in methods' },
            replies: [{ author: 'Kai', message: 'Agreed' }],
        });
        expect(r.threads[1]?.screen).toBeNull();
    });

    test('drops resolved threads unless asked', () => {
        const raw = [comment({ id: '1', resolved_at: '2026-11-26T12:00:00Z' }), comment({ id: '2' })];
        expect(threadComments(raw, {}, {}).threads.map((t) => t.id)).toEqual(['2']);
        expect(threadComments(raw, {}, {}).resolvedHidden).toBe(1);
        const all = threadComments(raw, {}, { includeResolved: true });
        expect(all.threads.map((t) => [t.id, t.resolved])).toEqual([
            ['1', true],
            ['2', false],
        ]);
    });

    test('within keeps only threads pinned inside the rect', () => {
        const raw = [
            comment({ id: '1', client_meta: { node_id: '1:2', node_offset: { x: 10, y: 10 } } }),
            comment({ id: '2', client_meta: { node_id: '9:9', node_offset: { x: 1, y: 1 } } }),
            comment({ id: '3', client_meta: { x: 150, y: 150 } }),
            comment({ id: '4' }),
        ];
        const r = threadComments(raw, places, { within: { x: 0, y: 0, width: 1000, height: 1000 } });
        expect(r.threads.map((t) => t.id)).toEqual(['1', '3']);
        expect(r.outside).toBe(2);
    });
});

describe('parseComments', () => {
    test('reads the REST payload and rejects anything else', () => {
        expect(parseComments({ comments: [comment({})] })).toHaveLength(1);
        expect(() => parseComments({ nope: true })).toThrow();
    });
});

describe('fetchComments', () => {
    test('calls the comments endpoint with the token header', async () => {
        const seen: { url: string; token: string | null }[] = [];
        const fake = async (url: string | URL | Request, init?: RequestInit) => {
            seen.push({ url: String(url), token: new Headers(init?.headers).get('X-Figma-Token') });
            return new Response(JSON.stringify({ comments: [comment({})] }), { status: 200 });
        };
        const r = await fetchComments('KEY1', 'tok', fake);
        expect(r).toHaveLength(1);
        expect(seen).toEqual([{ url: 'https://api.figma.com/v1/files/KEY1/comments?as_md=true', token: 'tok' }]);
    });

    test('a 403 explains the token scope', async () => {
        const fake = async () => new Response('{"status":403,"err":"Invalid token"}', { status: 403 });
        await expect(fetchComments('KEY1', 'tok', fake)).rejects.toThrow('file_comments:read');
    });
});

describe('readFigmaToken', () => {
    test('prefers the env var, then the token file, else null', async () => {
        const { mkdtemp, writeFile, unlink, rmdir } = await import('node:fs/promises');
        const { tmpdir } = await import('node:os');
        const { join } = await import('node:path');
        const { readFigmaToken } = await import('./comments');
        const home = await mkdtemp(join(tmpdir(), 'appflow-token-'));
        expect(await readFigmaToken({ FIGMA_TOKEN: ' env-tok ', APPFLOW_HOME: home })).toBe('env-tok');
        expect(await readFigmaToken({ APPFLOW_HOME: home })).toBeNull();
        await writeFile(join(home, 'figma-token'), 'file-tok\n');
        expect(await readFigmaToken({ APPFLOW_HOME: home })).toBe('file-tok');
        await unlink(join(home, 'figma-token'));
        await rmdir(home);
    });
});

describe('postReply', () => {
    test('posts the message to the root thread with the token header', async () => {
        const { postReply } = await import('./comments');
        const seen: { url: string; method: string | undefined; token: string | null; body: unknown }[] = [];
        const fake = async (url: string | URL | Request, init?: RequestInit) => {
            seen.push({ url: String(url), method: init?.method, token: new Headers(init?.headers).get('X-Figma-Token'), body: JSON.parse(String(init?.body)) });
            return new Response(JSON.stringify({ id: '99', parent_id: '1', message: 'Done', created_at: '2026-11-26T12:00:00Z', resolved_at: null, user: { handle: 'Chris' }, client_meta: null }), { status: 200 });
        };
        const r = await postReply('KEY1', '1', 'Done', 'tok', fake);
        expect(r).toEqual({ id: '99', author: 'Chris', createdAt: '2026-11-26T12:00:00Z', message: 'Done' });
        expect(seen).toEqual([{ url: 'https://api.figma.com/v1/files/KEY1/comments', method: 'POST', token: 'tok', body: { message: 'Done', comment_id: '1' } }]);
    });

    test('a 403 explains the write scope', async () => {
        const { postReply } = await import('./comments');
        const fake = async () => new Response('{"status":403}', { status: 403 });
        await expect(postReply('KEY1', '1', 'x', 'tok', fake)).rejects.toThrow('file_comments:write');
    });

    test('a 400 says replies go on the root comment', async () => {
        const { postReply } = await import('./comments');
        const fake = async () => new Response('{"status":400,"err":"bad"}', { status: 400 });
        await expect(postReply('KEY1', '2', 'x', 'tok', fake)).rejects.toThrow('root comment');
    });
});
