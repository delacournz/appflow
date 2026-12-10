/**
 * A stamp on an arrow that remembers "this drawn route is the best the planner found for exactly these ends and this
 * board": an arrow that still crosses a screen or group box (no route avoids it) would otherwise be planned from scratch on
 * every pass. A stamp holds a hash of everything the plan depended on, so it goes stale the moment a screen, group, end or
 * the line itself moves. Pure, no `figma` global.
 */
import type { Pt, Rect } from './route';
import type { GroupRect, StrokedBox } from './route-avoid';
import type { Endpoints } from './route-plan';

/** What is stored on the arrow group. `warning` is what the planner said about the line, replayed while the stamp holds. */
export type PlanStamp = { v: 1; key: string; warning?: string };

/** The board-wide inputs of a plan: obstacles and spacing. */
export type BoardPlanInputs = { gutter: number; rowGap: number; screens: readonly Rect[]; groups: readonly GroupRect[]; boxes?: readonly StrokedBox[]; titles?: readonly Rect[] };

/** Two 32-bit FNV-1a hashes over the text, as hex: 64 bits, so two different boards do not meet in practice. */
function hash(text: string): string {
    let a = 0x811c9dc5;
    let b = 0x01000193 ^ text.length;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = Math.imul(a ^ c, 0x01000193) >>> 0;
        b = Math.imul(b + c + (b >>> 13), 0x85ebca6b) >>> 0;
    }
    return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

const n1 = (n: number): number => Math.round(n * 10) / 10;
const rectText = (r: Rect): string => `${n1(r.x)},${n1(r.y)},${n1(r.width)},${n1(r.height)}`;
const ptText = (p: Pt): string => `${n1(p.x)},${n1(p.y)}`;

/** Fingerprint of every obstacle and spacing a plan reads. */
export function boardFingerprint(inputs: BoardPlanInputs): string {
    const parts = [
        `g${n1(inputs.gutter)}r${n1(inputs.rowGap)}`,
        ...inputs.screens.map(rectText),
        '|',
        ...inputs.groups.map((g) => `${rectText(g.box)}/${rectText(g.title)}`),
        '|',
        ...(inputs.boxes ?? []).map((b) => `${rectText(b)}w${b.strokeWeight ?? ''}`),
        '|',
        ...(inputs.titles ?? []).map(rectText),
    ];
    return hash(parts.join(';'));
}

/** The key a stamp must carry to hold: the board, this arrow's ends and label limit, and the route as drawn. */
export function stampKey(board: string, ends: Endpoints, limit: number | undefined, points: readonly Pt[], dot: Pt): string {
    const trigger = ends.trigger ? rectText(ends.trigger) : ends.triggerMissing ? 'gone' : '-';
    const text = [board, rectText(ends.source), rectText(ends.target), trigger, ends.exit, limit === undefined ? '-' : n1(limit), points.map(ptText).join(' '), ptText(dot)].join('#');
    return hash(text);
}

export const stampJson = (stamp: PlanStamp): string => JSON.stringify(stamp);

/** The stamp in `raw`, or null when it is empty or not one of ours. */
export function parseStamp(raw: string): PlanStamp | null {
    if (!raw) return null;
    try {
        const v: unknown = JSON.parse(raw);
        if (typeof v !== 'object' || v === null) return null;
        const o = v as Record<string, unknown>;
        if (o.v !== 1 || typeof o.key !== 'string') return null;
        return { v: 1, key: o.key, ...(typeof o.warning === 'string' && o.warning ? { warning: o.warning } : {}) };
    } catch {
        return null;
    }
}
