/**
 * Versioned drafts (GLOSSARY.md): an edit to a versioned record, from the first change to the save
 * that keeps it, for every editor store. Plain TypeScript: a store's slice keeps the drafts in its
 * state through `state`, and its components read them from there.
 *
 * A draft knows the org it was made in, the record it edits and the version that edit builds on,
 * which its save sends as `ifVersion`. Saves of one record run one at a time; a save asked for
 * while one runs becomes one follow-up with the latest edit, and the caller awaiting either
 * resolves once both are done. Each save's answer moves every draft of the record that was on the
 * old version to the new one, so another form's edit does not conflict with this one's save. A
 * conflict keeps the edit, marks it stale and saves nothing more until Reload drops it; nothing is
 * merged or overwritten. A draft is saved only in its own org, and an answer that comes after the
 * tab has left that org changes nothing there. A create's idempotency key is made with the draft
 * and kept for every retry until a save is answered, so a retry after a lost answer makes no
 * second one; a retry with changed fields after a lost answer learns the record the lost one made
 * and changes it (`put`), unless the tab has left the org, as does a retry after a later step of
 * a save failed; `create` does the same for a record the draft does not edit. A save belongs to
 * the draft it was asked for: a draft dropped and started again at the same key (a dialog closed
 * and opened) is another, with saves and outcomes of its own. Autosave is a debounce on top (`autosave`).
 *
 * A draft's save stands in one `DraftState`, and `step` makes every change to it: what a page shows,
 * and whether closing the tab could lose an edit (`savesWaiting`), are read from that state alone.
 *
 * A saved draft stands for the record at the version it saved. While the record the page holds is
 * still at that version, the page shows the draft and the next edit builds on it; once the record
 * has moved on (someone else saved, and the page read it), the page shows the record and the next
 * edit starts from it. `shown` and `edit` decide this the same way, so what a page shows is what
 * its next save sends.
 */
import { isKeyReused, isStale, Refusal, toolMessage } from '~/lib/tools';

/**
 * Where a draft's save stands, one of:
 * - `opened`: started from the record (a dialog opened) and not changed: closing the tab loses nothing.
 * - `editing`: changed and not sent.
 * - `invalid`: the server would refuse it as it is, so it is not sent until changed.
 * - `saving`: a save is on its way; `followUp` when another, with the latest edit, is asked for after it.
 * - `saved`: the record at `version` is this edit, since `at`.
 * - `refused`: its save was refused for `error`, and is sent again only when asked.
 * - `stale`: someone else changed the record since: the edit is kept, never sent, until Reload drops it.
 * - `gone`: the record itself was deleted (`error` says so): nothing more is saved.
 */
export type DraftState =
  | { kind: 'opened' }
  | { kind: 'editing' }
  | { kind: 'invalid' }
  | { kind: 'saving'; followUp: boolean }
  | { kind: 'saved'; at: number }
  | { kind: 'refused'; error: string }
  | { kind: 'stale' }
  | { kind: 'gone'; error: string };

/** What happens to a draft. `send` is a save's turn to go, after any save of the record before it. */
export type DraftEvent =
  | { type: 'edit' }
  | { type: 'save'; invalid: boolean }
  | { type: 'send'; invalid: boolean }
  | { type: 'answer'; edited: boolean; at: number }
  | { type: 'refusal'; error: string }
  | { type: 'conflict' }
  | { type: 'notFound'; error: string }
  | { type: 'orgLeft' };

/**
 * Every transition of a draft's state. An event a state does not expect (an answer with no save on its way) leaves it.
 * Dropping a draft (Reload, Discard, a closed dialog) removes it in any state.
 */
export function step(state: DraftState, event: DraftEvent): DraftState {
  switch (event.type) {
    case 'edit':
      // A stale or deleted record's edit is kept and never sent; a refused one keeps its refusal shown until it is sent again.
      if (state.kind === 'stale' || state.kind === 'gone' || state.kind === 'refused' || state.kind === 'saving') return state;
      return { kind: 'editing' };
    case 'save':
      if (state.kind === 'saving') return event.invalid ? state : { kind: 'saving', followUp: true };
      if (state.kind === 'saved' || state.kind === 'stale' || state.kind === 'gone') return state;
      return event.invalid ? { kind: 'invalid' } : { kind: 'saving', followUp: false };
    case 'send':
      if (state.kind !== 'saving') return state;
      return event.invalid ? { kind: 'invalid' } : { kind: 'saving', followUp: false };
    case 'answer':
      if (state.kind !== 'saving') return state;
      // Saved, unless a field was typed meanwhile and not sent: that one is still to save (#479).
      if (!event.edited) return { kind: 'saved', at: event.at };
      return state.followUp ? state : { kind: 'editing' };
    case 'refusal':
      return state.kind === 'saving' ? { kind: 'refused', error: event.error } : state;
    case 'conflict':
      return state.kind === 'saving' ? { kind: 'stale' } : state;
    case 'notFound':
      return state.kind === 'saving' ? { kind: 'gone', error: event.error } : state;
    case 'orgLeft':
      // Not saved, nor shown as refused, in an org the tab has left.
      return state.kind === 'saving' ? { kind: 'editing' } : state;
  }
}

/** The conflict's words, the same on every page. */
const STALE = 'This changed since you opened it.';

/** Why the draft's last save failed, to show with the edit. */
export const draftError = (state: DraftState) => (state.kind === 'refused' || state.kind === 'gone' ? state.error : state.kind === 'stale' ? STALE : null);

/** Whether a save asked for now sends the draft, or a follow-up of it: what an autosave waits to do. */
export const sendable = (state: DraftState) => state.kind === 'editing' || state.kind === 'refused' || state.kind === 'saving';

/** Whether closing the tab now could lose the draft: changed and not saved, its save on its way, refused or stale. */
const unsaved = (state: DraftState) => state.kind !== 'opened' && state.kind !== 'saved' && state.kind !== 'gone';

/** One draft, as the store keeps it. */
export interface Draft<E> {
  /** Which draft this is: one dropped and started again at the same key is another. */
  id: string;
  /** The org it was made in: it is saved there only. */
  orgId: string;
  /** The record it edits, which several drafts can share (two settings forms); null for a create not yet answered. */
  record: string | null;
  /** The record's version the edit builds on: sent as `ifVersion`, moved on by each save. Null for a create. */
  version: number | null;
  edit: E;
  /** A create's idempotency key: kept for every retry, a new one once a save is answered. */
  idempotencyKey: string;
  state: DraftState;
}

/** A store's drafts, by the key it gives each one. */
export type Drafts<E> = Readonly<Record<string, Draft<E>>>;

/** Where a draft starts: the record as the page holds it. */
interface DraftStart<E> {
  orgId: string;
  record: string | null;
  version: number | null;
  edit: E;
}

/** What a save's answer says: the record's version now, and the record a create made. */
export interface Saved<E> {
  version?: number;
  record?: string;
  /**
   * What of the edit still stands for the record at `version` once it is saved, when not all of it
   * does: a field saved outside the record's version (the org's name, renamed through Better Auth)
   * must not be shown, or sent again, as if the version vouched for it.
   */
  edit?: E;
}

/** A record as a create or change answers it. */
export interface Made {
  record: string;
  version: number;
}

/** How `put` makes the draft's record with `input`, and changes it once made. */
interface Writes<I> {
  create: (input: I, idempotencyKey: string) => Promise<Made>;
  change: (made: Made, input: I) => Promise<Made>;
}

/** One save to send: the draft as it stands, what the page gave with the save, and `moved` for a save made of several writes. */
interface SaveCall<E, C> {
  key: string;
  draft: Draft<E>;
  context: C;
  /** The record is at `version` now, part-way through the save: a later step that fails keeps it. */
  moved: (version: number) => void;
  /**
   * Saves `input` as the draft's record: changes it once the draft has one, else creates it under the draft's
   * idempotency key, never twice. A create whose answer was lost may have made the record, and then the server refuses
   * other input under the key: each input sent under it unanswered is sent again, which answers with the record it
   * made; the draft takes that record on at once, so a change whose answer is lost too conflicts on a record Reload
   * finds, and the change goes to it. A create answered takes its record on at once too, so a retry after a later step
   * of the save failed changes it.
   */
  put: <I>(input: I, writes: Writes<I>) => Promise<Made>;
  /**
   * Makes a record the draft does not edit (a screen's new group) under the draft's idempotency key, recovering a lost
   * answer as `put` does: the replay finds what the lost create made, and the change goes to it. The record made or
   * found is kept until the save is answered, and each retry changes it, so a change whose answer is lost too conflicts.
   */
  create: <I>(input: I, writes: Writes<I>) => Promise<Made>;
}

/** Time, for when a draft was saved and for autosave: the real clock in the app, a fake one in tests. */
export interface Clock {
  now: () => number;
  /** Runs `run` after `ms`; the function returned cancels it. */
  after: (ms: number, run: () => void) => () => void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

/** What the drafts module needs from the store that holds it. */
export interface DraftsOptions<E, C> {
  /** The drafts in the store's state. */
  state: { read: () => Drafts<E>; write: (change: (drafts: Drafts<E>) => Drafts<E>) => void };
  /** Sends one save. A refusal is thrown as a `Refusal`, as `callTool` throws it. */
  save: (call: SaveCall<E, C>) => Promise<Saved<E>>;
  /** Makes an id: a draft's own, and its idempotency key. */
  makeId: () => string;
  /** The org the tab shows now, or undefined outside the app shell. */
  currentOrg: () => string | undefined;
  clock: Clock;
  /** Whether the server would refuse the draft as it is: then it is marked invalid, not sent. */
  invalid?: (draft: Draft<E>, key: string) => boolean;
  /**
   * Whether a refusal says the record itself was deleted, for a page that says so: then nothing
   * more is saved. Without it, every refusal is only shown. A create is never gone.
   */
  gone?: (refusal: Refusal, key: string) => boolean;
}

/** The drafts of one store. */
export interface VersionedDrafts<E, C> {
  /** Starts the draft at `key` with `start`, or replaces it: a dialog or editor opened afresh. */
  open: (key: string, start: DraftStart<E>) => void;
  /**
   * Changes the draft at `key`. With none in that org, or a saved one whose record has moved on
   * from the version it saved, it starts from `start`. `start` is the record as the page holds it
   * at this moment, read where the edit is made (the stores read their Query cache by id), never a
   * copy kept from earlier: an older one would make a saved draft look moved on.
   */
  edit: (key: string, start: DraftStart<E>, change: (edit: E) => E) => void;
  /** Changes the draft at `key`, if there is one. */
  update: (key: string, change: (edit: E) => E) => void;
  /**
   * Saves the draft at `key` now, with what the page knows (`context`). Resolves once the save in
   * flight, if any, and the one asked for here are done, with that draft as they left it, even if
   * it has been dropped since; at once when there is nothing to save. Undefined with no draft.
   */
  save: (key: string, context: C) => Promise<Draft<E> | undefined>;
  /** Drops the draft at `key`: Reload after a conflict, Discard, a closed dialog. A save on its way finishes and changes nothing here. */
  drop: (key: string) => void;
  /** Drops every draft, as after an org switch. */
  forget: () => void;
}

/** Whether a saved draft still stands for the record the page holds at `version`. */
const current = <E>(d: Draft<E>, version: number | null) => d.state.kind !== 'saved' || d.version === version;

/**
 * The edit a page shows for the record it holds at `version`: the draft's, unless there is none or
 * it is saved and the record has moved on since. Null means the page shows the record.
 */
export const shown = <E>(draft: Draft<E> | undefined, version: number | null): E | null => (draft && current(draft, version) ? draft.edit : null);

/**
 * The saves of one draft, from the first until its state leaves `saving`: the page's latest context for the next to
 * send, the edit the one on its way sent (none before the first goes), and the draft as they leave it.
 */
interface Flight<E, C> {
  context: C;
  sent?: E;
  done: Promise<Draft<E>>;
  result: Draft<E>;
}

export function createVersionedDrafts<E, C = void>(options: DraftsOptions<E, C>): VersionedDrafts<E, C> {
  const { clock } = options;
  const forget = () => options.state.write(() => ({}));
  const here = (orgId: string) => options.currentOrg() === orgId;
  const store: Store = { forget, unsaved: () => Object.values(options.state.read()).some((d) => here(d.orgId) && unsaved(d.state)) };
  const write = (change: (drafts: Drafts<E>) => Drafts<E>) => {
    stores.add(store);
    options.state.write(change);
  };
  /** By draft id. */
  const flights = new Map<string, Flight<E, C>>();
  /** The last save queued on each record that is still to finish, by org and record: the next one waits for it. */
  const lanes = new Map<string, Promise<unknown>>();
  /** By idempotency key, each create sent under it that got no answer, to send again: one of them may have made the record. */
  const unanswered = new Map<string, (() => Promise<Made>)[]>();
  /** By idempotency key, a record made that the draft does not edit (a screen's new group), as the last write to it answered. */
  const adopted = new Map<string, Made>();

  /** Changes the draft `id` at `key`, if it is still there. */
  const change = (key: string, id: string, f: (d: Draft<E>) => Draft<E>) =>
    write((drafts) => {
      const d = drafts[key];
      return d?.id === id ? { ...drafts, [key]: f(d) } : drafts;
    });

  const fresh = (start: DraftStart<E>): Draft<E> => ({ ...start, id: options.makeId(), idempotencyKey: options.makeId(), state: { kind: 'opened' } });

  /**
   * The saved draft `id` at `key`, and every draft of `record` in `orgId` at another key still on
   * `from`, goes to `to`. A draft opened again at the same key (the editor closed and opened while
   * it saved) edits the same fields from an older read: it stays, and its save conflicts rather
   * than undoing this one.
   */
  const advance = (key: string, id: string, orgId: string, record: string | null, from: number | null, to: number) =>
    write((drafts) =>
      Object.fromEntries(
        Object.entries(drafts).map(([k, d]) => [
          k,
          d.orgId === orgId && d.version === from && (k === key ? d.id === id : record !== null && d.record === record) ? { ...d, version: to } : d,
        ]),
      ),
    );

  /**
   * Sends the draft as it stands now: the first save, or the follow-up with the latest edit. Resolves with whether a
   * follow-up is to go next; otherwise the flight has ended, in the same turn as the state that ended it.
   */
  async function attempt(key: string, flight: Flight<E, C>): Promise<boolean> {
    const { id, orgId } = flight.result;
    /** Moves this draft on, in the store if it is still there, and in the outcome its saves resolve with. */
    const settle = (f: (x: Draft<E>) => Draft<E>) => {
      change(key, id, f);
      const now = options.state.read()[key];
      flight.result = now?.id === id ? now : f(flight.result);
    };
    const on = (event: DraftEvent) => settle((x) => ({ ...x, state: step(x.state, event) }));
    const end = () => {
      if (flight.result.state.kind === 'saving' && flight.result.state.followUp) return true;
      flights.delete(id);
      return false;
    };
    const d = options.state.read()[key]?.id === id ? options.state.read()[key] : undefined;
    if (!d) {
      // Dropped (a dialog closed) before this save went: it was never sent, and nothing more is.
      flight.result = { ...flight.result, state: { kind: 'editing' } };
      return end();
    }
    if (!here(orgId)) return (on({ type: 'orgLeft' }), end());
    on({ type: 'send', invalid: options.invalid?.(d, key) ?? false });
    if (flight.result.state.kind !== 'saving') return end();
    const sent = d.edit;
    flight.sent = sent;
    let at = d.version;
    const moved = (version: number) => {
      if (!here(orgId)) return;
      advance(key, id, orgId, d.record, at, version);
      at = version;
      flight.result = { ...flight.result, version };
    };
    /**
     * Creates under the draft's idempotency key, never twice; `found` takes on the record made, as its answer or a replay
     * finds it, before anything else goes: a later step of the save that fails leaves it held, and the retry changes it.
     */
    const create = async <I>(input: I, { create, change }: Writes<I>, found: (made: Made) => void): Promise<Made> => {
      const key = d.idempotencyKey;
      try {
        const made = await create(input, key);
        unanswered.delete(key);
        found(made);
        return made;
      } catch (err) {
        if (err instanceof Refusal && (err.code === 'network' || err.code === 'error'))
          unanswered.set(key, [...(unanswered.get(key) ?? []), () => create(input, key)]);
        if (!isKeyReused(err)) throw err;
        for (const replay of unanswered.get(key) ?? []) {
          let made: Made;
          try {
            made = await replay();
          } catch (again) {
            if (isKeyReused(again)) continue;
            throw again;
          }
          // The tab has left the org: the change would go to the new one, where nothing was made. The replays stay, for a
          // save there once the tab is back.
          if (!here(orgId)) throw err;
          unanswered.delete(key);
          found(made);
          return change(made, input);
        }
        throw err;
      }
    };
    const put = <I>(input: I, writes: Writes<I>): Promise<Made> =>
      // A held record: its version is known.
      d.record !== null
        ? writes.change({ record: d.record, version: d.version! }, input)
        : create(input, writes, (made) => {
            settle((x) => ({ ...x, record: made.record, version: made.version }));
            at = made.version;
          });
    /** Once made, or found by a replay, the record is changed by every retry, as `put` changes the draft's own. */
    const other = async <I>(input: I, writes: Writes<I>): Promise<Made> => {
      const held = adopted.get(d.idempotencyKey);
      const made = held ? await writes.change(held, input) : await create(input, writes, (m) => adopted.set(d.idempotencyKey, m));
      adopted.set(d.idempotencyKey, made);
      return made;
    };
    try {
      const answer = await options.save({ key, draft: d, context: flight.context, moved, put, create: other });
      if (!here(orgId)) return (on({ type: 'orgLeft' }), end());
      if (answer.version !== undefined) moved(answer.version);
      adopted.delete(d.idempotencyKey);
      settle((x) => ({
        ...x,
        record: answer.record ?? x.record,
        edit: x.edit === sent ? (answer.edit ?? x.edit) : x.edit,
        idempotencyKey: options.makeId(),
        state: step(x.state, { type: 'answer', edited: x.edit !== sent, at: clock.now() }),
      }));
    } catch (err) {
      // A refused save, a follow-up asked for meanwhile included, is not tried again until it is asked for again.
      if (!here(orgId)) return (on({ type: 'orgLeft' }), end());
      if (isStale(err)) on({ type: 'conflict' });
      else if (d.record !== null && err instanceof Refusal && (options.gone?.(err, key) ?? false)) on({ type: 'notFound', error: toolMessage(err) });
      else on({ type: 'refusal', error: toolMessage(err) });
    }
    return end();
  }

  function save(key: string, context: C): Promise<Draft<E> | undefined> {
    const d = options.state.read()[key];
    if (!d || !here(d.orgId)) return Promise.resolve(d);
    const flight = flights.get(d.id);
    // Nothing typed since the save on its way read the edit: it already sends the latest.
    if (flight?.sent === d.edit) return flight.done;
    // Still waiting for the record's save before it: it sends the edit as it stands when it goes, with what the page knows now.
    if (flight && flight.sent === undefined) {
      flight.context = context;
      return flight.done;
    }
    const state = step(d.state, { type: 'save', invalid: options.invalid?.(d, key) ?? false });
    change(key, d.id, (x) => ({ ...x, state }));
    if (flight) {
      flight.context = context;
      return flight.done;
    }
    if (state.kind !== 'saving') return Promise.resolve(options.state.read()[key]);
    const lane = `${d.orgId}/${d.record ?? key}`;
    const started: Flight<E, C> = { context, done: Promise.resolve(d), result: { ...d, state } };
    flights.set(d.id, started);
    const run = async () => {
      while (await attempt(key, started));
      if (lanes.get(lane) === started.done) lanes.delete(lane);
      return started.result;
    };
    // With the record free, the save goes now, with the edit as it is when it was asked for.
    const before = lanes.get(lane);
    started.done = before !== undefined ? before.then(run) : run();
    lanes.set(lane, started.done);
    return started.done;
  }

  return {
    open: (key, start) => write((drafts) => ({ ...drafts, [key]: fresh(start) })),

    edit: (key, start, f) =>
      write((drafts) => {
        const d = drafts[key];
        const base = d?.orgId !== start.orgId ? fresh(start) : current(d, start.version) ? d : fresh(start);
        return { ...drafts, [key]: { ...base, edit: f(base.edit), state: step(base.state, { type: 'edit' }) } };
      }),

    update: (key, f) =>
      write((drafts) => {
        const d = drafts[key];
        return d ? { ...drafts, [key]: { ...d, edit: f(d.edit), state: step(d.state, { type: 'edit' }) } } : drafts;
      }),

    save,

    drop: (key) => write((drafts) => Object.fromEntries(Object.entries(drafts).filter(([k]) => k !== key))),

    forget,
  };
}

/** How long after the last edit an editor saves: the spot, playlist and brand kit editors alike (#366). */
export const AUTOSAVE_MS = 1000;

/** What `savesWaiting` and `forgetDrafts` need of each store with drafts. */
interface Store {
  forget: () => void;
  /** Whether a draft of the org on screen could be lost by closing the tab. */
  unsaved: () => boolean;
}

/**
 * Each store with drafts: added at its first write, which only the browser makes, so the server, which makes a store
 * per request, keeps none.
 */
const stores = new Set<Store>();

/**
 * Edits outside these drafts that are not saved (an AI choice that got no answer, #479), by id, each with whether it
 * can still be saved: one of an org the tab has left cannot, so it does not make the tab ask before closing.
 */
const unsavedChoices = new Map<string, () => boolean>();

/**
 * Drops every store's drafts, and every choice counted as not saved: the tab has left the org they were made in (a
 * switch, a create). Kept, they would come back with the tab to that org, shown and counted as unsaved, on a read long
 * gone.
 */
export function forgetDrafts() {
  for (const s of stores) s.forget();
  unsavedChoices.clear();
}

/** An edit outside these drafts that is not saved: counted as theirs are. */
export const noteUnsaved = (id: string, saveable: () => boolean) => void unsavedChoices.set(id, saveable);
/** That edit saved, or let go. */
export const noteSaved = (id: string) => void unsavedChoices.delete(id);

/**
 * Every save still waiting out its autosave delay, in every store. Leaving the org would strand
 * them (a draft saves only in its own org), and closing the tab would lose them: both send them
 * first (`saveWaiting`). Only a waiting save is kept here, so it holds nothing once they have gone.
 */
const waiting = new Set<() => Promise<unknown>>();

/**
 * Autosave: `save(key)` runs `ms` after the last edit of each draft, unless it is edited again first. `cancel(key)` lets
 * a waiting one go, for an action that sends the draft itself and must not race it (a delete, #445).
 */
export function autosave(clock: Clock, ms: number, save: (key: string) => Promise<unknown>): ((key: string) => void) & { cancel: (key: string) => void } {
  const timers = new Map<string, { cancel: () => void; now: () => Promise<unknown> }>();
  const cancel = (key: string) => {
    const waits = timers.get(key);
    if (!waits) return;
    waits.cancel();
    timers.delete(key);
    waiting.delete(waits.now);
  };
  const soon = (key: string) => {
    cancel(key);
    const now = () => {
      cancel(key);
      return save(key);
    };
    timers.set(key, { cancel: clock.after(ms, () => void now()), now });
    waiting.add(now);
  };
  return Object.assign(soon, { cancel });
}

/** Sends every save still waiting out its delay now, and resolves once they are answered. */
export const saveWaiting = () => Promise.all([...waiting].map((now) => now()));

/** Whether an edit in the org on screen is not saved yet: typed and not sent, on its way, refused or stale. Closing the tab now could lose it. */
export const savesWaiting = () => [...stores].some((s) => s.unsaved()) || [...unsavedChoices.values()].some((saveable) => saveable());
