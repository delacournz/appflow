/** Pure helpers for flow group delivery scope: confirmed (solid green), wip (dashed orange) or deferred to a later milestone (dotted red). No `figma` global. */
import { MILESTONE_MAX, parseScope, type BuildStatus, type GroupScope, type Rgb } from './flowmeta';
import { BADGE_SPECS, type BadgeSpec } from './screen-status';

export { parseScope };
export type { GroupScope };

export const SCOPE_COLORS = { confirmed: '#1F9D55', wip: '#F97316', deferred: '#DC2626' } as const;
/** Text of the tag in a wip group's title bar. */
export const WIP_TAG = 'WIP';
/** Text of the tag in a deferred group's title bar and of a deferred screen's badge. */
export const DEFERRED_TAG = 'Deferred';

const hex = (h: string) => ({ r: parseInt(h.slice(1, 3), 16) / 255, g: parseInt(h.slice(3, 5), 16) / 255, b: parseInt(h.slice(5, 7), 16) / 255 });

export type ScopeInput = { ok: true; value: GroupScope | null | undefined } | { ok: false; error: string };

const optText = (v: unknown, field: string): { ok: true; value: string | null } | { ok: false; error: string } => {
    if (v === undefined || v === null) return { ok: true, value: null };
    if (typeof v !== 'string') return { ok: false, error: `scope.${field} must be a string.` };
    const t = v.trim();
    return { ok: true, value: t || null };
};

/** Tool input to a scope: undefined leaves it unchanged, null clears it, a kind string or `{ kind, milestone?, note? }` sets it. `in-scope` is a legacy alias of `confirmed`; `milestone` goes only with deferred, `note` with wip or deferred. */
export function scopeFromInput(raw: unknown): ScopeInput {
    if (raw === undefined) return { ok: true, value: undefined };
    if (raw === null) return { ok: true, value: null };
    const o: Record<string, unknown> = typeof raw === 'string' ? { kind: raw } : typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (o.kind === 'confirmed' || o.kind === 'in-scope') {
        if (o.milestone !== undefined || o.note !== undefined) return { ok: false, error: 'scope milestone and note only go with kind "deferred" (note also with "wip").' };
        return { ok: true, value: { kind: 'confirmed' } };
    }
    if (o.kind === 'wip') {
        if (o.milestone !== undefined) return { ok: false, error: 'scope milestone only goes with kind "deferred".' };
        const note = optText(o.note, 'note');
        if (!note.ok) return note;
        return { ok: true, value: { kind: 'wip', note: note.value } };
    }
    if (o.kind !== 'deferred') return { ok: false, error: `Unknown scope ${JSON.stringify(raw)}. Use "confirmed", "wip", "deferred", { kind: "wip", note? }, { kind: "deferred", milestone?, note? } or null ("in-scope" is a legacy alias of "confirmed").` };
    const milestone = optText(o.milestone, 'milestone');
    if (!milestone.ok) return milestone;
    if (milestone.value && milestone.value.length > MILESTONE_MAX) return { ok: false, error: `scope.milestone must be at most ${MILESTONE_MAX} characters.` };
    const note = optText(o.note, 'note');
    if (!note.ok) return note;
    return { ok: true, value: { kind: 'deferred', milestone: milestone.value, note: note.value } };
}

/** A group's own scope, else the nearest ancestor's that has one (a parent loop ends the search). */
export function effectiveScope(group: { scope?: GroupScope; parentId?: string }, byId: ReadonlyMap<string, { scope?: GroupScope; parentId?: string }>): GroupScope | undefined {
    if (group.scope) return group.scope;
    const seen = new Set<string>();
    for (let up = group.parentId; up && !seen.has(up); up = byId.get(up)?.parentId) {
        seen.add(up);
        const scope = byId.get(up)?.scope;
        if (scope) return scope;
    }
    return undefined;
}

/** Ids of the groups whose effective scope is deferred: their own, or the nearest ancestor's when they have none. */
export function deferredGroupIds(groups: readonly { id: string; parentId?: string; scope?: GroupScope }[]): Set<string> {
    const byId = new Map(groups.map((g) => [g.id, g]));
    return new Set(groups.filter((g) => effectiveScope(g, byId)?.kind === 'deferred').map((g) => g.id));
}

/** `tagText` is the hex colour of the title tag's label, readable on `stroke`. */
export type ScopeLook = { stroke: string; dash: number[]; tag: string | null; tagText: string };

/** How a group's box is drawn for its scope: confirmed a solid green line, wip a dashed orange line with a WIP tag, deferred a dotted red line with a Deferred tag. */
export function scopeLook(scope: GroupScope | undefined, style: { color: string; strokeWeight: number }): ScopeLook {
    const sw = style.strokeWeight;
    if (!scope) return { stroke: style.color, dash: [], tag: null, tagText: '#1A1A1A' };
    if (scope.kind === 'confirmed') return { stroke: SCOPE_COLORS.confirmed, dash: [], tag: null, tagText: '#1A1A1A' };
    if (scope.kind === 'wip') return { stroke: SCOPE_COLORS.wip, dash: [sw * 4, sw * 2], tag: WIP_TAG, tagText: '#1A1A1A' };
    return { stroke: SCOPE_COLORS.deferred, dash: [sw * 1, sw * 2], tag: DEFERRED_TAG, tagText: '#FFFFFF' };
}

const DEFERRED_SPEC: BadgeSpec = { text: DEFERRED_TAG, fill: hex(SCOPE_COLORS.deferred), textColor: hex('#FFFFFF') };

/** A screen's badge: Not built in a deferred group reads Deferred (red, white text); Built and Drift keep their colours with a `· Deferred` suffix. WIP never changes a badge. */
export function badgeSpecFor(build: BuildStatus, deferred: boolean): BadgeSpec {
    const spec = BADGE_SPECS[build.status];
    if (!deferred) return spec;
    if (build.status === 'not-built') return DEFERRED_SPEC;
    return { ...spec, text: `${spec.text} · ${DEFERRED_TAG}` };
}

const FILL_EPSILON = 0.002;

/** Whether a drawn badge must be redrawn to match `spec`: its text differs, or its pill fill is unreadable or differs by more than ~0.002 per channel (same text can change colour, e.g. Deferred orange to red). */
export function badgeNeedsRedraw(current: { text: string; fill: Rgb | null }, spec: BadgeSpec): boolean {
    if (current.text !== spec.text || !current.fill) return true;
    return Math.abs(current.fill.r - spec.fill.r) > FILL_EPSILON || Math.abs(current.fill.g - spec.fill.g) > FILL_EPSILON || Math.abs(current.fill.b - spec.fill.b) > FILL_EPSILON;
}
