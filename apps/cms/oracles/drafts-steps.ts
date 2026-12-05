/**
 * What the drafts oracles share: a store's dependencies, settling every pending turn between steps,
 * the tool and toast stubs of the step-by-step store oracles (`drafts-proposals.oracle.ts`,
 * `drafts-approvals.oracle.ts`), and comparing each step's observation with the model's. Registers
 * no test.
 */
import { createRootRoute, createRouter } from '@tanstack/react-router';
import { QueryClient } from '@tanstack/react-query';
import { differs, type Observation, pass, type Verdict } from '@tanstack/oracles';
import fc from 'fast-check';
import type { StoreDeps } from '../src/state/store';

/** An observed value's fields, or none. */
export const rec = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? Object.fromEntries(Object.entries(v)) : {});

/** A real router and Query client: the slice reads the org on screen through a stubbed `orgOnScreen`. */
export const storeDeps = (): StoreDeps => ({ router: createRouter({ routeTree: createRootRoute() }), queryClient: new QueryClient() });

/** Lets every pending turn run, so a step is observed settled, never mid-race. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

/** What the tool and toast stubs saw this step, and the calls and toasts' Undos they hold. */
export interface Stubbed {
  calls: { name: string; input: unknown; orgId?: unknown }[];
  /** Each call on its way, with who sent it (`by`, as the driver set it when the call went). */
  held: { name: string; by: string; resolve: (v: unknown) => void; reject: (e: unknown) => void }[];
  by: string;
  said: { title: string; description?: unknown; undo: boolean; refused: boolean }[];
  undos: (() => void)[];
}

/** `~/lib/tools` with `callTool` held until the history answers or refuses it; the org it names, when it names one. */
export const withHeldCall = <T extends object>(tools: T, fake: Stubbed) => ({
  ...tools,
  callTool: (name: string, input: unknown, orgId?: string) =>
    new Promise((resolve, reject) => {
      fake.calls.push({ name, input, ...(orgId === undefined ? {} : { orgId }) });
      fake.held.push({ name, by: fake.by, resolve, reject });
    }),
});

/** sonner's `toast`, recording each toast's title, words, whether it is a refusal (`toast.error`) and its Undo. */
export const toastInto = (fake: Stubbed) => {
  const say = (refused: boolean) => (title: string, options?: { description?: unknown; action?: { onClick: () => void } }) => {
    fake.said.push({ title, description: options?.description, undo: options?.action !== undefined, refused });
    if (options?.action) fake.undos.push(options.action.onClick);
  };
  return { toast: Object.assign(say(false), { error: say(true), success: say(false) }) };
};

/** Histories of up to `max` actions. */
export const actionsUpTo = <A>(action: fc.Arbitrary<A>, max: number) => fc.record({ actions: fc.array(action, { maxLength: max, size: 'max' }) });

/** A step oracle's histories, model, driver and reach: its states are the ones its constructed histories enter. */
export const stepOracle = <H, E extends { reach: Set<string> }, C extends { enters: string[] }>(
  arbitrary: fc.Arbitrary<H>,
  constructed: C[],
  model: (h: H) => E,
  driver: (h: H, observe: (checkpoint: string, value: unknown) => void) => Promise<void>,
) => ({
  histories: { arbitrary, runs: 100, fixedSeeds: [20261203], states: constructed.flatMap((c) => c.enters), constructed },
  model,
  driver,
  reached: (_h: H, _t: readonly Observation[], e: E) => e.reach,
});

/** A constructed history: `prefix`, which enters a state, then the generated history, cut to the grammar's length. */
export const enter =
  <A>(max: number, prefix: A[]) =>
  (h: { actions: A[] }) => ({ actions: [...prefix, ...h.actions].slice(0, max) });

/** Compares one part of each step (`step i`) with the model's, and what threw with what the model says throws (nothing, unless `threw` says). */
export const compareSteps =
  <S, P extends { actions: { kind: string }[] }>(
    law: string,
    part: (s: S) => unknown,
    seen: (o: Record<string, unknown>) => unknown,
    threw: (s: S) => string[] = () => [],
  ) =>
  (plan: P, trace: readonly Observation[], expected: { steps: S[] }): Verdict => {
    for (const [i, want] of expected.steps.entries()) {
      const got = rec(trace.find((o) => o.checkpoint === `step ${i}`)?.value);
      const verdict = differs(`step ${i} (${plan.actions[i]?.kind})`, law, { part: seen(got), threw: got.threw }, { part: part(want), threw: threw(want) });
      if (verdict) return verdict;
    }
    return pass;
  };
