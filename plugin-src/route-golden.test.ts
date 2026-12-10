import { describe, expect, test } from 'bun:test';

import type { GroupRect, StrokedBox } from './route-avoid';
import { planRoutes, type Endpoints, type Plan, type PlanConfig } from './route-plan';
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
