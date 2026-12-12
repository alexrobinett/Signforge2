// The Schedule page's dialogs in the store (#149): a create keeps one idempotency key until it is
// answered, so a retry after a lost answer makes no second entry or takeover; a change that
// conflicts keeps the edit and offers Reload. The entry dialog saves itself a second after the last
// edit (#366), on fake timers. Tool calls go through a stubbed `fetch` that answers from a queue the
// test fills; nothing waits on the wall clock.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SampleSpot } from '../src/lib/tools';
import { createStore } from 'zustand/vanilla';
import type { ScheduleEntryView } from '../src/lib/schedule';
import { toast } from 'sonner';
import { getSchedule } from '../src/server/schedule.functions';
import { closeLoses, createScheduleSlice, defaultUnchosen, DIALOG, takeoverConflict, type ScheduleSlice } from '../src/state/schedule';
import { AUTOSAVE_MS } from '../src/state/versioned-draft';

// The tab's org comes from the page's router, which a store test has none of.
vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/server/schedule.functions', () => ({ getSchedule: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const ORG = 'org_1';

/** Each tool call, and the answers to give them in turn: a body, or `null` for a request that gets no answer. */
let calls: { name: string; input: Record<string, unknown> }[] = [];
type Reply = { status: number; body: unknown };
let replies: (Reply | null | Promise<Reply | null>)[] = [];
const router = { state: { matches: [{ routeId: '/_app', loaderData: { organization: { id: ORG } } }] } };

/** A spot with sample text the person said Publish anyway to (#360). */
const PIER = { id: 'spt_pier', name: 'Pier 9', version: 2, fields: ['headline'] };

/** `sample`: what the question about sample text answers before a dialog saves (#360): the spots acknowledged, or null for Edit first. */
function scheduleStore(sample: SampleSpot[] | null = []) {
  const queryClient = new QueryClient();
  const publishSchedule = vi.fn(async () => true);
  const publishEntry = vi.fn(async () => true);
  const checkSampleText = vi.fn(async () => sample);
  const store = createStore<
    ScheduleSlice & { publishSchedule: typeof publishSchedule; publishEntry: typeof publishEntry; checkSampleText: typeof checkSampleText }
  >()((set, get) => ({
    ...createScheduleSlice(set as never, get as never, { router, queryClient } as never),
    publishSchedule,
    publishEntry,
    checkSampleText,
  }));
  return { store, publishSchedule, publishEntry, checkSampleText };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  calls = [];
  replies = [];
  vi.mocked(getSchedule).mockReset();
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    calls.push({ name: url.split('/').at(-1) ?? '', input: JSON.parse(init.body) });
    const reply = await (replies.length ? replies.shift() : { status: 200, body: {} });
    if (!reply) throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(reply.body), { status: reply.status });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.mocked(toast.success).mockClear();
});

const made = { status: 200, body: { entry: { id: 'sch_1', version: 1 } } };

/**
 * A server that keeps idempotency keys as dispatch does: a key's first call and output; the same call gets that output
 * again, and another under the key is refused as reused (#685). The calls numbered in `lose` are made, and their answers
 * lost on the way back.
 */
function keepingKeys(lose: number[], onCall: (n: number) => void = () => {}) {
  const rows = new Map<string, { version: number; input: Record<string, unknown> }>();
  const keys = new Map<string, { call: string; output: unknown }>();
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
    const name = url.split('/').at(-1) ?? '';
    const input: Record<string, unknown> = JSON.parse(init.body);
    const n = calls.push({ name, input }) - 1;
    onCall(n);
    const { idempotencyKey, scheduleEntryId, ifVersion, ...rest } = input;
    let output: unknown;
    if (typeof idempotencyKey === 'string') {
      const call = JSON.stringify([name, rest]);
      const prior = keys.get(idempotencyKey);
      if (prior && prior.call !== call) {
        const message = `idempotency key "${idempotencyKey}" was used for a different call; use a new key for a new creation`;
        return answer(409, { error: 'conflict', message, details: { idempotencyKey: true } });
      }
      if (prior) output = prior.output;
      else {
        const id = `sch_${rows.size + 1}`;
        rows.set(id, { version: 1, input: rest });
        output = { entry: { id, version: 1 } };
        keys.set(idempotencyKey, { call, output });
      }
    } else {
      const row = rows.get(String(scheduleEntryId))!;
      if (row.version !== ifVersion) return answer(409, { error: 'conflict', message: 'stale', details: { id: scheduleEntryId, version: row.version } });
      rows.set(String(scheduleEntryId), { version: row.version + 1, input: { ...row.input, ...rest } });
      output = { entry: { id: scheduleEntryId, version: row.version + 1 } };
    }
    if (lose.includes(n)) throw new TypeError('Failed to fetch');
    return answer(200, output);
  });
  return { rows };
}

/** A takeover whose start and then its change both lost the answers: its retry goes stale on the takeover made (#689). */
async function lostTwice(store: ReturnType<typeof scheduleStore>['store']) {
  store.getState().openTakeover(ORG, { playlistId: 'pls_flash', until: '2026-12-01T10:00' });
  await store.getState().startTakeover(ORG);
  store.getState().editTakeover({ until: '2026-12-01T11:00' });
  await store.getState().startTakeover(ORG);
  await store.getState().startTakeover(ORG);
}

/** The takeover `lostTwice` made, as the Schedule reads it at `version`. */
const takeover = (version: number) =>
  ({
    id: 'sch_1',
    playlistId: 'pls_flash',
    target: 'org',
    priority: 0,
    days: null,
    endsAt: new Date('2026-12-01T11:00').toISOString(),
    version,
  }) as ScheduleEntryView;

describe('a retried create (#149)', () => {
  it('a new entry whose answer was lost is sent again with the same idempotency key by Try again, and Done closes it once answered', async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    replies.push(null);
    await store.getState().saveEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({
      state: { kind: 'refused', error: 'Could not reach SignForge. Check your connection and try again.' },
    });

    replies.push(made);
    await store.getState().saveEntry(ORG);
    expect(calls.map((c) => c.name)).toEqual(['save_schedule_entry', 'save_schedule_entry']);
    expect(calls[1]!.input.idempotencyKey).toBe(calls[0]!.input.idempotencyKey);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', version: 1, state: { kind: 'saved' } });
    await store.getState().closeEntry(ORG);
    expect(calls).toHaveLength(2);
    expect(store.getState().schedule.entries).toEqual({});
  });

  it('a takeover whose answer was lost is started again with the same key, then published once', async () => {
    const { store, publishSchedule } = scheduleStore();
    store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    replies.push(null);
    await store.getState().startTakeover(ORG);
    expect(publishSchedule).not.toHaveBeenCalled();

    replies.push(made);
    await store.getState().startTakeover(ORG);
    expect(calls.map((c) => c.name)).toEqual(['start_takeover', 'start_takeover']);
    expect(calls[1]!.input.idempotencyKey).toBe(calls[0]!.input.idempotencyKey);
    // With no default chosen in the dialog, none to make first: nothing is preselected (owner, 2026-12-12, #848).
    expect(publishSchedule).toHaveBeenCalledExactlyOnceWith(ORG, ['sch_1'], { choice: undefined, publishDefault: false }, []);
  });

  it('a takeover whose playlist still has sample text: Edit first makes nothing; Publish anyway starts it and publishes it allowed (#360)', async () => {
    const cancelled = scheduleStore(null);
    cancelled.store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    await cancelled.store.getState().startTakeover(ORG);
    expect(calls).toEqual([]);
    expect(cancelled.publishSchedule).not.toHaveBeenCalled();
    // Asked about its playlist and the default it would publish, in one question, before anything is saved.
    expect(cancelled.checkSampleText).toHaveBeenCalledWith(ORG, {
      playlistId: 'pls_flash',
      alone: false,
      withDefault: { choice: undefined, publishDefault: false },
      refused: 'Not started',
    });

    const allowed = scheduleStore([PIER]);
    allowed.store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    replies.push(made);
    await allowed.store.getState().startTakeover(ORG);
    expect(calls.map((c) => c.name)).toEqual(['start_takeover']);
    expect(allowed.publishSchedule).toHaveBeenCalledExactlyOnceWith(ORG, ['sch_1'], { choice: undefined, publishDefault: false }, [PIER]);
  });

  it('a create whose answer was lost, then edited, makes one entry holding the latest edit (#366)', async () => {
    const server = keepingKeys([0]);
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    await store.getState().saveEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: null, state: { kind: 'refused' } });

    store.getState().editEntry({ priority: 3 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', version: 2, state: { kind: 'saved' } });
    expect([...server.rows]).toEqual([['sch_1', { version: 2, input: expect.objectContaining({ playlistId: 'pls_breakfast', priority: 3 }) }]]);

    await store.getState().closeEntry(ORG);
    expect(store.getState().schedule.entries).toEqual({});
    expect(server.rows.size).toBe(1);
  });

  it('a create refused as a conflict of another kind after a lost answer is shown, not replayed (#685)', async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    replies.push(null);
    await store.getState().saveEntry(ORG);
    store.getState().editEntry({ priority: 3 });
    // A conflict with no version that is not a reused key.
    replies.push({ status: 409, body: { error: 'conflict', message: 'That playlist is being deleted.' } });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls).toHaveLength(2);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: null, state: { kind: 'refused', error: 'That playlist is being deleted.' } });
  });

  it('a takeover whose answer was lost, then changed, is started once with the change and published once (#685)', async () => {
    const server = keepingKeys([0]);
    const { store, publishSchedule } = scheduleStore();
    store.getState().openTakeover(ORG, { playlistId: 'pls_flash', until: '2026-12-01T10:00' });
    await store.getState().startTakeover(ORG);
    expect(publishSchedule).not.toHaveBeenCalled();

    store.getState().editTakeover({ until: '2026-12-01T11:00' });
    await store.getState().startTakeover(ORG);
    // The replay of the lost start answers with the takeover it made, and the change goes to it.
    expect(calls.map((c) => c.name)).toEqual(['start_takeover', 'start_takeover', 'start_takeover', 'save_schedule_entry']);
    expect([...server.rows]).toEqual([
      ['sch_1', { version: 2, input: expect.objectContaining({ playlistId: 'pls_flash', endsAt: new Date('2026-12-01T11:00').toISOString() }) }],
    ]);
    expect(publishSchedule).toHaveBeenCalledExactlyOnceWith(ORG, ['sch_1'], { choice: undefined, publishDefault: false }, []);
    expect(store.getState().schedule.takeovers).toEqual({});
  });

  it("a create's answer and then its change's both lost: the retry conflicts on the entry it made, and Reload opens it (#685)", async () => {
    // Lost: the first create, and the change sent after the replay (the fourth call).
    const server = keepingKeys([0, 3]);
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    await store.getState().saveEntry(ORG);
    store.getState().editEntry({ priority: 3 });
    await store.getState().saveEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', version: 1, state: { kind: 'refused' } });

    await store.getState().saveEntry(ORG);
    expect(calls.at(-1)).toMatchObject({ name: 'save_schedule_entry', input: { scheduleEntryId: 'sch_1', ifVersion: 1 } });
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', state: { kind: 'stale' } });

    const entry = { id: 'sch_1', playlistId: 'pls_breakfast', target: 'org', priority: 3, days: null, version: 2 } as ScheduleEntryView;
    vi.mocked(getSchedule).mockResolvedValueOnce({ entries: [entry] } as never);
    await store.getState().reloadEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', version: 2, state: { kind: 'opened' }, edit: { priority: 3 } });
    expect(server.rows.size).toBe(1);
  });

  it("a takeover's start and then its change both lost: the retry goes stale, and Reload opens the takeover to start once (#689)", async () => {
    const server = keepingKeys([0, 3]);
    const { store, publishSchedule } = scheduleStore();
    await lostTwice(store);
    expect(store.getState().schedule.takeovers[DIALOG]).toMatchObject({ record: 'sch_1', state: { kind: 'stale' } });

    vi.mocked(getSchedule).mockResolvedValueOnce({ entries: [takeover(2)] } as never);
    await store.getState().reloadTakeover(ORG);
    expect(store.getState().schedule.takeovers[DIALOG]).toMatchObject({
      record: 'sch_1',
      version: 2,
      state: { kind: 'opened' },
      edit: { playlistId: 'pls_flash', target: 'org', until: '2026-12-01T11:00' },
    });

    await store.getState().startTakeover(ORG);
    expect(calls.at(-1)).toMatchObject({ name: 'save_schedule_entry', input: { scheduleEntryId: 'sch_1', endsAt: takeover(2).endsAt, ifVersion: 2 } });
    expect(server.rows.size).toBe(1);
    expect(publishSchedule).toHaveBeenCalledExactlyOnceWith(ORG, ['sch_1'], { choice: undefined, publishDefault: false }, []);
    expect(store.getState().schedule.takeovers).toEqual({});
  });

  it('a replay answered after the tab left the org sends no change, and a save back in the org replays it and changes the entry (#689, #696)', async () => {
    const organization = router.state.matches[0]!.loaderData.organization;
    // The replay of the lost create (the third call) is answered with the tab on another org.
    const server = keepingKeys([0], (n) => {
      if (n === 2) organization.id = 'org_2';
    });
    const { store } = scheduleStore();
    try {
      store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
      await store.getState().saveEntry(ORG);
      store.getState().editEntry({ priority: 3 });
      await store.getState().saveEntry(ORG);
      expect(calls.map((c) => c.input.scheduleEntryId)).toEqual([undefined, undefined, undefined]);
      expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: null, state: { kind: 'editing' } });
    } finally {
      organization.id = ORG;
    }

    await store.getState().saveEntry(ORG);
    expect(calls.slice(3).map((c) => c.input.scheduleEntryId)).toEqual([undefined, undefined, 'sch_1']);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', version: 2, state: { kind: 'saved' } });
    expect([...server.rows]).toEqual([['sch_1', { version: 2, input: expect.objectContaining({ priority: 3 }) }]]);
  });

  it('the next new entry is a new creation, with a new key', async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    replies.push(made);
    await store.getState().saveEntry(ORG);
    store.getState().openNewEntry(ORG, { playlistId: 'pls_lunch' });
    await store.getState().saveEntry(ORG);
    expect(calls[1]!.input.idempotencyKey).not.toBe(calls[0]!.input.idempotencyKey);
  });
});

describe("a takeover's Reload (#696)", () => {
  beforeEach(() => vi.mocked(toast.error).mockClear());

  it('a conflict on a new takeover is worded as lost answers; one on a takeover Reload opened, as someone else’s change', async () => {
    const server = keepingKeys([0, 3]);
    const { store } = scheduleStore();
    await lostTwice(store);
    expect(takeoverConflict(store.getState().schedule)).toMatch(/^Your takeover was made, but the answers to it were lost/);

    vi.mocked(getSchedule).mockResolvedValueOnce({ entries: [takeover(2)] } as never);
    await store.getState().reloadTakeover(ORG);
    // Someone else changes it before Take over now.
    server.rows.set('sch_1', { ...server.rows.get('sch_1')!, version: 3 });
    await store.getState().startTakeover(ORG);
    expect(store.getState().schedule.takeovers[DIALOG]).toMatchObject({ state: { kind: 'stale' } });
    expect(takeoverConflict(store.getState().schedule)).toMatch(/^Someone else changed this takeover since you reloaded it\./);

    // A new takeover opened after it is new again.
    store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    expect(takeoverConflict(store.getState().schedule)).toMatch(/^Your takeover was made/);
  });

  it('a read that fails keeps the dialog, with Reload, and says the takeover waits on the Schedule', async () => {
    keepingKeys([0, 3]);
    const { store } = scheduleStore();
    await lostTwice(store);
    vi.mocked(getSchedule).mockRejectedValueOnce(new Error('Could not reach SignForge.'));
    await store.getState().reloadTakeover(ORG);
    expect(store.getState().schedule.takeovers[DIALOG]).toMatchObject({ record: 'sch_1', state: { kind: 'stale' } });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Not reloaded', {
      description: 'Could not read the Schedule. The takeover is on it, not published: reload again to start it.',
    });
  });

  it('a takeover gone from the Schedule closes the dialog and says so', async () => {
    keepingKeys([0, 3]);
    const { store } = scheduleStore();
    await lostTwice(store);
    vi.mocked(getSchedule).mockResolvedValueOnce({ entries: [] } as never);
    await store.getState().reloadTakeover(ORG);
    expect(store.getState().schedule.takeovers).toEqual({});
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Not reloaded', { description: 'The takeover is no longer on the Schedule: it was ended or deleted.' });
  });
});

describe('a change to an entry', () => {
  const entry = { id: 'sch_1', playlistId: 'pls_breakfast', target: 'org', priority: 0, days: null, version: 2 } as ScheduleEntryView;
  beforeEach(() => vi.mocked(toast.error).mockClear());

  /** The entry dialog changing `entry`, gone stale on someone else's change. */
  async function stale(store: ReturnType<typeof scheduleStore>['store']) {
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    replies.push({ status: 409, body: { error: 'conflict', message: 'stale', details: { version: 3 } } });
    await store.getState().saveEntry(ORG);
  }

  it('sends the version it opened with; a conflict keeps the edit, and Reload opens the entry as it is now', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    replies.push({ status: 409, body: { error: 'conflict', message: 'stale', details: { version: 3 } } });
    await store.getState().saveEntry(ORG);
    expect(calls[0]).toMatchObject({ name: 'save_schedule_entry', input: { scheduleEntryId: 'sch_1', priority: 5, ifVersion: 2 } });
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'stale' }, edit: { priority: 5 } });

    vi.mocked(getSchedule).mockResolvedValueOnce({ entries: [{ ...entry, priority: 9, version: 3 }] } as never);
    await store.getState().reloadEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'opened' }, version: 3, edit: { priority: 9 } });
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("Reload's read that fails keeps the dialog and the edit, with Reload, and says so (#698)", async () => {
    const { store } = scheduleStore();
    await stale(store);
    vi.mocked(getSchedule).mockRejectedValueOnce(new Error('Could not reach SignForge.'));
    await store.getState().reloadEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ record: 'sch_1', state: { kind: 'stale' }, edit: { priority: 5 } });
    expect(toast.error).toHaveBeenCalledExactlyOnceWith('Not reloaded', {
      description: 'Could not read the Schedule. Your change is kept here: reload again to see the entry as it is now.',
    });
  });

  it('Reload of an entry gone from the Schedule, or removed and waiting for a publish, closes the dialog and says so (#698)', async () => {
    for (const entries of [[], [{ ...entry, version: 3, deleted: true }]]) {
      vi.mocked(toast.error).mockClear();
      const { store } = scheduleStore();
      await stale(store);
      vi.mocked(getSchedule).mockResolvedValueOnce({ entries } as never);
      await store.getState().reloadEntry(ORG);
      expect(store.getState().schedule.entries).toEqual({});
      expect(toast.error).toHaveBeenCalledExactlyOnceWith('Not reloaded', {
        description: 'The entry was removed from the Schedule, so there is nothing to change.',
      });
    }
  });
});

/** An answer the test gives when it chooses. */
function held() {
  let give: (r: Reply | null) => void = () => {};
  const promise = new Promise<Reply | null>((resolve) => (give = resolve));
  return { promise, give };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('a dialog closed while it saves, and opened again (review of #153, 2)', () => {
  it('the new entry saves on its own: the old one refused does not leave it stuck at saving', async () => {
    const { store } = scheduleStore();
    const first = held();
    replies.push(first.promise);
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast' });
    const saving = store.getState().saveEntry(ORG);
    await flush();
    store.getState().closeScheduleDialog();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_lunch' });
    replies.push({ status: 400, body: { error: 'error', message: 'Refused again' } });
    const again = store.getState().saveEntry(ORG);
    first.give({ status: 400, body: { error: 'error', message: 'Refused' } });
    await Promise.all([saving, again]);
    expect(calls.map((c) => c.input.playlistId)).toEqual(['pls_breakfast', 'pls_lunch']);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'refused', error: 'Refused again' } });

    await store.getState().saveEntry(ORG);
    expect(calls).toHaveLength(3);
  });

  it('two takeovers started from the dialog, one before it was closed, are each published', async () => {
    const { store, publishSchedule } = scheduleStore();
    const first = held();
    replies.push(first.promise, { status: 200, body: { entry: { id: 'sch_2' } } });
    store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    const starting = store.getState().startTakeover(ORG);
    await flush();
    store.getState().closeScheduleDialog();
    store.getState().openTakeover(ORG, { playlistId: 'pls_lunch' });
    const again = store.getState().startTakeover(ORG);
    first.give({ status: 200, body: { entry: { id: 'sch_1' } } });
    await Promise.all([starting, again]);
    // Each with its own dialog's default to make first, should there be none (#243).
    expect(publishSchedule.mock.calls).toEqual([
      [ORG, ['sch_1'], { choice: undefined, publishDefault: false }, []],
      [ORG, ['sch_2'], { choice: undefined, publishDefault: false }, []],
    ]);
  });
});

describe('a not_found about the playlist an entry names (review of #153, 3)', () => {
  it('is shown in the dialog, and a fixed entry is sent', async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_deleted' });
    replies.push({ status: 404, body: { error: 'not_found', message: 'playlist pls_deleted not found' } });
    await store.getState().saveEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'refused', error: 'playlist pls_deleted not found' } });
    store.getState().editEntry({ playlistId: 'pls_lunch' });
    replies.push(made);
    await store.getState().saveEntry(ORG);
    expect(calls.map((c) => c.input.playlistId)).toEqual(['pls_deleted', 'pls_lunch']);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'saved' } });
  });
});

describe('save and publish (#181)', () => {
  it('saves the entry, closes the dialog and publishes the entry it saved, alone', async () => {
    const { store, publishEntry } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_holiday', target: 'screen', screenId: 'scr_1' });
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(calls.map((c) => c.name)).toEqual(['save_schedule_entry']);
    expect(calls[0]!.input).toMatchObject({ playlistId: 'pls_holiday', target: 'screen', screenId: 'scr_1' });
    expect(publishEntry).toHaveBeenCalledWith(ORG, 'sch_1', { choice: undefined, publishDefault: false }, []);
    expect(store.getState().schedule.entries).toEqual({});
  });

  it('asks about sample text before it saves: Edit first saves nothing; Publish anyway passes what was acknowledged (#360)', async () => {
    const cancelled = scheduleStore(null);
    cancelled.store.getState().openNewEntry(ORG, { playlistId: 'pls_holiday', target: 'screen', screenId: 'scr_1' });
    await cancelled.store.getState().saveAndPublishEntry(ORG);
    expect(calls).toEqual([]);
    expect(cancelled.publishEntry).not.toHaveBeenCalled();
    expect(cancelled.checkSampleText).toHaveBeenCalledWith(ORG, {
      playlistId: 'pls_holiday',
      alone: true,
      withDefault: { choice: undefined, publishDefault: false },
      refused: 'Not saved',
    });

    const allowed = scheduleStore([PIER]);
    allowed.store.getState().openNewEntry(ORG, { playlistId: 'pls_holiday', target: 'screen', screenId: 'scr_1' });
    replies.push(made);
    await allowed.store.getState().saveAndPublishEntry(ORG);
    expect(allowed.publishEntry).toHaveBeenCalledWith(ORG, 'sch_1', { choice: undefined, publishDefault: false }, [PIER]);
  });

  it('publishes nothing when the save is refused, and keeps the dialog with the refusal', async () => {
    const { store, publishEntry } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_holiday', target: 'screen', screenId: 'scr_1' });
    replies.push({ status: 400, body: { error: 'invalid_input', message: 'Choose a playlist that exists.' } });
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).not.toHaveBeenCalled();
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'refused', error: 'Choose a playlist that exists.' } });
  });
});

describe('the default playlist a publish from the dialogs asks for, with none yet (#243)', () => {
  it('passes the one chosen for a narrower entry, its own playlist or none, and never its playlist unchosen (#848)', async () => {
    const { store, publishEntry } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast', target: 'screen', screenId: 'scr_1' });
    expect(defaultUnchosen(store.getState().schedule.entries[DIALOG]!.edit, false)).toBe(true);
    // With a default already, or for an entry that makes one itself, there is nothing to choose.
    expect(defaultUnchosen(store.getState().schedule.entries[DIALOG]!.edit, true)).toBe(false);
    expect(defaultUnchosen(store.getState().schedule.entries[DIALOG]!.edit, false, true)).toBe(false);
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).toHaveBeenLastCalledWith(ORG, 'sch_1', { choice: undefined, publishDefault: false }, []);

    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast', target: 'screen', screenId: 'scr_1' });
    store.getState().editEntry({ firstDefault: 'pls_breakfast' });
    expect(defaultUnchosen(store.getState().schedule.entries[DIALOG]!.edit, false)).toBe(false);
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).toHaveBeenLastCalledWith(ORG, 'sch_1', { choice: 'pls_breakfast', publishDefault: false }, []);

    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast', target: 'org', from: '06:00', to: '10:30' });
    store.getState().editEntry({ firstDefault: '' });
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).toHaveBeenLastCalledWith(ORG, 'sch_1', { choice: '', publishDefault: false }, []);
  });

  it('passes none for an entry on every screen at all hours: its publish makes the default itself', async () => {
    const { store, publishEntry } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_all_day' });
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).toHaveBeenLastCalledWith(ORG, 'sch_1', { choice: undefined, publishDefault: false }, []);
  });

  it("passes a takeover's chosen default, another playlist than its own", async () => {
    const { store, publishSchedule } = scheduleStore();
    store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    store.getState().editTakeover({ firstDefault: 'pls_all_day' });
    replies.push(made);
    await store.getState().startTakeover(ORG);
    expect(publishSchedule).toHaveBeenLastCalledWith(ORG, ['sch_1'], { choice: 'pls_all_day', publishDefault: false }, []);
  });

  it('passes the box ticked to publish a default never published, from either dialog, and only then (#393)', async () => {
    const { store, publishEntry, publishSchedule } = scheduleStore();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_breakfast', target: 'screen', screenId: 'scr_1' });
    store.getState().editEntry({ publishDefault: true });
    replies.push(made);
    await store.getState().saveAndPublishEntry(ORG);
    expect(publishEntry).toHaveBeenLastCalledWith(ORG, 'sch_1', { choice: undefined, publishDefault: true }, []);

    store.getState().openTakeover(ORG, { playlistId: 'pls_flash' });
    store.getState().editTakeover({ publishDefault: true });
    replies.push(made);
    await store.getState().startTakeover(ORG);
    expect(publishSchedule).toHaveBeenLastCalledWith(ORG, ['sch_1'], { choice: undefined, publishDefault: true }, []);
  });
});

describe('the entry dialog saves itself (#366)', () => {
  const entry = { id: 'sch_1', playlistId: 'pls_breakfast', target: 'org', priority: 0, days: null, version: 2 } as ScheduleEntryView;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it('a second after the last edit, with the version it opened on, and then the one its save left', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 4 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1);
    store.getState().editEntry({ priority: 5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS - 1);
    expect(calls).toEqual([]);
    replies.push({ status: 200, body: { entry: { id: 'sch_1', version: 3 } } });
    await vi.advanceTimersByTimeAsync(1);
    expect(calls.map((c) => c.input)).toEqual([expect.objectContaining({ scheduleEntryId: 'sch_1', priority: 5, ifVersion: 2 })]);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ version: 3, state: { kind: 'saved' } });

    store.getState().editEntry({ priority: 6 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls[1]!.input).toMatchObject({ scheduleEntryId: 'sch_1', priority: 6, ifVersion: 3 });
  });

  it("a new entry is made once, then changed at the version it was made at, and stays new in the dialog's words", async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG);
    store.getState().editEntry({ playlistId: 'pls_breakfast' });
    replies.push(made);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    store.getState().editEntry({ priority: 2 });
    replies.push({ status: 200, body: { entry: { id: 'sch_1', version: 2 } } });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls.map((c) => c.input)).toEqual([
      expect.objectContaining({ playlistId: 'pls_breakfast', idempotencyKey: expect.any(String) }),
      expect.objectContaining({ scheduleEntryId: 'sch_1', priority: 2, ifVersion: 1 }),
    ]);
    await store.getState().closeEntry(ORG);
    expect(toast.success).toHaveBeenCalledWith('Scheduled, as a draft', { description: 'Publish to send it to screens.' });
  });

  it('an edit the server would refuse is not sent, and Done keeps it open until Discard changes', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ days: [] });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls).toEqual([]);
    const d = store.getState().schedule.entries[DIALOG]!;
    expect(d.state).toEqual({ kind: 'invalid' });
    expect(closeLoses(d)).toBe(true);
    await store.getState().closeEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { days: [] } });
    store.getState().closeScheduleDialog();
    expect(store.getState().schedule.entries).toEqual({});
    expect(calls).toEqual([]);
  });

  it('Done sends an edit still waiting, then closes once it is saved, saying so', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    replies.push({ status: 200, body: { entry: { id: 'sch_1', version: 3 } } });
    await store.getState().closeEntry(ORG);
    expect(calls.map((c) => c.input)).toEqual([expect.objectContaining({ priority: 5, ifVersion: 2 })]);
    expect(store.getState().schedule.entries).toEqual({});
    expect(toast.success).toHaveBeenCalledWith('Saved, as a draft', { description: 'Publish to send it to screens.' });
    // Its autosave was let go: nothing more is sent.
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls).toHaveLength(1);
  });

  it('Done on a new entry the page opened filled in (Schedule on screens…) makes it; on a blank one it makes nothing', async () => {
    const { store } = scheduleStore();
    store.getState().openNewEntry(ORG);
    await store.getState().closeEntry(ORG);
    expect(calls).toEqual([]);
    expect(store.getState().schedule.entries).toEqual({});

    store.getState().openNewEntry(ORG, { playlistId: 'pls_holiday' });
    replies.push(made);
    await store.getState().closeEntry(ORG);
    expect(calls.map((c) => c.input)).toEqual([expect.objectContaining({ playlistId: 'pls_holiday', target: 'org', idempotencyKey: expect.any(String) })]);
    expect(store.getState().schedule.entries).toEqual({});
    expect(toast.success).toHaveBeenCalledWith('Scheduled, as a draft', { description: 'Publish to send it to screens.' });
  });

  it('Done on an entry not changed closes it and sends nothing', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    await store.getState().closeEntry(ORG);
    expect(store.getState().schedule.entries).toEqual({});
    expect(calls).toEqual([]);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a refused save stays open with its refusal at Done; the edit is kept', async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    replies.push({ status: 400, body: { error: 'invalid_input', message: 'Refused' } });
    await store.getState().closeEntry(ORG);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { priority: 5 }, state: { kind: 'refused', error: 'Refused' } });
    expect(closeLoses(store.getState().schedule.entries[DIALOG]!)).toBe(true);
  });

  /** The entry opened and its priority set to 5, autosaved and on its way: `first` answers that save; the next reply is version 4. */
  async function savingFive() {
    const { store } = scheduleStore();
    const first = held();
    replies.push(first.promise, { status: 200, body: { entry: { id: 'sch_1', version: 4 } } });
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    return { store, first };
  }

  it('an edit made while a save is on its way is kept and sent after it, one save at a time', async () => {
    const { store, first } = await savingFive();
    store.getState().editEntry({ priority: 7 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls).toHaveLength(1);
    first.give({ status: 200, body: { entry: { id: 'sch_1', version: 3 } } });
    await settle();
    await settle();
    expect(calls.map((c) => c.input)).toEqual([expect.objectContaining({ priority: 5, ifVersion: 2 }), expect.objectContaining({ priority: 7, ifVersion: 3 })]);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { priority: 7 }, version: 4, state: { kind: 'saved' } });
  });

  it('Done while a save is on its way that is then refused stays open with the refusal; the edit is kept', async () => {
    const { store, first } = await savingFive();
    const closing = store.getState().closeEntry(ORG);
    first.give({ status: 400, body: { error: 'invalid_input', message: 'Refused' } });
    await closing;
    expect(calls).toHaveLength(1);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { priority: 5 }, state: { kind: 'refused', error: 'Refused' } });
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('Done while a save is on its way, then an edit before it is answered: it stays open, and the edit is saved after', async () => {
    const { store, first } = await savingFive();
    const closing = store.getState().closeEntry(ORG);
    store.getState().editEntry({ priority: 7 });
    first.give({ status: 200, body: { entry: { id: 'sch_1', version: 3 } } });
    await closing;
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { priority: 7 }, version: 3, state: { kind: 'editing' } });
    expect(toast.success).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls.map((c) => c.input)).toEqual([expect.objectContaining({ priority: 5, ifVersion: 2 }), expect.objectContaining({ priority: 7, ifVersion: 3 })]);
    await store.getState().closeEntry(ORG);
    expect(store.getState().schedule.entries).toEqual({});
    expect(calls).toHaveLength(2);
  });

  it("a save still waiting when its dialog was discarded never sends the next dialog's entry", async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    store.getState().closeScheduleDialog();
    store.getState().openNewEntry(ORG, { playlistId: 'pls_lunch' });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    expect(calls).toEqual([]);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ state: { kind: 'opened' } });
  });

  it("a stale entry's edit queues no save; Done keeps it for Reload", async () => {
    const { store } = scheduleStore();
    store.getState().openEditEntry(ORG, entry);
    store.getState().editEntry({ priority: 5 });
    replies.push({ status: 409, body: { error: 'conflict', message: 'stale', details: { version: 3 } } });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    store.getState().editEntry({ priority: 6 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_MS);
    await store.getState().closeEntry(ORG);
    expect(calls).toHaveLength(1);
    expect(store.getState().schedule.entries[DIALOG]).toMatchObject({ edit: { priority: 6 }, state: { kind: 'stale' } });
  });
});
