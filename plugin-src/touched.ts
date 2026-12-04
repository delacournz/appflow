import type { JsonObject, JsonValue } from '../shared/protocol';
import type { Dirty } from './board-ops';
import { rectOf, type Board } from './flow';
import type { Rect } from './rect';

/** Every mutating board reply carries this: the nodes the call really wrote, as node ids. `rippled` are arrows re-planned because they clashed. */
export type Touched = {
    screens: string[];
    arrows: string[];
    groups: string[];
    /** Groups none of the call's own screens belong to that were moved aside by a grown neighbour box. Also listed in `groups`. */
    pushed: string[];
    boardResized: boolean;
    rippled: string[];
};

export const emptyTouched = (): Touched => ({ screens: [], arrows: [], groups: [], pushed: [], boardResized: false, rippled: [] });

/** Arrows redrawn (`changed`) and re-planned (`rippled`) across every reroute pass of one call. */
export type Tally = { changed: Set<string>; rippled: Set<string> };

export const newTally = (): Tally => ({ changed: new Set(), rippled: new Set() });

const idsOf = (v: JsonValue | undefined): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Adds the arrows one `rerouteBoards` result redrew (`changed`) and re-planned (`rippled`). Returns the result so it can wrap a call. */
export function tallyReroute(tally: Tally | undefined, result: JsonObject): JsonObject {
    if (!tally) return result;
    for (const id of idsOf(result.changed)) tally.changed.add(id);
    for (const id of idsOf(result.rippled)) tally.rippled.add(id);
    return result;
}

/** The board background's frame, taken before a call so `boardResized` can tell whether it grew, shrank or moved. */
export const boardFrameOf = (board: Board): Rect => ({ ...rectOf(board.node) });

const moved = (a: Rect, b: Rect): boolean => Math.abs(a.x - b.x) > 0.5 || Math.abs(a.y - b.y) > 0.5 || Math.abs(a.width - b.width) > 0.5 || Math.abs(a.height - b.height) > 0.5;

type FitLike = { painted: readonly string[]; pushed: readonly string[] };

/**
 * The one builder of a reply's `touched`: screens and groups from the call's `dirty` set (which the refit extends with every
 * screen it moved and group it repainted) plus the last refit's painted and pushed groups, arrows and ripples from the reroute
 * tally, `boardResized` from comparing the background before and after.
 */
export function buildTouched(parts: { board: Board; before: Rect; dirty?: Dirty | null; fit?: FitLike | null; tally?: Tally | null; extraArrows?: readonly string[] }): Touched {
    const { board, before, dirty, fit, tally } = parts;
    const sorted = (xs: Iterable<string>): string[] => [...new Set(xs)].sort();
    return {
        screens: sorted(dirty?.screens ?? []),
        arrows: sorted([...(tally?.changed ?? []), ...(parts.extraArrows ?? [])]),
        groups: sorted([...(dirty?.groups ?? []), ...(fit?.painted ?? []), ...(fit?.pushed ?? [])]),
        pushed: sorted(fit?.pushed ?? []),
        boardResized: moved(before, rectOf(board.node)),
        rippled: sorted(tally?.rippled ?? []),
    };
}

/** Merges several summaries (several boards, or a tool's own plus a nested refit's). */
export function mergeTouched(...all: Touched[]): Touched {
    const union = (pick: (t: Touched) => string[]): string[] => [...new Set(all.flatMap(pick))].sort();
    return { screens: union((t) => t.screens), arrows: union((t) => t.arrows), groups: union((t) => t.groups), pushed: union((t) => t.pushed), boardResized: all.some((t) => t.boardResized), rippled: union((t) => t.rippled) };
}

export const touchedJson = (t: Touched): JsonObject => ({ screens: t.screens, arrows: t.arrows, groups: t.groups, pushed: t.pushed, boardResized: t.boardResized, rippled: t.rippled });
