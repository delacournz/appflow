/** Pure helpers for flow group delivery scope: in scope (green) or deferred to a later milestone (orange, dashed). No `figma` global. */
import { MILESTONE_MAX, parseScope, type BuildStatus, type GroupScope } from './flowmeta';
import { BADGE_SPECS, type BadgeSpec } from './screen-status';

export { parseScope };
export type { GroupScope };

export const SCOPE_COLORS = { 'in-scope': '#1F9D55', deferred: '#F97316' } as const;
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

/** Tool input to a scope: undefined leaves it unchanged, null clears it, a kind string or `{ kind, milestone?, note? }` sets it. */
export function scopeFromInput(raw: unknown): ScopeInput {
    if (raw === undefined) return { ok: true, value: undefined };
    if (raw === null) return { ok: true, value: null };
    const o: Record<string, unknown> = typeof raw === 'string' ? { kind: raw } : typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
    if (o.kind === 'in-scope') {
        if (o.milestone !== undefined || o.note !== undefined) return { ok: false, error: 'scope milestone and note only go with kind "deferred".' };
        return { ok: true, value: { kind: 'in-scope' } };
    }
    if (o.kind !== 'deferred') return { ok: false, error: `Unknown scope ${JSON.stringify(raw)}. Use "in-scope", "deferred", { kind: "deferred", milestone?, note? } or null.` };
    const milestone = optText(o.milestone, 'milestone');
    if (!milestone.ok) return milestone;
    if (milestone.value && milestone.value.length > MILESTONE_MAX) return { ok: false, error: `scope.milestone must be at most ${MILESTONE_MAX} characters.` };
    const note = optText(o.note, 'note');
    if (!note.ok) return note;
    return { ok: true, value: { kind: 'deferred', milestone: milestone.value, note: note.value } };
}

/** A group's own scope, else its parent's. */
export function effectiveScope(group: { scope?: GroupScope; parentId?: string }, byId: ReadonlyMap<string, { scope?: GroupScope }>): GroupScope | undefined {
    if (group.scope) return group.scope;
    return group.parentId ? byId.get(group.parentId)?.scope : undefined;
}

/** Ids of the groups whose effective scope is deferred: their own, or a parent's when they have none. */
export function deferredGroupIds(groups: readonly { id: string; parentId?: string; scope?: GroupScope }[]): Set<string> {
    const byId = new Map(groups.map((g) => [g.id, g]));
    return new Set(groups.filter((g) => effectiveScope(g, byId)?.kind === 'deferred').map((g) => g.id));
}

export type ScopeLook = { stroke: string; dash: number[]; tag: string | null };

/** How a group's box is drawn for its scope: in scope a solid green line, deferred a dashed orange line plus a title tag. */
export function scopeLook(scope: GroupScope | undefined, style: { color: string; strokeWeight: number }): ScopeLook {
    if (!scope) return { stroke: style.color, dash: [], tag: null };
    if (scope.kind === 'in-scope') return { stroke: SCOPE_COLORS['in-scope'], dash: [], tag: null };
    return { stroke: SCOPE_COLORS.deferred, dash: [style.strokeWeight * 4, style.strokeWeight * 2], tag: DEFERRED_TAG };
}

const DEFERRED_SPEC: BadgeSpec = { text: DEFERRED_TAG, fill: hex(SCOPE_COLORS.deferred), textColor: hex('#1A1A1A') };

/** A screen's badge: Not built in a deferred group reads Deferred; Built and Drift keep their colours with a `· Deferred` suffix. */
export function badgeSpecFor(build: BuildStatus, deferred: boolean): BadgeSpec {
    const spec = BADGE_SPECS[build.status];
    if (!deferred) return spec;
    if (build.status === 'not-built') return DEFERRED_SPEC;
    return { ...spec, text: `${spec.text} · ${DEFERRED_TAG}` };
}
