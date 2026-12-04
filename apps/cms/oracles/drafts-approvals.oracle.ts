/**
 * This oracle owns what deciding a publish request sends (#115): the approval held to exactly what
 * its confirmation showed, a decline and its Undo, an approval's Undo, and one decision at a time. It
 * owns `src/state/approvals.ts`'s `approveRequest`, `declineRequest` and `reopenRequest`.
 *
 * ```ts
 * askApprove(item)               // → the confirmation opens
 * approveRequest(org, { check }) // → it closes; approve_publish_request { publishRequestId, ifScreens: the screens shown, ifDefault: the default shown, allowSample: exactly the samples listed }
 * approval's Undo                // → rollBackTo(the publish before, undoing the one made), only when it reached a screen
 * an approval that publishes nothing // → said as approved, with no Undo
 * declineRequest(org, id)        // → decline_publish_request { publishRequestId }; its Undo → reopen_publish_request
 * any decision while one runs    // → nothing
 * ```
 *
 * What does an approval acknowledge? Only the sample text the confirmation listed (#392): with none
 * listed it sends no `allowSample` at all, so a spot that gains sample text since is refused rather
 * than published with it.
 *
 * Two parts decide each step. The confirmation: the check the person saw, frozen when Approve was
 * pressed (review of #409), whose screens, default and samples the approval sends as conditions. The
 * decision on its way: one at a time, until its answer or refusal.
 *
 * The laws, from #115, #392, #409 and the opening comment of src/state/approvals.ts:
 *
 * - approve (#409, #392): an approval sends the request's id, `ifScreens` the ids of the screens
 *   shown in order, `ifDefault` the default shown, and `allowSample` exactly the samples listed, or
 *   none when none are.
 * - one at a time (new law, owner approves): each decision sends its own tool for its request, and no
 *   Approve, Decline or decline's Undo sends anything while a decision is on its way.
 * - undo (#115, #409, M3-18): a decline offers Undo, which puts the request back; an approval offers
 *   Undo, a roll back to the publish before it, only when it published to at least one screen after
 *   an earlier publish; an approval the server took is said as one, a refusal as a refusal.
 * - closes (new law, owner approves; #409 says "a card is not kept on the page after its decision"):
 *   the confirmation closes as its approval is sent.
 *
 * The model (`drafts-approvals-model.ts`) is a step function over the decision on its way, the calls waiting and the
 * latest Undo. Histories take up to 12 steps over two requests: Approve in a confirmation showing
 * any screens, default and samples, Decline, the tool's answers (an approval publishing nothing, or
 * to zero, one or two screens, after an earlier publish or the first) and refusals, and Undo. The
 * driver stubs the tools and sonner, holds each call until the history lets it go, and observes each
 * step's calls, toasts (their Undo, and whether each says a refusal), roll backs and confirmation.
 *
 * Limits. The stage players (`attachApprovalStage`) and the toasts' words are not covered; the queue's
 * refresh is not observed.
 */
import { type Observation, oracleProperty } from '@tanstack/oracles';
import fc from 'fast-check';
import { vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createApprovalsSlice } from '../src/state/approvals';
import type { AppState, StoreDeps } from '../src/state/store';
import { type Action, type History, model, type Sample, type Step } from './drafts-approvals-model';
import { actionsUpTo, compareSteps, enter as prefixed, rec, settle, stepOracle, storeDeps, type Stubbed } from './drafts-steps';

// `test` pins ORACLE_SEED, but a bare `vitest run --config vitest.oracle.config.ts` draws a new one each run (checked
// 2026-12-03): this keeps that run the same; a nightly campaign sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

const ORG = 'org_1';

const fake = vi.hoisted((): Stubbed & { rollBacks: unknown[] } => ({ calls: [], held: [], by: '', said: [], undos: [], rollBacks: [] }));
vi.mock('sonner', async () => (await import('./drafts-steps')).toastInto(fake));
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/lib/tools', async (original) => (await import('./drafts-steps')).withHeldCall(await original<object>(), fake));
vi.mock('~/queries/spots', () => ({ assetsQuery: () => ({}), spotPreviewQuery: () => ({}), templatesQuery: () => ({}) }));

/** What an approval reads of the confirmation's check. */
interface Shown {
  check: { request: { id: string }; screens: { id: string }[]; defaultPlaylistId: string | null; samples: Sample[] };
}
/** The approvals state, and what the slice reads of the rest of the store, as the app store has them. */
type Store = Pick<AppState, 'approvals' | 'rollBackTo'>;
/**
 * The slice on a store of its own, typed without a cast: a method's parameters are compared both ways, so the slice's
 * actions take the parts of an item they read, and the app store's `set` and `get` cover this one's.
 */
interface Slices {
  approvals(
    set: StoreApi<Store>['setState'],
    get: StoreApi<Store>['getState'],
    deps: StoreDeps,
  ): {
    approvals: Store['approvals'];
    askApprove(item: Shown): void;
    approveRequest(orgId: string, item: Shown): Promise<void>;
    declineRequest(orgId: string, requestId: string): Promise<void>;
  };
}
const slices: Slices = { approvals: createApprovalsSlice };

const request = fc.constantFrom('req_1', 'req_2');
const sample = fc.record({ spotId: fc.constantFrom('spt_1', 'spt_2'), version: fc.integer({ min: 1, max: 3 }), fields: fc.subarray(['title', 'items']) });
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  {
    weight: 3,
    arbitrary: fc.record({
      kind: fc.constant('approve' as const),
      request,
      screens: fc.subarray(['scr_1', 'scr_2', 'scr_3']),
      defaultPlaylistId: fc.constantFrom(null, 'pls_1'),
      samples: fc.array(sample, { maxLength: 2 }),
    }),
  },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('decline' as const), request }) },
  {
    weight: 3,
    arbitrary: fc.record({ kind: fc.constant('answer' as const), screens: fc.integer({ min: 0, max: 2 }), previous: fc.boolean(), published: fc.boolean() }),
  },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant('refuse' as const) }) },
  { weight: 2, arbitrary: fc.record({ kind: fc.constant('undo' as const) }) },
);
const MAX = 12;
const historyArb: fc.Arbitrary<History> = actionsUpTo(actionArb, MAX);

/** The driver: the real slice, its tools held until the history lets each go; after each step every pending turn runs. */
async function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  Object.assign(fake, { calls: [], held: [], said: [], undos: [], rollBacks: [] });
  const deps = storeDeps();
  const store = createStore<Store & ReturnType<Slices['approvals']>>()((set, get) => ({
    ...slices.approvals(set, get, deps),
    rollBackTo: async (_orgId, publish, undoing) => void fake.rollBacks.push({ publish, undoing }),
  }));
  let revision = 1;
  const threw: string[] = [];
  for (const [i, a] of plan.actions.entries()) {
    let confirming: unknown;
    try {
      const s = store.getState();
      if (a.kind === 'approve') {
        // The confirmation opens on the request as checked, and Approve approves what it shows.
        s.askApprove({
          check: { request: { id: a.request }, screens: a.screens.map((id) => ({ id })), defaultPlaylistId: a.defaultPlaylistId, samples: a.samples },
        });
        const shown = store.getState().approvals.confirming;
        if (shown) s.approveRequest(ORG, shown).catch((e: unknown) => threw.push(String(e)));
      } else if (a.kind === 'decline') s.declineRequest(ORG, a.request).catch((e: unknown) => threw.push(String(e)));
      else if (a.kind === 'answer') {
        const h = fake.held.shift();
        // Each approval answered makes the next publish.
        if (h?.name === 'approve_publish_request') revision += 1;
        const made = a.published ? { id: `pub_${revision}`, revision, screens: a.screens, previousId: a.previous ? 'pub_before' : null } : null;
        h?.resolve({ published: { publish: made }, request: { requestedBy: { kind: 'agent' } } });
      } else if (a.kind === 'refuse') fake.held.shift()?.reject(new Error('Refused.'));
      else fake.undos.at(-1)?.();
      await settle();
      confirming = store.getState().approvals.confirming !== null;
    } catch (err) {
      threw.push(String(err));
    }
    observe(`step ${i}`, {
      calls: fake.calls.splice(0),
      said: fake.said.splice(0).map((x) => ({ undo: x.undo, refused: x.refused })),
      rollBacks: fake.rollBacks.splice(0),
      confirming,
      threw: threw.splice(0),
    });
  }
}

const compare = (law: string, part: (s: Step) => unknown, seen: (o: Record<string, unknown>) => unknown) => compareSteps<Step, History>(law, part, seen);

const SOURCE = '#115; #392; #409 and its review; src/state/approvals.ts, opening comment and ApprovalsSlice.approveRequest';
const LIMITS = 'Two requests; no Cancel in the confirmation; the stage players, the toasts’ words and the queue’s refresh are not covered.';

const approve = (samples: Sample[]): Action => ({ kind: 'approve', request: 'req_1', screens: ['scr_2', 'scr_1'], defaultPlaylistId: 'pls_1', samples });
const enter = (prefix: Action[]) => prefixed(MAX, prefix);
const constructed = [
  {
    name: 'an approval acknowledging samples',
    enters: ['samples acknowledged'],
    build: enter([approve([{ spotId: 'spt_1', version: 2, fields: ['title'] }])]),
  },
  {
    name: 'a decline, then its Undo',
    enters: ['a decline with Undo'],
    build: enter([{ kind: 'decline', request: 'req_2' }, { kind: 'answer', screens: 0, previous: false, published: false }, { kind: 'undo' }]),
  },
  {
    name: 'an approval with Undo',
    enters: ['an approval with Undo'],
    build: enter([approve([]), { kind: 'answer', screens: 2, previous: true, published: true }, { kind: 'undo' }]),
  },
  {
    name: 'an approval that publishes nothing',
    enters: ['an approval that publishes nothing'],
    build: enter([approve([]), { kind: 'answer', screens: 0, previous: true, published: false }]),
  },
  { name: 'a decline while an approval runs', enters: ['pressed while one runs'], build: enter([approve([]), { kind: 'decline', request: 'req_2' }]) },
];
const shared = stepOracle(historyArb, constructed, model, driver);

const corruptStep = (i: number, key: string, value: unknown) => (trace: readonly Observation[]) =>
  trace.map((o) => (o.checkpoint === `step ${i}` ? { ...o, value: { ...rec(o.value), [key]: value } } : o));

oracleProperty({
  id: 'approvals.approve',
  law: {
    statement:
      'An approval sends approve_publish_request with the request’s id, ifScreens the ids of the screens its confirmation showed, in order, ifDefault the default it showed, and allowSample exactly the samples it listed (spot, version, fields), or no allowSample when it listed none.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: ['src/state/approvals.ts#approveRequest'],
  ...shared,
  check: compare(
    'approve',
    (s) => s.calls.filter((c) => c.name === 'approve_publish_request'),
    (o) => (Array.isArray(o.calls) ? o.calls.filter((c: unknown) => rec(c).name === 'approve_publish_request') : o.calls),
  ),
  calibrations: [
    {
      name: 'samples acknowledged that were not listed',
      law: 'approve',
      history: { constructed: 'an approval with Undo' },
      corrupt: corruptStep(0, 'calls', [
        { name: 'approve_publish_request', input: { publishRequestId: 'req_1', ifScreens: ['scr_2', 'scr_1'], ifDefault: 'pls_1', allowSample: [] } },
      ]),
    },
  ],
});

oracleProperty({
  id: 'approvals.one-at-a-time',
  law: {
    statement:
      'Each decision sends its own tool for its request (approve_, decline_ or reopen_publish_request with its publishRequestId), and no Approve, Decline or decline’s Undo sends anything while a decision is on its way, until its answer or refusal.',
    authority: `${SOURCE}: new law, owner approves`,
    limits: LIMITS,
  },
  owns: ['src/state/approvals.ts#approveRequest', 'src/state/approvals.ts#declineRequest', 'src/state/approvals.ts#reopenRequest'],
  ...shared,
  check: compare(
    'one at a time',
    (s) => s.calls,
    (o) => o.calls,
  ),
  calibrations: [
    {
      name: 'a decline sent while the approval runs',
      law: 'one at a time',
      history: { constructed: 'a decline while an approval runs' },
      corrupt: corruptStep(1, 'calls', [{ name: 'decline_publish_request', input: {} }]),
    },
  ],
});

oracleProperty({
  id: 'approvals.undo',
  law: {
    statement:
      'A decline offers Undo, which sends reopen_publish_request for that request; an approval offers Undo only when it published to at least one screen after an earlier publish, and its Undo rolls back to that publish (revision before), undoing the one made; an approval the server took, a publish or none, is said as one; a refusal is said as a refusal and offers none.',
    authority: `${SOURCE}; M3-18`,
    limits: LIMITS,
  },
  owns: ['src/state/approvals.ts#approveRequest', 'src/state/approvals.ts#declineRequest', 'src/state/approvals.ts#reopenRequest'],
  ...shared,
  check: compare(
    'undo',
    (s) => ({ said: s.said, rollBacks: s.rollBacks, reopens: s.calls.filter((c) => c.name === 'reopen_publish_request') }),
    (o) => ({
      said: o.said,
      rollBacks: o.rollBacks,
      reopens: Array.isArray(o.calls) ? o.calls.filter((c: unknown) => rec(c).name === 'reopen_publish_request') : o.calls,
    }),
  ),
  calibrations: [
    {
      name: 'an approval’s Undo that rolls back nothing',
      law: 'undo',
      history: { constructed: 'an approval with Undo' },
      corrupt: corruptStep(2, 'rollBacks', []),
    },
    {
      name: 'an approval that publishes nothing said as refused',
      law: 'undo',
      history: { constructed: 'an approval that publishes nothing' },
      corrupt: corruptStep(1, 'said', [{ undo: false, refused: true }]),
    },
  ],
});

oracleProperty({
  id: 'approvals.closes',
  law: {
    statement: 'The confirmation closes as its approval is sent; it stays open while a decision on its way keeps Approve from sending.',
    authority: `${SOURCE} (#409: "a card is not kept on the page after its decision"): new law, owner approves`,
    limits: LIMITS,
  },
  owns: ['src/state/approvals.ts#approveRequest'],
  ...shared,
  check: compare(
    'closes',
    (s) => s.confirming,
    (o) => o.confirming,
  ),
  calibrations: [
    { name: 'the confirmation left open', law: 'closes', history: { constructed: 'an approval with Undo' }, corrupt: corruptStep(0, 'confirming', true) },
  ],
});
