import type { Pt, Route } from './route';

/** Positions closer than this are the same: Figma rounds stored coordinates, so a redraw can differ by float noise. */
export const SAME_TOLERANCE = 0.5;

export type DrawnRoute = { points: readonly Pt[]; dot: Pt };

const near = (a: Pt, b: Pt, tol: number): boolean => Math.abs(a.x - b.x) <= tol && Math.abs(a.y - b.y) <= tol;

/**
 * True when the drawn vector points and start dot already match the planned route within `tol`, so redrawing would
 * only add a Figma version entry. The label anchor follows from the route, so it is not compared.
 */
export function sameRoute(drawn: DrawnRoute | null, planned: Pick<Route, 'points' | 'dot'>, tol: number = SAME_TOLERANCE): boolean {
    if (!drawn || drawn.points.length !== planned.points.length) return false;
    if (!near(drawn.dot, planned.dot, tol)) return false;
    return planned.points.every((p, i) => near(drawn.points[i] as Pt, p, tol));
}

/** The part of a vector network the router writes: lines and chevron sub-paths, never regions. */
export type NetworkLike = {
    vertices: readonly { x: number; y: number; strokeCap?: string; strokeJoin?: string; cornerRadius?: number }[];
    segments: readonly { start: number; end: number }[];
    regions?: readonly unknown[];
};

/**
 * True when a vector already holds the network about to be written (same vertices within `tol`, same caps, joins and corner
 * radii, same segments), so setting it again would only rebuild the path and add a version entry.
 */
export function sameNetwork(drawn: NetworkLike, planned: NetworkLike, tol: number = SAME_TOLERANCE): boolean {
    if (drawn.regions?.length || planned.regions?.length) return false;
    if (drawn.vertices.length !== planned.vertices.length || drawn.segments.length !== planned.segments.length) return false;
    const vertices = planned.vertices.every((p, i) => {
        const d = drawn.vertices[i];
        return !!d && near(d, p, tol) && d.strokeCap === p.strokeCap && d.strokeJoin === p.strokeJoin && d.cornerRadius === p.cornerRadius;
    });
    return vertices && planned.segments.every((p, i) => drawn.segments[i]?.start === p.start && drawn.segments[i]?.end === p.end);
}
