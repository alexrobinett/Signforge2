// The versioned draft module on its own (src/state/versioned-draft.ts). The save is a fake whose
// answers the test holds and lets go one by one; autosave runs on a fake clock the test moves.
// Nothing waits on real time.
import { describe, expect, it, vi } from 'vitest';
import { Refusal } from '../src/lib/tools';
import {
  autosave,
  createVersionedDrafts,
  draftError,
  shown,
  step,
  type Clock,
  type Draft,
  type DraftEvent,
  type DraftState,
  type Drafts,
  type Made,
  type Saved,
} from '../src/state/versioned-draft';

// tools.ts names the tab's org from the page's router, which this test has none of.
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));

const A = 'org_a';
const B = 'org_b';

/** A clock the test moves: timers run only when `tick` passes them. */
function fakeClock() {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  const clock: Clock = {
    now: () => now,
    after(ms, run) {
      const t = { at: now + ms, run };
      timers.push(t);
      return () => {
        timers = timers.filter((x) => x !== t);
      };
    },
  };
  const tick = (ms: number) => {
    now += ms;
    const due = timers.filter((t) => t.at <= now);
    timers = timers.filter((t) => t.at > now);
    for (const t of due) t.run();
  };
  return { clock, tick };
}

/** One save sent: what it carried, and its answer, held until the test gives it. */
interface Sent {
  key: string;
  draft: Draft<Edit>;
  context: string;
  moved: (version: number) => void;
  answer: (saved: Saved<Edit>) => void;
  refuse: (err: unknown) => void;
}

type Edit = { name: string };

function setup({ invalid, gone }: { invalid?: (d: Draft<Edit>) => boolean; gone?: (refusal: Refusal, key: string) => boolean } = {}) {
  let drafts: Drafts<Edit> = {};
  let org: string | undefined = A;
  let ids = 0;
  const sent: Sent[] = [];
  const { clock, tick } = fakeClock();
  const module = createVersionedDrafts<Edit, string>({
    state: { read: () => drafts, write: (change) => (drafts = change(drafts)) },
    save: ({ key, draft, context, moved }) =>
      new Promise<Saved<Edit>>((resolve, reject) => sent.push({ key, draft, context, moved, answer: resolve, refuse: reject })),
    makeId: () => `key_${++ids}`,
    currentOrg: () => org,
    clock,
    ...(invalid ? { invalid } : {}),
    ...(gone ? { gone } : {}),
  });
  return {
    module,
    sent,
    tick,
    clock,
    draft: (key: string) => drafts[key],
    drafts: () => drafts,
    switchTo: (id: string) => (org = id),
  };
}

const start = (record: string | null, version: number | null, name = '', orgId = A) => ({ orgId, record, version, edit: { name } });
const named = (name: string) => () => ({ name });

/** Lets the module's awaits run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const stale = () => new Refusal('conflict', 'stale', { version: 9 });

describe('saves run one at a time', () => {
  it('a save asked for while one runs is one follow-up with the latest edit, on the version the first returned', async () => {
    const { module, sent, draft } = setup();
    module.edit('spt_1', start('spt_1', 4), named('One'));
    const first = module.save('spt_1', 'first');
    await settle();
    expect(sent.map((s) => [s.draft.edit.name, s.draft.version])).toEqual([['One', 4]]);

    module.update('spt_1', named('Two'));
    const second = module.save('spt_1', 'second');
    module.update('spt_1', named('Three'));
    const third = module.save('spt_1', 'third');
    await settle();
    expect(sent).toHaveLength(1);

    sent[0]!.answer({ version: 5 });
    await settle();
    expect(sent.map((s) => [s.draft.edit.name, s.draft.version, s.context])).toEqual([
      ['One', 4, 'first'],
      ['Three', 5, 'third'],
    ]);
    expect(draft('spt_1')).toMatchObject({ state: { kind: 'saving' } });

    let resolved = false;
    void Promise.all([first, second, third]).then(() => (resolved = true));
    await settle();
    expect(resolved).toBe(false);
    sent[1]!.answer({ version: 6 });
    await settle();
    expect(resolved).toBe(true);
    expect(draft('spt_1')).toMatchObject({ state: { kind: 'saved' }, version: 6, edit: { name: 'Three' } });
  });

  it('sends the edit as it was when the save was asked for; an edit right after waits for the next save', async () => {
    const { module, sent, draft } = setup();
    module.edit('general', start('settings', 1), named('asked'));
    void module.save('general', '');
    module.update('general', named('after'));
    await settle();
    expect(sent.map((s) => s.draft.edit.name)).toEqual(['asked']);
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(draft('general')).toMatchObject({ state: { kind: 'editing' }, edit: { name: 'after' }, version: 2 });
  });

  it('awaiting a save with nothing new resolves with the save in flight, and sends nothing more', async () => {
    const { module, sent } = setup();
    module.edit('spt_1', start('spt_1', 1), named('One'));
    void module.save('spt_1', '');
    await settle();
    let done = false;
    void module.save('spt_1', '').then(() => (done = true));
    await settle();
    expect(done).toBe(false);
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(done).toBe(true);
    expect(sent).toHaveLength(1);
    // Saved: nothing to send, and it resolves at once.
    await module.save('spt_1', '');
    expect(sent).toHaveLength(1);
  });

  it('an edit while a save runs leaves the draft editing after its answer, on the new version', async () => {
    const { module, sent, draft } = setup();
    module.edit('spt_1', start('spt_1', 1), named('One'));
    void module.save('spt_1', '');
    await settle();
    module.update('spt_1', named('Two'));
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(draft('spt_1')).toMatchObject({ state: { kind: 'editing' }, version: 2, edit: { name: 'Two' } });
  });

  it('two drafts of one record wait for each other: the second sends the version the first made', async () => {
    const { module, sent } = setup();
    module.edit('general', start('settings', 1), named('a'));
    module.edit('screens', start('settings', 1), named('b'));
    void module.save('general', '');
    void module.save('screens', '');
    await settle();
    expect(sent.map((s) => s.key)).toEqual(['general']);
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(sent.map((s) => [s.key, s.draft.version])).toEqual([
      ['general', 1],
      ['screens', 2],
    ]);
  });

  it('drafts of different records do not wait for each other', async () => {
    const { module, sent } = setup();
    module.edit('a', start('pls_a', 1), named('a'));
    module.edit('b', start('pls_b', 1), named('b'));
    void module.save('a', '');
    void module.save('b', '');
    await settle();
    expect(sent.map((s) => s.key)).toEqual(['a', 'b']);
  });
});

describe('after a save', () => {
  it("moves the record's other drafts on the old version to the new one, not one on an older version or in another org", async () => {
    const { module, sent, draft } = setup();
    module.edit('general', start('settings', 3), named('a'));
    module.edit('screens', start('settings', 3), named('b'));
    module.edit('publishing', start('settings', 2), named('c'));
    module.edit('kit', start('bk_1', 3), named('d'));
    module.edit('elsewhere', start('settings', 3, 'e', B), named('e'));
    void module.save('general', '');
    await settle();
    sent[0]!.answer({ version: 4 });
    await settle();
    expect([draft('general'), draft('screens'), draft('publishing'), draft('kit'), draft('elsewhere')].map((d) => d?.version)).toEqual([4, 4, 2, 3, 3]);
  });

  it('keeps the version a save of several writes reached, when a later write fails', async () => {
    const { module, sent, draft } = setup();
    module.edit('general', start('settings', 1), named('a'));
    module.edit('screens', start('settings', 1), named('b'));
    void module.save('general', '');
    await settle();
    sent[0]!.moved(2);
    sent[0]!.refuse(new Refusal('error', 'Could not rename the organization.'));
    await settle();
    expect(draft('general')).toMatchObject({ version: 2, state: { kind: 'refused', error: 'Could not rename the organization.' } });
    expect(draft('screens')?.version).toBe(2);
  });

  it('a saved draft is shown and built on while the record is at its version; once the record moves on, the record is (review of #153, 1)', async () => {
    const { module, sent, draft } = setup();
    module.edit('spt_1', start('spt_1', 4, 'Old'), named('Mine '));
    void module.save('spt_1', '');
    await settle();
    sent[0]!.answer({ version: 5 });
    await settle();
    // The record as saved (trimmed, at 5): the page keeps showing what was typed, and builds on it.
    expect(shown(draft('spt_1'), 5)).toEqual({ name: 'Mine ' });
    module.edit('spt_1', start('spt_1', 5, 'Mine'), (e) => ({ name: `${e.name}!` }));
    void module.save('spt_1', '');
    await settle();
    expect(sent[1]!.draft).toMatchObject({ edit: { name: 'Mine !' }, version: 5 });
    sent[1]!.answer({ version: 6 });
    await settle();

    // Someone else renames it, and the page reads it at 7: the page shows theirs, and the next edit builds on theirs.
    expect(shown(draft('spt_1'), 7)).toBeNull();
    module.edit('spt_1', start('spt_1', 7, 'Theirs'), (e) => ({ name: `${e.name}!` }));
    void module.save('spt_1', '');
    await settle();
    expect(sent[2]!.draft).toMatchObject({ edit: { name: 'Theirs!' }, version: 7 });
  });

  it("keeps, once saved, only what the answer says still stands: a field outside the record's version is not shown or sent again (re-check of #153, 1)", async () => {
    const { module, sent, draft } = setup();
    module.edit('general', start('settings', 1), named('Renamed'));
    void module.save('general', '');
    await settle();
    sent[0]!.answer({ version: 2, edit: { name: '' } });
    await settle();
    expect(shown(draft('general'), 2)).toEqual({ name: '' });
    module.edit('general', start('settings', 2), (e) => ({ name: `${e.name}x` }));
    expect(draft('general')?.edit).toEqual({ name: 'x' });
  });

  it('a draft opened again at the same key while the save is out keeps its older version, so its own save conflicts (re-check of #153)', async () => {
    const { module, sent, draft } = setup();
    module.open('settings:scr_1', start('scr_1', 3, 'Lobby'));
    module.update('settings:scr_1', named('Front lobby'));
    module.edit('hours:scr_1', start('scr_1', 3), named('hours'));
    void module.save('settings:scr_1', '');
    await settle();
    module.open('settings:scr_1', start('scr_1', 3, 'Lobby'));
    sent[0]!.answer({ version: 4 });
    await settle();
    expect(draft('settings:scr_1')?.version).toBe(3);
    // Another editor's draft of the record, at another key, moves on.
    expect(draft('hours:scr_1')?.version).toBe(4);
  });

  it('the next edit of a saved draft starts from the record as the page holds it now', async () => {
    const { module, sent, draft } = setup();
    module.edit('bk_1', start('bk_1', 1, 'old'), (e) => ({ name: `${e.name}!` }));
    void module.save('bk_1', '');
    await settle();
    sent[0]!.answer({ version: 2 });
    await settle();
    // Someone else saved since, and the page has read it.
    module.edit('bk_1', start('bk_1', 3, 'theirs'), (e) => ({ name: `${e.name}?` }));
    expect(draft('bk_1')).toMatchObject({ version: 3, edit: { name: 'theirs?' }, state: { kind: 'editing' } });
  });
});

describe('a conflict', () => {
  it('keeps the edit, marks it stale, saves nothing more, and Reload drops only that draft', async () => {
    const { module, sent, draft } = setup();
    module.edit('general', start('settings', 1), named('mine'));
    module.edit('screens', start('settings', 1), named('other'));
    void module.save('general', '');
    await settle();
    sent[0]!.refuse(stale());
    await settle();
    expect(draft('general')).toMatchObject({ state: { kind: 'stale' }, edit: { name: 'mine' }, version: 1 });
    expect(draftError(draft('general')!.state)).toBe('This changed since you opened it.');

    module.update('general', named('still mine'));
    await module.save('general', '');
    expect(sent).toHaveLength(1);
    expect(draft('general')).toMatchObject({ state: { kind: 'stale' }, edit: { name: 'still mine' } });

    module.drop('general');
    expect(draft('general')).toBeUndefined();
    expect(draft('screens')).toMatchObject({ edit: { name: 'other' } });
  });

  it('a follow-up asked for meanwhile is not sent after a conflict', async () => {
    const { module, sent } = setup();
    module.edit('spt_1', start('spt_1', 1), named('One'));
    const first = module.save('spt_1', '');
    await settle();
    module.update('spt_1', named('Two'));
    const second = module.save('spt_1', '');
    sent[0]!.refuse(stale());
    await Promise.all([first, second]);
    expect(sent).toHaveLength(1);
  });

  it('a record the store says is deleted is gone: its refusal is shown, and nothing more is saved', async () => {
    const { module, sent, draft } = setup({ gone: (refusal) => refusal.message === 'playlist pls_1 not found' });
    module.edit('pls_1', start('pls_1', 1), named('One'));
    void module.save('pls_1', '');
    await settle();
    sent[0]!.refuse(new Refusal('not_found', 'playlist pls_1 not found'));
    await settle();
    expect(draft('pls_1')).toMatchObject({ state: { kind: 'gone', error: 'playlist pls_1 not found' } });
    module.update('pls_1', named('Two'));
    await module.save('pls_1', '');
    expect(sent).toHaveLength(1);
  });

  it('a not_found about a row the edit refers to (a deleted playlist) is shown, and a fixed save is sent (review of #153, 3)', async () => {
    const { module, sent, draft } = setup({ gone: (refusal) => refusal.message === 'playlist pls_1 not found' });
    module.edit('pls_1', start('pls_1', 1), named('One'));
    void module.save('pls_1', '');
    await settle();
    sent[0]!.refuse(new Refusal('not_found', 'spot spt_9 not found'));
    await settle();
    expect(draft('pls_1')).toMatchObject({ state: { kind: 'refused', error: 'spot spt_9 not found' } });
    module.update('pls_1', named('Two'));
    void module.save('pls_1', '');
    await settle();
    expect(sent).toHaveLength(2);
  });

  it('without a `gone` rule, and for a create, a not_found is only shown (review of #153, 3)', async () => {
    const plain = setup();
    plain.module.open('dialog', start(null, null, 'Breakfast'));
    void plain.module.save('dialog', '');
    await settle();
    plain.sent[0]!.refuse(new Refusal('not_found', 'playlist pls_deleted not found'));
    await settle();
    expect(plain.draft('dialog')).toMatchObject({ state: { kind: 'refused', error: 'playlist pls_deleted not found' } });
    plain.module.update('dialog', named('Lunch'));
    void plain.module.save('dialog', '');
    await settle();
    expect(plain.sent).toHaveLength(2);

    const creating = setup({ gone: () => true });
    creating.module.open('dialog', start(null, null, 'Breakfast'));
    void creating.module.save('dialog', '');
    await settle();
    creating.sent[0]!.refuse(new Refusal('not_found', 'playlist pls_deleted not found'));
    await settle();
    expect(creating.draft('dialog')).toMatchObject({ state: { kind: 'refused', error: 'playlist pls_deleted not found' } });
  });

  it('another refusal says why and is sent again only when asked', async () => {
    const { module, sent, draft } = setup();
    module.edit('spt_1', start('spt_1', 1), named('One'));
    await Promise.all([module.save('spt_1', ''), settle().then(() => sent[0]!.refuse(new Refusal('error', 'Refused')))]);
    expect(draft('spt_1')).toMatchObject({ state: { kind: 'refused', error: 'Refused' } });
    void module.save('spt_1', '');
    await settle();
    expect(sent).toHaveLength(2);
    expect(draft('spt_1')).toMatchObject({ state: { kind: 'saving' } });
  });
});

describe('the org guard', () => {
  it('a draft is not saved while the tab shows another org', async () => {
    const { module, sent, switchTo } = setup();
    module.edit('general', start('settings', 1), named('a'));
    switchTo(B);
    await module.save('general', '');
    expect(sent).toHaveLength(0);
  });

  it('a late answer for a left org changes nothing: no version moves, nothing is marked saved', async () => {
    const { module, sent, draft, switchTo } = setup();
    module.edit('general', start('settings', 1), named('a'));
    module.edit('screens', start('settings', 1), named('b'));
    void module.save('general', '');
    await settle();
    switchTo(B);
    sent[0]!.moved(2);
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(draft('general')).toMatchObject({ version: 1, state: { kind: 'editing' } });
    expect(draft('screens')?.version).toBe(1);
  });

  it('a late refusal for a left org shows nothing', async () => {
    const { module, sent, draft, switchTo } = setup();
    module.edit('general', start('settings', 1), named('a'));
    void module.save('general', '');
    await settle();
    switchTo(B);
    sent[0]!.refuse(stale());
    await settle();
    expect(draft('general')).toMatchObject({ state: { kind: 'editing' } });
  });

  it('a draft made in another org under the same key is replaced, never continued', () => {
    const { module, draft } = setup();
    module.edit('general', start('settings', 1, 'A'), (e) => ({ name: `${e.name}+` }));
    module.edit('general', start('settings', 7, 'B', B), (e) => ({ name: `${e.name}+` }));
    expect(draft('general')).toMatchObject({ orgId: B, version: 7, edit: { name: 'B+' } });
  });

  it('forget drops every draft, and a save on its way then changes nothing', async () => {
    const { module, sent, drafts } = setup();
    module.edit('general', start('settings', 1), named('a'));
    void module.save('general', '');
    await settle();
    module.forget();
    sent[0]!.answer({ version: 2 });
    await settle();
    expect(drafts()).toEqual({});
  });
});

describe('a draft dropped and opened again at the same key (review of #153, 2)', () => {
  it('saves on its own, after the old one; the old refusal neither clears its save nor leaves it stuck', async () => {
    const { module, sent, draft } = setup();
    module.open('dialog', start(null, null, 'First'));
    const first = module.save('dialog', 'first');
    await settle();
    module.open('dialog', start(null, null, 'Second'));
    const second = module.save('dialog', 'second');
    await settle();
    expect(sent.map((s) => s.draft.edit.name)).toEqual(['First']);

    sent[0]!.refuse(new Refusal('error', 'Refused'));
    expect(await first).toMatchObject({ state: { kind: 'refused', error: 'Refused' }, edit: { name: 'First' } });
    await settle();
    expect(sent.map((s) => s.draft.edit.name)).toEqual(['First', 'Second']);
    expect(draft('dialog')).toMatchObject({ state: { kind: 'saving' }, edit: { name: 'Second' } });
    sent[1]!.answer({ record: 'sch_2' });
    expect(await second).toMatchObject({ state: { kind: 'saved' }, record: 'sch_2' });
  });

  it("each save resolves with its own draft's outcome: the old create's record, though its dialog was closed", async () => {
    const { module, sent } = setup();
    module.open('dialog', start(null, null, 'First'));
    const first = module.save('dialog', '');
    await settle();
    module.open('dialog', start(null, null, 'Second'));
    const second = module.save('dialog', '');
    sent[0]!.answer({ record: 'sch_1' });
    await settle();
    sent[1]!.answer({ record: 'sch_2' });
    expect([(await first)?.record, (await second)?.record]).toEqual(['sch_1', 'sch_2']);
  });

  it('a draft refused while a new one waits is not left saving: Save sends it again', async () => {
    const { module, sent, draft } = setup();
    module.open('dialog', start(null, null, 'First'));
    void module.save('dialog', '');
    await settle();
    module.open('dialog', start(null, null, 'Second'));
    void module.save('dialog', '');
    sent[0]!.refuse(new Refusal('error', 'Refused'));
    await settle();
    sent[1]!.refuse(new Refusal('error', 'Refused too'));
    await settle();
    expect(draft('dialog')).toMatchObject({ state: { kind: 'refused', error: 'Refused too' } });
    void module.save('dialog', '');
    await settle();
    expect(sent).toHaveLength(3);
  });
});

describe('a create', () => {
  it('keeps one idempotency key across retries until a save is answered, then names the record it made', async () => {
    const { module, sent, draft } = setup();
    module.open('dialog', start(null, null, 'Lunch'));
    void module.save('dialog', '');
    await settle();
    sent[0]!.refuse(new Refusal('network', 'Could not reach SignForge.'));
    await settle();
    void module.save('dialog', '');
    await settle();
    expect(sent[1]!.draft.idempotencyKey).toBe(sent[0]!.draft.idempotencyKey);
    sent[1]!.answer({ record: 'sch_1' });
    await settle();
    expect(draft('dialog')).toMatchObject({ state: { kind: 'saved' }, record: 'sch_1' });
    expect(draft('dialog')?.idempotencyKey).not.toBe(sent[0]!.draft.idempotencyKey);
  });

  it('a dialog opened again is a new create, and the old one’s late answer does not reach it', async () => {
    const { module, sent, draft } = setup();
    module.open('dialog', start(null, null, 'First'));
    void module.save('dialog', '');
    await settle();
    module.open('dialog', start(null, null, 'Second'));
    sent[0]!.answer({ record: 'sch_1' });
    await settle();
    expect(draft('dialog')).toMatchObject({ state: { kind: 'opened' }, record: null, edit: { name: 'Second' } });
    expect(draft('dialog')?.idempotencyKey).not.toBe(sent[0]!.draft.idempotencyKey);
  });

  it('a create answered whose save then fails at a later step: the retry with an edit changes the record made, never makes a second (#698)', async () => {
    // A server that keeps idempotency keys as dispatch does: the same call under a key answers with its first output
    // again, another call under it is refused as reused; a change at an old version is refused as stale.
    const rows = new Map<string, { version: number; name: string }>();
    const keys = new Map<string, { call: string; made: Made }>();
    const writes = {
      create: async (input: Edit, key: string): Promise<Made> => {
        const call = JSON.stringify(input);
        const prior = keys.get(key);
        if (prior && prior.call !== call) throw new Refusal('conflict', 'idempotency key was used for a different call', { idempotencyKey: true });
        if (prior) return prior.made;
        const made = { record: `rec_${rows.size + 1}`, version: 1 };
        rows.set(made.record, { version: 1, name: input.name });
        keys.set(key, { call, made });
        return made;
      },
      change: async ({ record, version }: Made, input: Edit): Promise<Made> => {
        const row = rows.get(record);
        if (row?.version !== version) throw stale();
        rows.set(record, { version: version + 1, name: input.name });
        return { record, version: version + 1 };
      },
    };
    /** The save's step after the create (a read of what it made, say): refused while this holds a refusal. */
    let later: Refusal | null = new Refusal('error', 'Could not read the Schedule.');
    let drafts: Drafts<Edit> = {};
    let ids = 0;
    const module = createVersionedDrafts<Edit>({
      state: { read: () => drafts, write: (change) => (drafts = change(drafts)) },
      async save({ draft, put }) {
        const made = await put(draft.edit, writes);
        if (later) throw later;
        return made;
      },
      makeId: () => `key_${++ids}`,
      currentOrg: () => A,
      clock: fakeClock().clock,
    });

    module.open('dialog', start(null, null, 'Lunch'));
    await module.save('dialog');
    expect(drafts.dialog).toMatchObject({ record: 'rec_1', version: 1, state: { kind: 'refused', error: 'Could not read the Schedule.' } });

    module.update('dialog', named('Brunch'));
    later = null;
    await module.save('dialog');
    expect(drafts.dialog).toMatchObject({ record: 'rec_1', version: 2, state: { kind: 'saved' } });
    expect([...rows]).toEqual([['rec_1', { version: 2, name: 'Brunch' }]]);
  });
});

describe('a draft the server would refuse', () => {
  it('is marked invalid and not sent', async () => {
    const { module, sent, draft } = setup({ invalid: (d) => !d.edit.name.trim() });
    module.edit('spt_1', start('spt_1', 1), named(' '));
    await module.save('spt_1', '');
    expect(sent).toHaveLength(0);
    expect(draft('spt_1')?.state.kind).toBe('invalid');
    module.update('spt_1', named('Fixed'));
    void module.save('spt_1', '');
    await settle();
    expect(sent).toHaveLength(1);
  });
});

describe('autosave', () => {
  it('saves a second after the last edit, once, and each draft on its own clock', async () => {
    const { module, sent, clock, tick } = setup();
    const soon = autosave(clock, 1000, (key) => module.save(key, 'auto'));
    module.edit('a', start('pls_a', 1), named('a1'));
    soon('a');
    tick(600);
    module.update('a', named('a2'));
    soon('a');
    module.edit('b', start('pls_b', 1), named('b1'));
    soon('b');
    tick(600);
    await settle();
    expect(sent).toHaveLength(0);
    tick(400);
    await settle();
    expect(sent.map((s) => [s.key, s.draft.edit.name, s.context])).toEqual([
      ['a', 'a2', 'auto'],
      ['b', 'b1', 'auto'],
    ]);
  });
});

describe('step: every state through every event (#669)', () => {
  const opened: DraftState = { kind: 'opened' };
  const editing: DraftState = { kind: 'editing' };
  const invalid: DraftState = { kind: 'invalid' };
  const saving: DraftState = { kind: 'saving', followUp: false };
  const followed: DraftState = { kind: 'saving', followUp: true };
  const saved: DraftState = { kind: 'saved', at: 1 };
  const refused: DraftState = { kind: 'refused', error: 'Refused' };
  const stale: DraftState = { kind: 'stale' };
  const gone: DraftState = { kind: 'gone', error: 'playlist pls_1 not found' };

  const events = {
    edit: { type: 'edit' },
    save: { type: 'save', invalid: false },
    'save, invalid': { type: 'save', invalid: true },
    send: { type: 'send', invalid: false },
    'send, invalid': { type: 'send', invalid: true },
    answer: { type: 'answer', edited: false, at: 5 },
    'answer, edited meanwhile': { type: 'answer', edited: true, at: 5 },
    refusal: { type: 'refusal', error: 'Not now' },
    conflict: { type: 'conflict' },
    'not found': { type: 'notFound', error: 'gone now' },
    'org left': { type: 'orgLeft' },
  } satisfies Record<string, DraftEvent>;

  const nowSaved: DraftState = { kind: 'saved', at: 5 };
  const nowRefused: DraftState = { kind: 'refused', error: 'Not now' };
  const nowGone: DraftState = { kind: 'gone', error: 'gone now' };
  /** What each state becomes on each event: an event a state does not expect leaves it as it is. */
  const table: [DraftState, Record<keyof typeof events, DraftState>][] = [
    [
      opened,
      {
        edit: editing,
        save: saving,
        'save, invalid': invalid,
        send: opened,
        'send, invalid': opened,
        answer: opened,
        'answer, edited meanwhile': opened,
        refusal: opened,
        conflict: opened,
        'not found': opened,
        'org left': opened,
      },
    ],
    [
      editing,
      {
        edit: editing,
        save: saving,
        'save, invalid': invalid,
        send: editing,
        'send, invalid': editing,
        answer: editing,
        'answer, edited meanwhile': editing,
        refusal: editing,
        conflict: editing,
        'not found': editing,
        'org left': editing,
      },
    ],
    [
      invalid,
      {
        edit: editing,
        save: saving,
        'save, invalid': invalid,
        send: invalid,
        'send, invalid': invalid,
        answer: invalid,
        'answer, edited meanwhile': invalid,
        refusal: invalid,
        conflict: invalid,
        'not found': invalid,
        'org left': invalid,
      },
    ],
    // An edit while a save runs leaves it saving: the answer says whether that edit is still to save.
    [
      saving,
      {
        edit: saving,
        save: followed,
        'save, invalid': saving,
        send: saving,
        'send, invalid': invalid,
        answer: nowSaved,
        'answer, edited meanwhile': editing,
        refusal: nowRefused,
        conflict: stale,
        'not found': nowGone,
        'org left': editing,
      },
    ],
    [
      followed,
      {
        edit: followed,
        save: followed,
        'save, invalid': followed,
        send: saving,
        'send, invalid': invalid,
        answer: nowSaved,
        'answer, edited meanwhile': followed,
        refusal: nowRefused,
        conflict: stale,
        'not found': nowGone,
        'org left': editing,
      },
    ],
    [
      saved,
      {
        edit: editing,
        save: saved,
        'save, invalid': saved,
        send: saved,
        'send, invalid': saved,
        answer: saved,
        'answer, edited meanwhile': saved,
        refusal: saved,
        conflict: saved,
        'not found': saved,
        'org left': saved,
      },
    ],
    [
      refused,
      {
        edit: refused,
        save: saving,
        'save, invalid': invalid,
        send: refused,
        'send, invalid': refused,
        answer: refused,
        'answer, edited meanwhile': refused,
        refusal: refused,
        conflict: refused,
        'not found': refused,
        'org left': refused,
      },
    ],
    // Kept, never sent: only Reload, which drops it, ends it.
    [
      stale,
      {
        edit: stale,
        save: stale,
        'save, invalid': stale,
        send: stale,
        'send, invalid': stale,
        answer: stale,
        'answer, edited meanwhile': stale,
        refusal: stale,
        conflict: stale,
        'not found': stale,
        'org left': stale,
      },
    ],
    [
      gone,
      {
        edit: gone,
        save: gone,
        'save, invalid': gone,
        send: gone,
        'send, invalid': gone,
        answer: gone,
        'answer, edited meanwhile': gone,
        refusal: gone,
        conflict: gone,
        'not found': gone,
        'org left': gone,
      },
    ],
  ];

  it('covers every kind of state', () => {
    const kinds: Record<DraftState['kind'], true> = {
      opened: true,
      editing: true,
      invalid: true,
      saving: true,
      saved: true,
      refused: true,
      stale: true,
      gone: true,
    };
    expect(new Set(table.map(([state]) => state.kind))).toEqual(new Set(Object.keys(kinds)));
  });

  for (const [state, row] of table)
    it(`${JSON.stringify(state)}`, () => {
      const got = Object.fromEntries(Object.entries(events).map(([name, event]) => [name, step(state, event)]));
      expect(got).toEqual(row);
    });

  it('cannot hold a state that is two at once', () => {
    // @ts-expect-error A stale draft has no refusal of its own: its words are the conflict's.
    const staleAndRefused: DraftState = { kind: 'stale', error: 'Refused' };
    // @ts-expect-error A save on its way says whether a follow-up is asked for.
    const savingWithout: DraftState = { kind: 'saving' };
    // @ts-expect-error A refusal says why.
    const refusedWithout: DraftState = { kind: 'refused' };
    // @ts-expect-error A draft is one state, not flags beside one.
    const flags: Pick<Draft<Edit>, 'state'> = { state: editing, stale: true };
    expect([staleAndRefused, savingWithout, refusedWithout, flags]).toHaveLength(4);
  });
});
