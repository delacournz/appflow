import { describe, expect, test } from 'bun:test';

import type { GroupRect, StrokedBox } from './route-avoid';
import type { DrawnRoute } from './route-diff';
import { planRoutes, planRoutesSticky, planRoutesStickyTask, planRoutesTask, type Endpoints, type Plan, type PlanConfig } from './route-plan';
import type { Rect } from './route';
import golden from './test-fixtures/route-golden.json';

/**
 * Golden master for the router: two boards of 200 screens, 23 groups (3 nested) and 115 arrows, captured from the plugin
 * before any speed work. A change to how arrows are planned must keep every route, label limit and warning identical.
 * The fixture is inputs (`cfg`, `items`) plus the plans they produced; regenerate it only for an intended routing change.
 */
type Scenario = { name: string; cfg: { gutter: number; rowGap: number; screens: Rect[]; limits: (number | null)[]; boxes: StrokedBox[]; titles: Rect[]; groups: GroupRect[] }; items: { id: string; ends: Endpoints }[]; plans: Plan[] };
const scenarios = golden as unknown as Scenario[];

const configOf = (s: Scenario): PlanConfig => ({ ...s.cfg, limits: s.cfg.limits.map((l) => l ?? undefined) });
/** The captured plans went through JSON, which turns `undefined` limits and optional fields into absent ones. */
const normal = (plans: readonly Plan[]): Plan[] => JSON.parse(JSON.stringify(plans)) as Plan[];

describe('planRoutes golden master', () => {
    test('fixture holds both boards at 200 screens and 23 groups', () => {
        expect(scenarios).toHaveLength(2);
        for (const s of scenarios) {
            expect(s.cfg.screens).toHaveLength(200);
            expect(s.cfg.groups).toHaveLength(23);
            expect(s.items).toHaveLength(115);
        }
    });

    for (const s of scenarios) {
        test(`${s.name}: every route, warning and error matches the capture`, () => {
            expect(normal(planRoutes(configOf(s), s.items))).toEqual(s.plans);
        });
    }
});

describe('planRoutes performance', () => {
    test('115 arrows across 200 screens and 23 groups plan in a generous budget', () => {
        for (const s of scenarios) {
            const start = performance.now();
            planRoutes(configOf(s), s.items);
            const ms = performance.now() - start;
            console.log(`perf: ${s.name}: ${s.items.length} arrows planned in ${ms.toFixed(0)} ms`);
            expect(ms).toBeLessThan(2000);
        }
    });
});

describe('planRoutesSticky on a settled board', () => {
    const settled = scenarios[0] as Scenario;
    const hints = new Map(settled.plans.flatMap((p) => (p.route ? [[p.id, { points: p.route.points, dot: p.route.dot } as DrawnRoute] as const] : [])));
    const best = (run: () => unknown): number => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); run(); return performance.now() - t; }));

    test('keeps almost every drawn arrow and plans far less than the whole board', () => {
        const cfg = configOf(settled);
        const sticky = planRoutesSticky(cfg, settled.items, hints);
        expect(sticky.kept.length).toBeGreaterThanOrEqual(Math.floor(settled.items.length * 0.8));
        const incremental = best(() => planRoutesSticky(cfg, settled.items, hints));
        const full = best(() => planRoutes(cfg, settled.items));
        console.log(`perf: settled board, ${sticky.kept.length}/${settled.items.length} arrows kept: incremental ${incremental.toFixed(1)} ms, full ${full.toFixed(1)} ms`);
        expect(incremental).toBeLessThan(full);
    });

    test('naming one arrow as changed plans that arrow and keeps the rest', () => {
        const id = (settled.items[7] as { id: string }).id;
        const sticky = planRoutesSticky(configOf(settled), settled.items, hints, new Set([id]));
        expect(sticky.kept).not.toContain(id);
        expect(sticky.rippled).toEqual([]);
    });
});

describe('planning as a cooperative task', () => {
    for (const s of scenarios) {
        test(`${s.name}: yields often, never holds the thread long, and returns the same plans`, () => {
            const task = planRoutesTask(configOf(s), s.items);
            let steps = 0;
            let longest = 0;
            let last = performance.now();
            let step = task.next();
            for (;;) {
                const now = performance.now();
                longest = Math.max(longest, now - last);
                last = now;
                if (step.done) break;
                steps++;
                step = task.next();
            }
            console.log(`perf: ${s.name}: ${steps} yields, longest chunk ${longest.toFixed(1)} ms`);
            expect(steps).toBeGreaterThan(s.items.length);
            expect(longest).toBeLessThan(40);
            expect(normal(step.value)).toEqual(s.plans);
        });
    }

    test('sticky planning is a task too and keeps the same arrows', () => {
        const s = scenarios[0] as Scenario;
        const hints = new Map(s.plans.flatMap((p) => (p.route ? [[p.id, { points: p.route.points, dot: p.route.dot } as DrawnRoute] as const] : [])));
        const task = planRoutesStickyTask(configOf(s), s.items, hints);
        let step = task.next();
        while (!step.done) step = task.next();
        expect(step.value.kept).toEqual(planRoutesSticky(configOf(s), s.items, hints).kept);
    });
});
