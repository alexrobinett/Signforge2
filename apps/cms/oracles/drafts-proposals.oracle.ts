/**
 * This oracle owns what Reject, Keep and a Reject's Undo do to an agent's proposal in the spot and
 * playlist editors: the tool each sends, the toast each says, and the editor's read of the draft
 * again. It owns `src/state/proposals.ts#createProposalsSlice`.
 *
 * ```ts
 * rejectProposal(org, 'spot', id, 7)  // → revert_spot_draft { spotId, ifVersion: 7 }; "Rejected the agent's draft", with Undo
 * toast's Undo                        // → revert_spot_draft { spotId, ifVersion: the version the Reject answered }
 * rejectProposal(...)                 // → "The agent's draft is back", no Undo, when the revert put the agent's draft back
 * keepProposal(org, 'playlist', id, 4) // → keep_playlist_draft { playlistId, ifVersion: 4 }; "Kept the agent's draft"
 * any press while one runs            // → nothing, until the editor has read the draft again
 * ```
 *
 * Why does an Undo pressed at once not go at once? The Reject is still on its way until the editor
 * has read the draft again (#410): an Undo pressed meanwhile waits for that read, failed or not, and
 * then goes (#415), so it never acts on the version the Reject replaced. A failed read ends the action
 * as a read that succeeds does, and the press reports it (#415's test).
 *
 * Two parts decide each step. The action on its way: one at a time, from the press until the read
 * again ends. The org on screen: an answer, or an Undo, after the tab moved to another org says
 * nothing and reads nothing there.
 *
 * The laws, from #410 (its plan's step 5, "the CMS slice", and its review), #415, and the comments
 * on `showing`, `run` and `once` in src/state/proposals.ts:
 *
 * - sends (#410): Reject and Keep send their tool for the draft's kind with `ifVersion` the version
 *   shown, for the org pressed in; a Reject's Undo sends the revert at the version that Reject
 *   answered, once any read again ends, failed or not (#415).
 * - one at a time (#410, "a second press during the read again sends nothing"): no press sends
 *   anything while an action is on its way.
 * - says: each answer and refusal is said, with Undo only after a revert that rejected (#410: "Undo
 *   on Reject's toast"); nothing is said in an org the tab has left (#410: "a late answer says
 *   nothing in the other org"). Each toast's title, and that a refusal is said as one, is a new law
 *   for the owner to approve.
 * - reads again (#410): after each answer or refusal, the editor reads the draft again while the tab
 *   shows the org, and the action stays on its way until that read ends, failed or not.
 *
 * The model (`drafts-proposals-model.ts`) keeps the action on its way, the calls and reads waiting,
 * the latest Undo and the Undos waiting for a read. Histories take up to 16 steps: presses at small
 * versions, the tool's answers and refusals, reads finishing or failing, Undo, and leaving the org
 * and coming back. The driver stubs the tools and sonner, holds each call and read until the history
 * lets it go, and observes each step's calls, toasts, reads, `pending` and what a press reported.
 *
 * Limits. One org besides the one it leaves to; the proposal list's invalidation is not observed. A
 * read again fails only when a press of the history began its action: an Undo's own read failing
 * would reject a promise the toast drops. What the server does with the version is the server's
 * (`revert_*_draft`, `keep_*_draft`).
 */
import { type Observation, oracleProperty, pass, type Verdict, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createProposalsSlice, type ProposalsSlice } from '../src/state/proposals';
import type { AppState, StoreDeps } from '../src/state/store';
import { type Action, type History, type Kind, model, ORG, READ_FAILED, REFUSAL, type Step } from './drafts-proposals-model';
import { actionsUpTo, compareSteps, enter as prefixed, rec, settle, stepOracle, storeDeps, type Stubbed } from './drafts-steps';

// `test` pins ORACLE_SEED, but a bare `vitest run --config vitest.oracle.config.ts` draws a new one each run (checked
// 2026-12-03): this keeps that run the same; a nightly campaign sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

/** What the stubs saw this step, and the calls, reads and toasts' Undos they hold; `by` is who began the read's action. */
const fake = vi.hoisted((): Stubbed & { onScreen: string; reads: string[]; reading: { by: string; resolve: () => void; reject: (e: unknown) => void }[] } => ({
  onScreen: 'org_1',
  calls: [],
  held: [],
  by: 'undo',
  said: [],
  undos: [],
  reads: [],
  reading: [],
}));

vi.mock('~/lib/tools', async (original) => (await import('./drafts-steps')).withHeldCall(await original<object>(), fake));
vi.mock('sonner', async () => (await import('./drafts-steps')).toastInto(fake));
vi.mock('~/lib/live', async (original) => ({ ...(await original<typeof import('../src/lib/live')>()), orgOnScreen: () => fake.onScreen }));
vi.mock('~/server/proposals.functions', () => ({ getProposal: async () => null }));
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));

/** What the proposals slice is, and reads of the rest of the store, as the app store has it. */
type Store = Pick<AppState, keyof ProposalsSlice | 'reloadSpot' | 'reloadPlaylist'>;
/**
 * The slice built on that store, typed without a cast: a method's parameters are compared both ways,
 * and the app store's `set` and `get` cover this one's. (`as` is not allowed here, and oracle-gaps
 * cannot load `createAppStore`.)
 */
interface Slices {
  proposals(set: StoreApi<Store>['setState'], get: StoreApi<Store>['getState'], deps: StoreDeps): ProposalsSlice;
}
const slices: Slices = { proposals: createProposalsSlice };

const on = fc.constantFrom<Kind>('spot', 'playlist');
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constantFrom('reject' as const, 'keep' as const), on, version: fc.integer({ min: 1, max: 4 }) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('answer' as const), rejected: fc.boolean(), now: fc.integer({ min: 5, max: 9 }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuse' as const) }) },
  { weight: 3, arbitrary: fc.record({ kind: fc.constant('read' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('fail-read' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('undo' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('leave' as const) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('back' as const) }) },
);
const MAX = 16;
const historyArb: fc.Arbitrary<History> = actionsUpTo(actionArb, MAX);

/** The driver: the real slice, its tools and reads held until the history lets each go; after each step every pending turn runs. */
async function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  Object.assign(fake, { onScreen: ORG, calls: [], held: [], by: 'undo', said: [], undos: [], reads: [], reading: [] });
  /** Who began the action whose call was answered last: its read again is that action's. */
  let answered = 'undo';
  const read = (kind: Kind) => (_orgId: string, id: string) =>
    new Promise<void>((resolve, reject) => {
      fake.reads.push(`${kind}:${id}`);
      fake.reading.push({ by: answered, resolve, reject });
    });
  const deps = storeDeps();
  const store = createStore<Store>()((set, get) => ({ ...slices.proposals(set, get, deps), reloadSpot: read('spot'), reloadPlaylist: read('playlist') }));
  const threw: string[] = [];
  /** A press of the history: its call goes now, so it is the press's; any other call is a toast's Undo. */
  const press = (go: () => Promise<void>) => {
    fake.by = 'press';
    try {
      go().catch((e: unknown) => threw.push(String(e)));
    } finally {
      fake.by = 'undo';
    }
  };
  const next = () => {
    const h = fake.held.shift();
    if (h) answered = h.by;
    return h;
  };
  for (const [i, a] of plan.actions.entries()) {
    let pending: unknown;
    try {
      const s = store.getState();
      const id = a.kind === 'reject' || a.kind === 'keep' ? (a.on === 'spot' ? 'spt_1' : 'pls_1') : '';
      if (a.kind === 'reject') press(() => s.rejectProposal(ORG, a.on, id, a.version));
      else if (a.kind === 'keep') press(() => s.keepProposal(ORG, a.on, id, a.version));
      else if (a.kind === 'answer') next()?.resolve({ spot: { version: a.now }, playlist: { version: a.now }, rejected: a.rejected });
      else if (a.kind === 'refuse') next()?.reject(new Error(REFUSAL));
      else if (a.kind === 'read') fake.reading.shift()?.resolve();
      else if (a.kind === 'fail-read') {
        if (fake.reading[0]?.by === 'press') fake.reading.shift()?.reject(new Error(READ_FAILED));
      } else if (a.kind === 'undo') fake.undos.at(-1)?.();
      else fake.onScreen = a.kind === 'leave' ? 'org_2' : ORG;
      await settle();
      pending = store.getState().proposals.pending;
    } catch (err) {
      threw.push(String(err));
    }
    observe(`step ${i}`, { calls: fake.calls.splice(0), said: fake.said.splice(0), reads: fake.reads.splice(0), pending, threw: threw.splice(0) });
  }
}

const SOURCE = '#410, plan step 5 and its review; #415; src/state/proposals.ts, the comments on showing, run and once';
const LIMITS =
  'One org besides the one the tab leaves to; the proposal list’s invalidation is not observed; a read again fails only for an action a press of the history began.';

const stepOf = (trace: readonly Observation[], i: number) => rec(trace.find((o) => o.checkpoint === `step ${i}`)?.value);

const compare = (law: string, part: (s: Step) => unknown, seen: (o: Record<string, unknown>) => unknown) =>
  compareSteps<Step, History>(law, part, seen, (s) => s.threw);

/** One at a time, as a relation on the trace: a press made while the step before left an action pending sends nothing. */
const checkOneAtATime = (plan: History, trace: readonly Observation[]): Verdict => {
  for (const [i, a] of plan.actions.entries()) {
    if (i === 0 || (a.kind !== 'reject' && a.kind !== 'keep')) continue;
    const before = stepOf(trace, i - 1).pending;
    const calls = stepOf(trace, i).calls;
    if (before !== null && Array.isArray(calls) && calls.length > 0)
      return violation(`step ${i}`, `a ${a.kind} pressed while ${String(before)} ran sent ${calls.length} call(s)`, 'one at a time');
  }
  return pass;
};

const r = (on: Kind, version: number): Action => ({ kind: 'reject', on, version });
const ANSWER = (rejected: boolean, now: number): Action => ({ kind: 'answer', rejected, now });
const READ: Action = { kind: 'read' };
const UNDO: Action = { kind: 'undo' };
const enter = (prefix: Action[]) => prefixed(MAX, prefix);
const constructed = [
  {
    name: 'Undo while the Reject is read again',
    enters: ['Undo waits for the read'],
    build: enter([r('spot', 2), ANSWER(true, 6), UNDO, READ, ANSWER(false, 7), READ]),
  },
  {
    name: 'Undo while the Reject is read again, and the read fails (#415)',
    enters: ['Undo after a failed read'],
    build: enter([r('spot', 2), ANSWER(true, 6), UNDO, { kind: 'fail-read' }, ANSWER(false, 7), READ]),
  },
  {
    name: 'a press while one runs',
    enters: ['pressed while one runs'],
    build: enter([r('playlist', 1), { kind: 'keep', on: 'spot', version: 3 }, ANSWER(true, 5), READ]),
  },
  { name: "the agent's draft back", enters: ["the agent's draft back"], build: enter([r('spot', 4), ANSWER(false, 5), READ]) },
  {
    name: 'answered after leaving',
    enters: ['answered after leaving'],
    build: enter([r('spot', 1), { kind: 'leave' }, ANSWER(true, 5), { kind: 'back' }, UNDO]),
  },
];
const shared = stepOracle(historyArb, constructed, model, driver);

/** A corrupted step: the first step whose part `key` is not empty, with `change` applied. */
const corruptFirst = (key: string, change: (v: unknown) => unknown) => (trace: readonly Observation[]) => {
  const o = trace.find((x) => {
    const v = rec(x.value)[key];
    return Array.isArray(v) ? v.length > 0 : v !== null && v !== undefined;
  });
  return o && trace.map((x) => (x === o ? { ...x, value: { ...rec(x.value), [key]: change(rec(x.value)[key]) } } : x));
};

oracleProperty({
  id: 'proposals.sends',
  law: {
    statement:
      'Reject and Keep send revert_*_draft and keep_*_draft for the draft’s kind and id with ifVersion the version shown, for the org pressed in; a Reject’s Undo sends the revert at the version that Reject answered, at once or, while an action is still on its way, once it ends, its read again failed or not.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: ['src/state/proposals.ts#createProposalsSlice'],
  ...shared,
  check: compare(
    'sends',
    (s) => s.calls,
    (o) => o.calls,
  ),
  calibrations: [
    {
      name: 'an Undo at the version shown, not the one the Reject made',
      law: 'sends',
      history: { constructed: 'Undo while the Reject is read again' },
      corrupt: (trace) => {
        const o = trace.find((x) => x.checkpoint === 'step 3');
        return (
          o &&
          trace.map((x) =>
            x === o ? { ...x, value: { ...rec(x.value), calls: [{ name: 'revert_spot_draft', input: { spotId: 'spt_1', ifVersion: 2 }, orgId: ORG }] } } : x,
          )
        );
      },
    },
  ],
});

oracleProperty({
  id: 'proposals.one-at-a-time',
  law: {
    statement: 'No press sends anything while a Reject, Keep or Undo is on its way, until the editor has read the draft again.',
    authority: `${SOURCE} ("a second press during the read again sends nothing")`,
    limits: LIMITS,
  },
  owns: ['src/state/proposals.ts#createProposalsSlice'],
  ...shared,
  check: checkOneAtATime,
  calibrations: [
    {
      name: 'a Keep sent while the Reject runs',
      law: 'one at a time',
      history: { constructed: 'a press while one runs' },
      corrupt: (trace) => {
        const o = trace.find((x) => x.checkpoint === 'step 1');
        return o && trace.map((x) => (x === o ? { ...x, value: { ...rec(x.value), calls: [{ name: 'keep_spot_draft', input: {}, orgId: ORG }] } } : x));
      },
    },
  ],
});

oracleProperty({
  id: 'proposals.says',
  law: {
    statement:
      'Each answer and refusal is said: "Rejected the agent’s draft" with Undo after a revert that rejected, "The agent’s draft is back" after one that put it back, "Kept the agent’s draft" after a Keep, and as a refusal "Not rejected" or "Not kept" with the refusal’s words; nothing is said in an org the tab has left.',
    authority: `${SOURCE} ("Undo on Reject's toast"; "a late answer says nothing in the other org"); the titles, and a refusal said as one: new law, owner approves`,
    limits: LIMITS,
  },
  owns: ['src/state/proposals.ts#createProposalsSlice'],
  ...shared,
  check: compare(
    'says',
    (s) => s.said,
    (o) => (Array.isArray(o.said) ? o.said.map((x: unknown) => Object.fromEntries(Object.entries(rec(x)).filter(([, v]) => v !== undefined))) : o.said),
  ),
  calibrations: [
    {
      name: 'a Reject that put the agent’s draft back offering Undo',
      law: 'says',
      history: { constructed: "the agent's draft back" },
      corrupt: corruptFirst('said', (v) => (Array.isArray(v) ? v.map((x: unknown) => ({ ...rec(x), undo: true })) : v)),
    },
  ],
});

oracleProperty({
  id: 'proposals.reads-again',
  law: {
    statement:
      'After each answer or refusal the editor reads the draft again while the tab shows the org, and the action stays on its way (pending) until that read ends, failed or not, a failure reported by its press; in an org the tab has left it reads nothing and ends at once.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: ['src/state/proposals.ts#createProposalsSlice'],
  ...shared,
  check: compare(
    'reads again',
    (s) => ({ reads: s.reads, pending: s.pending }),
    (o) => ({ reads: o.reads, pending: o.pending }),
  ),
  calibrations: [
    {
      name: 'pending cleared before the read ends',
      law: 'reads again',
      history: { constructed: "the agent's draft back" },
      corrupt: corruptFirst('pending', () => null),
    },
  ],
});
