/**
 * What the editor oracles share: the app shell a store runs in, and the comparison of a trace with what a model owes,
 * checkpoint by checkpoint. Nothing here imports the CMS.
 */
import { differs, type Observation, pass, type Verdict } from '@tanstack/oracles';
import { createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { vi } from 'vitest';

export const ORG = 'org_1';

/** An app shell in one org, on `path`: the `_app` layout's loader names the org, as the real shell does. */
export async function shell(path: string) {
  const root = createRootRoute();
  const app = createRoute({ getParentRoute: () => root, id: '_app', loader: () => ({ organization: { id: ORG } }) });
  const page = createRoute({ getParentRoute: () => app, path });
  const router = createRouter({ routeTree: root.addChildren([app.addChildren([page])]), history: createMemoryHistory({ initialEntries: [path] }) });
  await router.load();
  return router;
}

/** Lets every answer and the saves they chain finish, without moving the controlled clock. */
export async function settle() {
  for (let k = 0; k < 8; k++) await vi.advanceTimersByTimeAsync(0);
}

/** The value observed at `checkpoint`. */
export const seen = (trace: readonly Observation[], checkpoint: string) => trace.find((o) => o.checkpoint === checkpoint)?.value;

/** A copy of the trace with `value` observed at `checkpoint`: a wrong answer for a calibration. */
export const replaced = (checkpoint: string, value: unknown) => (trace: readonly Observation[]) =>
  trace.map((o) => (o.checkpoint === checkpoint ? { ...o, value } : o));

/** A check of one checkpoint against the model's value of the same name. */
export const checkAt =
  <O extends Record<string, unknown>>(checkpoint: keyof O & string, law: string) =>
  (_plan: unknown, trace: readonly Observation[], owed: O): Verdict =>
    differs(checkpoint, law, seen(trace, checkpoint), owed[checkpoint]) ?? pass;

/** A check of every checkpoint owed whose name starts with one of `kinds`, after a driver error it observed as `threw`. */
export const checkAll =
  (kinds: string[], law: string) =>
  (_plan: unknown, trace: readonly Observation[], owed: Map<string, unknown>): Verdict => {
    const threw = seen(trace, 'threw');
    if (threw !== undefined) return differs('threw', law, threw, undefined) ?? pass;
    for (const [checkpoint, expected] of owed) {
      if (!kinds.some((kind) => checkpoint.startsWith(`${kind} `))) continue;
      const verdict = differs(checkpoint, law, seen(trace, checkpoint), expected);
      if (verdict) return verdict;
    }
    return pass;
  };
