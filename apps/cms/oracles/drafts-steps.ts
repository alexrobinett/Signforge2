/**
 * What the step-by-step store oracles share (`drafts-proposals.oracle.ts`, `drafts-approvals.oracle.ts`):
 * a store's dependencies, settling every pending turn between steps, and comparing each step's
 * observation with the model's. Registers no test.
 */
import { createRootRoute, createRouter } from '@tanstack/react-router';
import { QueryClient } from '@tanstack/react-query';
import { differs, type Observation, pass, type Verdict } from '@tanstack/oracles';
import type { StoreDeps } from '../src/state/store';

/** An observed value's fields, or none. */
export const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v)) : {});

/** A real router and Query client: the slice reads the org on screen through a stubbed `orgOnScreen`. */
export const storeDeps = (): StoreDeps => ({ router: createRouter({ routeTree: createRootRoute() }), queryClient: new QueryClient() });

/** Lets every pending turn run, so a step is observed settled, never mid-race. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** A constructed history: `prefix`, which enters a state, then the generated history, cut to the grammar's length. */
export const enter =
  <A>(max: number, prefix: A[]) =>
  (h: { actions: A[] }) => ({ actions: [...prefix, ...h.actions].slice(0, max) });

/** Compares one part of each step (`step i`) with the model's, and that no step threw. */
export const compareSteps =
  <S, P extends { actions: { kind: string }[] }>(law: string, part: (s: S) => unknown, seen: (o: Record<string, unknown>) => unknown) =>
  (plan: P, trace: readonly Observation[], expected: { steps: S[] }): Verdict => {
    for (const [i, want] of expected.steps.entries()) {
      const got = rec(trace.find((o) => o.checkpoint === `step ${i}`)?.value);
      const verdict = differs(`step ${i} (${plan.actions[i]?.kind})`, law, { part: seen(got), threw: got.threw }, { part: part(want), threw: [] });
      if (verdict) return verdict;
    }
    return pass;
  };
