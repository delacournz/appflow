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
