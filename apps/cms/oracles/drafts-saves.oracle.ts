/**
 * This oracle owns what a versioned draft sends and shows while two forms of one page edit one record
 * and someone else saves it too: each save the server receives, and each form's state, text, error
 * and shown value after every action. It owns `src/state/versioned-draft.ts#createVersionedDrafts`,
 * `#shown`, `#draftError` and `#savesWaiting`.
 *
 * ```ts
 * drafts.save('a')        // → sends a's latest text with ifVersion = the version it builds on
 * drafts.save('a')        // → while a's save is on its way and a was typed in since: one follow-up, after it
 * drafts.save('b')        // → waits for a's saves, then sends on the version a's save made: no conflict
 * drafts.save('a')        // → refused as stale when someone else saved since: a keeps its text, shows
 *                         //   "This changed since you opened it." and sends nothing more until Reload
 * draft.state.kind        // → 'saved' only while the server holds exactly that text at that version
 * savesWaiting()          // → true while any form's text is not saved
 * ```
 *
 * Why does a form whose own save never conflicted end up stale? Form b asked to save while a's save
 * was on its way, then someone else saved, and a's save landed after: b's save still goes on the
 * version a's save made, which is behind theirs, so the server refuses it and b keeps its text.
 *
 * Three parts decide each answer. The record's lane: its saves go one at a time, in the order asked,
 * each with its draft's text as it is when it goes. The version a draft builds on: the page's when
 * the draft started, moved on by each save of the record answered since, from either form. The flight:
 * a draft's run of saves from a Save until it lands, with at most one follow-up for newer text.
 *
 * The laws, from GLOSSARY.md (Versioned draft), apps/cms/README.md (State, rule 3) and the opening
 * comment of src/state/versioned-draft.ts:
 *
 * - sends: every save the server receives carries its form's text as it stood when the save went,
 *   and as `ifVersion` the version the draft builds on.
 * - one at a time: the server never holds two unanswered saves of the record.
 * - state: after every action, each form's draft is editing, saving, saved, refused or stale as the
 *   facts say, with the text typed (a stale or refused draft keeps it) and the refusal's or conflict's
 *   words.
 * - saved is true: a draft that says saved holds what the server has for its form at its version.
 * - shown: the form shows its draft's text, or the record once the page has read past a saved draft;
 *   and typing there starts from what it shows.
 * - waiting: closing the tab warns exactly while some form's draft is not saved: editing, invalid,
 *   saving, refused or stale.
 * - switch: no draft outlives an org switch (the owner's decision of 2026-12-03; README rule 3 covers
 *   an answer after it): once `switchOrg` has switched, no form has a draft and nothing is waiting.
 *
 * The model (`drafts-saves-model.ts`) keeps what was typed, sent, answered and refused, and reads each
 * state from those facts. Histories take up to 24 actions over two forms: typing (an invalid edit
 * too), an edit to the open draft, opening a form, Save, the server's answer, an answer whose later
 * step fails after the write (`moved`), another refusal, someone else's save, the record deleted, a
 * refetch, Reload, the tab leaving the org and coming back, and a switch from the org switcher, which
 * ends a history. Constructed histories enter a
 * follow-up, a conflict, the other form's save moving a draft on, typing past a saved draft that
 * someone else's save overtook, a save again after a refusal, and an answer after Reload. The driver
 * observes each save the fake server receives, then each form after the action settles. The check
 * compares at those checkpoints.
 *
 * Limits. One record and two forms of it: lanes of different records are not generated. No creates or
 * idempotency keys (`put`, `create`), autosave, or `forget`. A save is answered with the page holding
 * the record as saved, in the org on screen; someone else's save reaches the page only by a refetch.
 * While the tab shows another org the person only saves.
 */
import { differs, type Observation, oracleProperty, pass, type Verdict, violation } from '@tanstack/oracles';
import fc from 'fast-check';
import { vi } from 'vitest';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { Refusal } from '../src/lib/tools';
import { createOrgsSlice, type OrgsSlice } from '../src/state/orgs';
import type { AppState, StoreDeps } from '../src/state/store';
import { createVersionedDrafts, draftError, type Drafts, forgetDrafts, type Saved, savesWaiting, shown } from '../src/state/versioned-draft';
import {
  type Action,
  DELETED,
  type Expected,
  type Form,
  FORMS,
  type FormView,
  type History,
  invalid,
  LATER_STEP,
  model,
  REFUSED,
  resolve,
  type Sent,
  type View,
} from './drafts-saves-model';
import { rec, settle, storeDeps } from './drafts-steps';

// `test` pins ORACLE_SEED, but a bare `vitest run --config vitest.oracle.config.ts` draws a new one each run (checked
// 2026-12-03): this keeps that run the same; a nightly campaign sets ORACLE_SEED itself.
process.env.ORACLE_SEED ??= '20261204';

/** The org the tab shows: the switcher's switch moves it. */
const tab = vi.hoisted(() => ({ org: 'org_1' }));
vi.mock('~/lib/orgs', () => ({ switchOrganization: async (_router: unknown, id: string) => void (tab.org = id), createOrganization: async () => undefined }));

/** The orgs slice, and what it reads of the rest of the store, as the app store has it: the other stores' forgetting is not this oracle's. */
type OrgsStore = Pick<AppState, keyof OrgsSlice | 'forgetAgentDrawer' | 'cancelPublishAll' | 'dropSampleCheck' | 'forgetOrgSettings'>;
/** The slice built on that store, typed without a cast: a method's parameters are compared both ways. */
interface Slices {
  orgs(set: StoreApi<OrgsStore>['setState'], get: StoreApi<OrgsStore>['getState'], deps: StoreDeps): OrgsSlice;
}
const slices: Slices = { orgs: createOrgsSlice };

const ORG = 'org_1';
const RECORD = 'settings';

const form = fc.constantFrom<Form>('a', 'b');
const on = <K extends Action['kind']>(kind: K) => fc.constant(kind);
const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 5, arbitrary: fc.record({ kind: on('type'), form }) },
  { weight: 1, arbitrary: fc.record({ kind: on('bad'), form }) },
  { weight: 1, arbitrary: fc.record({ kind: on('update'), form }) },
  { weight: 1, arbitrary: fc.record({ kind: on('open'), form }) },
  { weight: 4, arbitrary: fc.record({ kind: on('save'), form }) },
  { weight: 4, arbitrary: fc.record({ kind: on('answer') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('partial') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('refuse') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('theirs') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('delete') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('read') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('reload'), form }) },
  { weight: 1, arbitrary: fc.record({ kind: on('leave') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('back') }) },
  { weight: 1, arbitrary: fc.record({ kind: on('switch') }) },
);
const MAX = 24;
const historyArb: fc.Arbitrary<History> = fc.record({ actions: fc.array(actionArb, { maxLength: MAX, size: 'max' }) });

type Held = Sent & { resolve: (s: Saved<{ text: string }>) => void; reject: (e: unknown) => void; moved: (version: number) => void };

/**
 * The driver: the real module, with a fake server that holds each save until `answer`, `partial` or
 * `refuse` lets it go. The server applies a save whose `ifVersion` is the record's version, refuses
 * any other as stale (`packages/tools` README, Conditional updates), and refuses every save once the
 * record is deleted as not found, which this store's `gone` reads as the record gone. A save answered
 * in the org on screen reads the record as saved before it resolves, as every store's save does. After
 * each action it lets every pending turn run, so it observes the settled state, never a race; an error
 * production throws, or a save that rejects, is observed with the action.
 */
async function driver(plan: History, observe: (checkpoint: string, value: unknown) => void) {
  let drafts: Drafts<{ text: string }> = {};
  const server = { version: 1, fields: { a: '', b: '' }, deleted: false };
  /** The record at each version, for the law that a saved draft is the record. */
  const history: Record<number, { a: string; b: string }> = { 1: { ...server.fields } };
  let page = { version: 1, fields: { ...server.fields } };
  const read = () => (page = { version: server.version, fields: { ...server.fields } });
  tab.org = ORG;
  const orgs = createStore<OrgsStore>()((set, get) => ({
    ...slices.orgs(set, get, storeDeps()),
    forgetAgentDrawer: () => undefined,
    cancelPublishAll: () => undefined,
    dropSampleCheck: () => undefined,
    forgetOrgSettings: () => undefined,
  }));
  const held: Held[] = [];
  let ids = 0;
  let step = 0;
  let sent = 0;
  const threw: string[] = [];
  const module = createVersionedDrafts<{ text: string }>({
    state: { read: () => drafts, write: (change) => (drafts = change(drafts)) },
    save: ({ key, draft, moved }) =>
      new Promise((resolve, reject) => {
        const f: Form = key === 'a' ? 'a' : 'b';
        observe(`send ${step}.${sent++}`, { form: f, ifVersion: draft.version, text: draft.edit.text, holding: held.length });
        held.push({ form: f, ifVersion: draft.version ?? -1, text: draft.edit.text, resolve, reject, moved });
      }),
    makeId: () => `id_${++ids}`,
    currentOrg: () => tab.org,
    clock: { now: () => 0, after: () => () => undefined },
    invalid: (d) => invalid(d.edit.text),
    gone: (refusal) => refusal.code === 'not_found',
  });
  /** The server's verdict on the held save's versioned write: a refusal, or the version it made. */
  const write = (h: Held) => {
    if (server.deleted) return new Refusal('not_found', DELETED);
    if (h.ifVersion !== server.version) return new Refusal('conflict', 'stale', { version: server.version });
    server.fields[h.form] = h.text;
    server.version += 1;
    history[server.version] = { ...server.fields };
    return server.version;
  };
  try {
    // Every store's drafts from earlier histories go, so `savesWaiting` reads only this one's.
    forgetDrafts();
  } catch (err) {
    threw.push(String(err));
  }
  const start = (f: Form) => ({ orgId: ORG, record: RECORD, version: page.version, edit: { text: page.fields[f] } });
  for (const [i, a] of plan.actions.entries()) {
    step = i;
    sent = 0;
    try {
      switch (a.kind) {
        case 'type':
        case 'bad':
          module.edit(a.form, start(a.form), (e) => ({ text: `${e.text}${a.kind === 'bad' ? '!' : `${a.form}${i}`}` }));
          break;
        case 'update':
          module.update(a.form, (e) => ({ text: `${e.text}${a.form}${i}` }));
          break;
        case 'open':
          module.open(a.form, start(a.form));
          break;
        case 'save':
          module.save(a.form, undefined).catch((err: unknown) => threw.push(`save rejected: ${String(err)}`));
          break;
        case 'answer':
        case 'partial': {
          const h = held.shift();
          if (!h) break;
          const made = write(h);
          if (typeof made !== 'number') h.reject(made);
          else if (a.kind === 'partial') {
            h.moved(made);
            h.reject(new Refusal('invalid_input', LATER_STEP));
          } else {
            if (tab.org === ORG) read();
            // Form a's save answers with the version, as the spot editor's does; form b's moves it itself and answers
            // without one, as the settings forms' do.
            if (h.form === 'a') h.resolve({ version: made });
            else {
              h.moved(made);
              h.resolve({});
            }
          }
          break;
        }
        case 'refuse':
          held.shift()?.reject(new Refusal('invalid_input', REFUSED));
          break;
        case 'theirs':
          if (server.deleted) break;
          server.fields.a += 'T';
          server.version += 1;
          history[server.version] = { ...server.fields };
          break;
        case 'delete':
          server.deleted = true;
          break;
        case 'read':
          read();
          break;
        case 'reload':
          module.drop(a.form);
          read();
          break;
        case 'leave':
          tab.org = 'org_2';
          break;
        case 'back':
          tab.org = ORG;
          read();
          break;
        case 'switch':
          await orgs.getState().switchOrg({ id: 'org_3', name: 'Harbor' }, 'switcher');
          break;
      }
    } catch (err) {
      threw.push(String(err));
    }
    await settle();
    const view = (f: Form) => {
      const d = drafts[f];
      return {
        kind: d?.state.kind ?? null,
        text: d?.edit.text ?? null,
        version: d?.version ?? null,
        error: d ? draftError(d.state) : null,
        shown: (shown(d, page.version) ?? { text: page.fields[f] }).text,
        // What the server held for this form at the draft's version, for the law that saved is true.
        record: d?.version != null ? (history[d.version]?.[f] ?? null) : null,
      };
    };
    let seen: unknown;
    try {
      seen = { a: view('a'), b: view('b'), waiting: savesWaiting() };
    } catch (err) {
      threw.push(String(err));
    }
    observe(`after ${i}`, { ...rec(seen), threw: threw.splice(0) });
  }
}

const SOURCE =
  'GLOSSARY.md (Versioned draft); apps/cms/README.md, State, rule 3; src/state/versioned-draft.ts, opening comment and the comments on Draft, edit, save and drop';
const LIMITS =
  'One record and two forms of it; no creates or idempotency keys (put, create), autosave, or forget. A save is answered with the page holding the record as saved, in the org on screen; someone else’s save reaches the page only by a refetch. While the tab shows another org the person only saves.';

const afterOf = (trace: readonly Observation[], i: number) => trace.find((o) => o.checkpoint === `after ${i}`)?.value;
const sendsOf = (trace: readonly Observation[], i: number) => trace.filter((o) => o.checkpoint.startsWith(`send ${i}.`)).map((o) => o.value);

/** The parts of an observation a law compares. */
const pick = (v: unknown, keys: readonly string[]) => (typeof v === 'object' && v !== null ? Object.fromEntries(keys.map((k) => [k, rec(v)[k]])) : v);

function compareViews(law: string, keys: readonly (keyof FormView)[]) {
  return (plan: History, trace: readonly Observation[], expected: Expected): Verdict => {
    for (const [i, want] of expected.views.entries()) {
      const got = afterOf(trace, i);
      for (const f of FORMS) {
        const actual = typeof got === 'object' && got !== null && f in got ? Reflect.get(got, f) : undefined;
        const verdict = differs(`after ${i} (${plan.actions[i]?.kind}) form ${f}`, law, pick(actual, keys), pick(want[f], keys));
        if (verdict) return verdict;
      }
    }
    return pass;
  };
}

const checkSends = (plan: History, trace: readonly Observation[], expected: Expected): Verdict => {
  for (const [i, want] of expected.sends.entries()) {
    const got = sendsOf(trace, i).map((v) => pick(v, ['form', 'ifVersion', 'text']));
    const verdict = differs(`sends while ${i} (${plan.actions[i]?.kind}) settled`, 'sends', got, want satisfies Sent[]);
    if (verdict) return verdict;
  }
  return pass;
};

/** One at a time: a save arrives only while the server holds none. A relation on the trace; it needs no model. */
const checkOneAtATime = (_plan: History, trace: readonly Observation[]): Verdict => {
  for (const o of trace) {
    if (!o.checkpoint.startsWith('send ')) continue;
    const holding = typeof o.value === 'object' && o.value !== null ? Reflect.get(o.value, 'holding') : undefined;
    if (holding !== 0) return violation(o.checkpoint, `a save arrived while the server held ${String(holding)}`, 'one at a time');
  }
  return pass;
};

/** Saved is true: a second formulation, from the server's own record of each version rather than from the model. */
const checkSavedIsTrue = (_plan: History, trace: readonly Observation[]): Verdict => {
  for (const o of trace) {
    if (!o.checkpoint.startsWith('after ')) continue;
    for (const f of FORMS) {
      const v = typeof o.value === 'object' && o.value !== null ? Reflect.get(o.value, f) : undefined;
      if (typeof v !== 'object' || v === null || Reflect.get(v, 'kind') !== 'saved') continue;
      const verdict = differs(`${o.checkpoint} form ${f}`, 'saved is true', Reflect.get(v, 'text'), Reflect.get(v, 'record'));
      if (verdict) return verdict;
    }
  }
  return pass;
};

/** The draft's state, text, version and words, and that no action threw. */
const checkState = (plan: History, trace: readonly Observation[], expected: Expected): Verdict => {
  for (const o of trace) {
    const threw = o.checkpoint.startsWith('after ') && typeof o.value === 'object' && o.value !== null ? Reflect.get(o.value, 'threw') : [];
    const verdict = differs(o.checkpoint, 'state', threw, []);
    if (verdict) return verdict;
  }
  return compareViews('state', ['kind', 'text', 'version', 'error'])(plan, trace, expected);
};

const checkWaiting = (_plan: History, trace: readonly Observation[], expected: Expected): Verdict => {
  for (const [i, want] of expected.views.entries()) {
    const got = afterOf(trace, i);
    const verdict = differs(
      `after ${i}`,
      'waiting',
      typeof got === 'object' && got !== null ? Reflect.get(got, 'waiting') : undefined,
      (want satisfies View).waiting,
    );
    if (verdict) return verdict;
  }
  return pass;
};

const t = (f: Form): Action => ({ kind: 'type', form: f });
const s = (f: Form): Action => ({ kind: 'save', form: f });
const ANSWER: Action = { kind: 'answer' };
/** Prefixes that enter each state, followed by the generated history, cut to the grammar's length. */
const enter = (prefix: Action[]) => (h: History) => ({ actions: [...prefix, ...h.actions].slice(0, MAX) });
const constructed = [
  { name: 'a follow-up', enters: ['follow-up'], build: enter([t('a'), s('a'), t('a'), s('a'), ANSWER, ANSWER]) },
  { name: 'a conflict', enters: ['conflict'], build: enter([t('a'), { kind: 'theirs' }, s('a'), ANSWER]) },
  { name: 'moved on by the other form', enters: ['moved on by the other form'], build: enter([t('a'), t('b'), s('a'), s('b'), ANSWER, ANSWER]) },
  {
    name: 'typed past a saved draft',
    enters: ['typed past a saved draft'],
    build: enter([t('b'), s('b'), ANSWER, { kind: 'theirs' }, { kind: 'read' }, t('b'), s('b'), ANSWER]),
  },
  { name: 'saved again after a refusal', enters: ['saved again after a refusal'], build: enter([t('a'), s('a'), { kind: 'refuse' }, t('a'), s('a'), ANSWER]) },
  {
    name: 'answered after Reload',
    enters: ['answered after Reload'],
    build: enter([t('a'), s('a'), { kind: 'reload', form: 'a' }, t('a'), s('a'), ANSWER, ANSWER]),
  },
  { name: 'invalid, not sent', enters: ['invalid not sent'], build: enter([t('b'), { kind: 'bad', form: 'b' }, s('b'), t('b'), s('b'), ANSWER]) },
  { name: 'the record deleted', enters: ['gone'], build: enter([t('a'), s('a'), { kind: 'delete' }, ANSWER, t('a'), s('a')]) },
  {
    name: 'answered after leaving the org',
    enters: ['ended while away'],
    build: enter([t('a'), t('b'), s('a'), s('b'), { kind: 'leave' }, ANSWER, s('a'), { kind: 'back' }]),
  },
  { name: 'a later step refused', enters: ['later step refused'], build: enter([t('a'), t('b'), s('a'), { kind: 'partial' }, s('b'), ANSWER]) },
  { name: 'invalid at its turn', enters: ['invalid at its turn'], build: enter([t('a'), t('b'), s('a'), s('b'), { kind: 'bad', form: 'b' }, ANSWER]) },
  {
    name: 'dropped before its turn',
    enters: ['dropped before its turn'],
    build: enter([t('a'), t('b'), s('a'), s('b'), { kind: 'reload', form: 'b' }, ANSWER]),
  },
  {
    name: 'a later step refused while away',
    enters: ['later step refused while away'],
    build: enter([t('a'), t('b'), s('a'), { kind: 'leave' }, { kind: 'partial' }, { kind: 'back' }, s('b'), ANSWER]),
  },
  { name: 'a switch with drafts open', enters: ['switched org'], build: enter([t('a'), s('a'), t('b'), { kind: 'switch' }]) },
  {
    name: 'opened and saved unchanged',
    enters: ['opened and saved unchanged'],
    build: enter([{ kind: 'open', form: 'b' }, s('b'), { kind: 'update', form: 'a' }, ANSWER]),
  },
];

/** The hook: b waits on a's save, someone else saves, a's lands, and b's goes on a's version and is refused. */
const fixed = [
  {
    name: "b's save goes on a's version, behind theirs",
    history: { actions: [t('a'), t('b'), s('a'), s('b'), { kind: 'theirs' }, ANSWER, ANSWER] } satisfies History,
  },
];

const histories = {
  arbitrary: historyArb,
  runs: 100,
  fixedSeeds: [20261203],
  states: constructed.flatMap((c) => c.enters),
  measured: [],
  constructed,
  fixed,
};
const shared = {
  histories,
  resolve,
  model,
  driver,
  reached: (_plan: History, _trace: readonly Observation[], expected: Expected) => expected.reach,
};

/** A corrupted observation: the first `after` checkpoint where a form has a draft, with its field changed. */
const corruptForm = (field: string, value: unknown) => (trace: readonly Observation[]) => {
  const i = trace.findIndex((o) => o.checkpoint.startsWith('after ') && typeof o.value === 'object' && o.value !== null && Reflect.get(o.value, 'a') !== null);
  const o = trace[i];
  if (!o || typeof o.value !== 'object' || o.value === null) return undefined;
  return trace.map((x, j) => (j === i ? { ...x, value: { ...rec(o.value), a: { ...rec(rec(o.value).a), [field]: value } } } : x));
};

oracleProperty({
  id: 'drafts.sends',
  law: {
    statement:
      'Every save the server receives carries its form’s text as it stood when the save went, and as ifVersion the version the draft builds on: the page’s when the draft started, moved on by each save of the record answered since, from either form.',
    authority: `${SOURCE}; packages/tools README, Conditional updates`,
    limits: LIMITS,
  },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: checkSends,
  calibrations: [
    {
      name: 'the follow-up sent on the version before its save',
      law: 'sends',
      history: { constructed: 'a follow-up' },
      corrupt: (trace) => {
        const sends = trace.filter((o) => o.checkpoint.startsWith('send '));
        const second = sends[1];
        if (!second || typeof second.value !== 'object' || second.value === null) return undefined;
        return trace.map((o) => (o === second ? { ...o, value: { ...rec(second.value), ifVersion: 1 } } : o));
      },
    },
  ],
});

oracleProperty({
  id: 'drafts.one-at-a-time',
  law: { statement: 'The server never holds two unanswered saves of the record from this tab.', authority: SOURCE, limits: LIMITS },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: checkOneAtATime,
  calibrations: [
    {
      name: 'a second save sent while the first is held',
      law: 'one at a time',
      history: { constructed: 'moved on by the other form' },
      corrupt: (trace) => {
        const first = trace.find((o) => o.checkpoint.startsWith('send '));
        return first && trace.map((o) => (o === first ? { ...o, value: { ...rec(o.value), holding: 1 } } : o));
      },
    },
  ],
});

oracleProperty({
  id: 'drafts.state',
  law: {
    statement:
      'After every action, each form’s draft is saving while a save of it is asked for and not landed, stale once a save of it was refused as stale, refused (with the refusal’s words) until it is sent again, saved when its last save landed with nothing typed since, and editing otherwise; its text is everything typed in it, kept when stale or refused, and its version the one it builds on.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: checkState,
  calibrations: [
    { name: 'a conflict that drops the edit', law: 'state', history: { constructed: 'a conflict' }, corrupt: corruptForm('text', '') },
    { name: 'a draft shown saved too soon', law: 'state', history: { constructed: 'a follow-up' }, corrupt: corruptForm('kind', 'saved') },
  ],
});

oracleProperty({
  id: 'drafts.saved-is-true',
  law: {
    statement: 'A draft that says saved holds exactly the text the server has for its form at the version the draft names.',
    authority: SOURCE,
    limits: LIMITS,
  },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: checkSavedIsTrue,
  calibrations: [
    {
      name: 'a saved draft whose text the server does not hold',
      law: 'saved is true',
      history: { constructed: 'a follow-up' },
      corrupt: (trace) => {
        const o = trace.find((x) => typeof x.value === 'object' && x.value !== null && Reflect.get(Reflect.get(x.value, 'a') ?? {}, 'kind') === 'saved');
        if (!o || typeof o.value !== 'object' || o.value === null) return undefined;
        return trace.map((x) => (x === o ? { ...x, value: { ...rec(o.value), a: { ...rec(rec(o.value).a), text: 'lost' } } } : x));
      },
    },
  ],
});

oracleProperty({
  id: 'drafts.shown',
  law: {
    statement:
      'Each form shows its draft’s text, unless the draft is saved and the page has read another version of the record since, when it shows the record’s field.',
    authority: `${SOURCE}; review of #153, 1`,
    limits: LIMITS,
  },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: compareViews('shown', ['shown']),
  calibrations: [
    {
      name: 'the old draft shown over their save',
      law: 'shown',
      history: { constructed: 'typed past a saved draft' },
      corrupt: corruptForm('shown', 'stale text'),
    },
  ],
});

oracleProperty({
  id: 'drafts.waiting',
  law: {
    statement:
      'Closing the tab warns (savesWaiting) exactly while, in the org on screen, some form has a draft that is not saved: editing, invalid, saving, refused or stale.',
    authority: `${SOURCE}; #479`,
    limits: LIMITS,
  },
  owns: [
    'src/state/versioned-draft.ts#createVersionedDrafts',
    'src/state/versioned-draft.ts#shown',
    'src/state/versioned-draft.ts#draftError',
    'src/state/versioned-draft.ts#savesWaiting',
  ],
  ...shared,
  check: checkWaiting,
  calibrations: [
    {
      name: 'no warning while a save is on its way',
      law: 'waiting',
      history: { constructed: 'a conflict' },
      corrupt: (trace) => {
        const o = trace.find(
          (x) => x.checkpoint.startsWith('after ') && typeof x.value === 'object' && x.value !== null && Reflect.get(x.value, 'waiting') === true,
        );
        return o && trace.map((x) => (x === o ? { ...x, value: { ...rec(o.value), waiting: false } } : x));
      },
    },
  ],
});

/** No draft outlives a switch: after it, neither form has a draft, and nothing waits. A relation on the trace. */
const checkSwitch = (plan: History, trace: readonly Observation[]): Verdict => {
  for (const [i, a] of plan.actions.entries()) {
    if (a.kind !== 'switch') continue;
    const got = rec(afterOf(trace, i));
    const verdict = differs(
      `after ${i} (switch)`,
      'switch',
      { a: rec(got.a).kind, b: rec(got.b).kind, waiting: got.waiting },
      { a: null, b: null, waiting: false },
    );
    if (verdict) return verdict;
  }
  return pass;
};

oracleProperty({
  id: 'drafts.switch',
  law: {
    statement: 'No draft outlives an org switch: once the switcher has switched the tab, no form has a draft and closing the tab warns of nothing.',
    authority: 'owner’s decision of 2026-12-03 (Q3 of #805); apps/cms/README.md, State, rule 3, for an answer after it',
    limits: LIMITS,
  },
  owns: ['src/state/orgs.ts#switchOrg', 'src/state/versioned-draft.ts#forgetDrafts'],
  ...shared,
  check: checkSwitch,
  calibrations: [
    {
      name: 'a draft kept across the switch',
      law: 'switch',
      history: { constructed: 'a switch with drafts open' },
      corrupt: (trace) =>
        trace.map((o) => (o.checkpoint === 'after 3' ? { ...o, value: { ...rec(o.value), b: { ...rec(rec(o.value).b), kind: 'editing' } } } : o)),
    },
  ],
});
