/**
 * The Schedule page (M3-19): the dialogs that make and change a schedule entry or start a
 * takeover, removing one, ending a takeover, and which screen the week view shows.
 *
 * An entry is a draft until it is published (the page's Publish, `publishSchedule`), and so is a
 * removal of one screens play. The entry dialog saves itself a second after the last edit, as the
 * editors do (#366): Done sends an edit still waiting and closes once it is saved; one refused,
 * stale or invalid stays open with why, and only Discard changes lets it go. A takeover is sent at once: started, then published with the
 * playlist and spots it needs; End now is `endTakeover` (./publishing.ts). A dialog checks its
 * entry with the contract's `scheduleEntryProblems`, so the CMS refuses what a screen would.
 *
 * Each dialog's draft is a versioned draft (./versioned-draft.ts): a change sends the entry's
 * version as `ifVersion` (the one the last autosave left) and offers Reload on a conflict (for a new takeover, only its
 * own lost change makes one, and Reload opens the takeover that change made; after a Reload, someone else's change can
 * too, `takeoverConflict`), and a create (a new entry, a takeover)
 * keeps one idempotency key until it is answered, so a retry after a lost answer makes no second; a retry with changed
 * fields learns the entry the lost one made and changes it (`put`).
 */
import { scheduleEntryProblems } from '@signforge/contract';
import type { ToolInput } from '@signforge/tools/inputs';
import { toast } from 'sonner';
import { orgOnScreen } from '~/lib/live';
import type { ScheduleEntryView } from '~/lib/schedule';
import { callTool, toolMessage } from '~/lib/tools';
import { overviewKey } from '~/lib/overview';
import { scheduleKey, scheduleQuery } from '~/queries/schedule';
import type { SliceCreator } from './store';
import { autosave, AUTOSAVE_MS, createVersionedDrafts, draftError, realClock, sendable, type Draft, type Drafts, type Made } from './versioned-draft';

type Target = ScheduleEntryView['target'];

/** A schedule entry in its dialog. Empty strings are fields left out. */
export interface EntryDraft {
  playlistId: string;
  target: Target;
  groupId: string;
  screenId: string;
  priority: number;
  /** Weekdays it plays, 0 = Sunday; all seven means every day. */
  days: number[];
  from: string;
  to: string;
  startDate: string;
  endDate: string;
  /**
   * With no default playlist yet (#243): the one to make the default before publishing, chosen in
   * the dialog. Unset is not chosen yet, which Save and publish waits for (#848); '' is none.
   */
  firstDefault?: string;
  /** The default exists but was never published, and the person ticked to publish it with this (#393). */
  publishDefault?: boolean;
}

/** A takeover in its dialog: until when, as a `datetime-local` value in the browser's time zone. */
interface TakeoverDraft {
  playlistId: string;
  target: Target;
  groupId: string;
  screenId: string;
  until: string;
  /** As an entry's: the default to make first when there is none (#243). Unset is not chosen yet (#848); '' is none. */
  firstDefault?: string;
  /** As an entry's: publish a default never published with it, ticked (#393). */
  publishDefault?: boolean;
}

interface ScheduleState {
  /** The entry dialog's draft (at `DIALOG`): its record is the entry it changes, null for a new one. */
  entries: Drafts<EntryDraft>;
  /** The takeover dialog's draft (at `DIALOG`). */
  takeovers: Drafts<TakeoverDraft>;
  /** The screen the week view shows; null shows the first. */
  weekScreenId: string | null;
  /** The id of the entry draft its dialog opened as a new entry: it stays one in the dialog's words once its first autosave makes it. */
  newEntry: string | null;
  /** The id of the takeover draft Reload opened: one that held a takeover someone else could change. */
  reloadedTakeover: string | null;
}

/** The key of the one dialog's draft. */
export const DIALOG = 'dialog';

/**
 * What a conflict on the takeover dialog's draft means. A takeover is new when its dialog opens, so only the person's own
 * change, made with its answer lost, makes it stale: the takeover was made, and waits on the Schedule, not published.
 * One Reload opened can also be changed by someone else.
 */
export const takeoverConflict = (s: ScheduleState) =>
  s.reloadedTakeover !== null && s.reloadedTakeover === s.takeovers[DIALOG]?.id
    ? 'Someone else changed this takeover since you reloaded it. It is on the Schedule, not published: reload it to see their change and start it.'
    : 'Your takeover was made, but the answers to it were lost on the way. It is on the Schedule, not published: reload it to start it.';

export interface ScheduleSlice {
  schedule: ScheduleState;
  /** Opens a new entry in `orgId`, with what the page chose (a screen's own, say). */
  openNewEntry: (orgId: string, preset?: Partial<EntryDraft>) => void;
  openEditEntry: (orgId: string, entry: ScheduleEntryView) => void;
  /** Changes the dialog's entry; it saves itself `AUTOSAVE_MS` after the last change. */
  editEntry: (patch: Partial<EntryDraft>) => void;
  /** Saves the entry now, the dialog staying open: Try again after a refusal. */
  saveEntry: (orgId: string) => Promise<void>;
  /** Done, Escape or ×: sends an edit still waiting, then closes the dialog once it is saved, unless closing would lose it (`closeLoses`). */
  closeEntry: (orgId: string) => Promise<void>;
  /** Saves the entry, then publishes it alone (`publishEntry`, #181). */
  saveAndPublishEntry: (orgId: string) => Promise<void>;
  /**
   * After a conflict: reads the schedule again and opens the entry as it is now, to make the change again. A read that
   * fails keeps the dialog as it was; an entry gone from the Schedule closes it. Either is said.
   */
  reloadEntry: (orgId: string) => Promise<void>;
  /** Removes an entry: at once if it was never published, else at the next publish. */
  removeEntry: (orgId: string, entry: ScheduleEntryView) => Promise<void>;
  openTakeover: (orgId: string, preset?: Partial<TakeoverDraft>) => void;
  editTakeover: (patch: Partial<TakeoverDraft>) => void;
  /**
   * After a conflict: reads the schedule again and opens the takeover as it is now, to start it. A read that fails keeps
   * the dialog as it was; a takeover gone from the Schedule closes it. Either is said.
   */
  reloadTakeover: (orgId: string) => Promise<void>;
  /** Starts the takeover and publishes it, so screens cut in at once. */
  startTakeover: (orgId: string) => Promise<void>;
  /** Closes either dialog, dropping an edit not saved: Cancel, Discard changes. */
  closeScheduleDialog: () => void;
  chooseWeekScreen: (screenId: string) => void;
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 0];

/** `ms`, to the minute, as a `datetime-local` value in the browser's time zone. */
function localMinute(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Whom an entry is aimed at, as the tools take it. */
const aim = (d: { target: Target; groupId: string; screenId: string }) => ({
  target: d.target,
  ...(d.target === 'group' ? { groupId: d.groupId } : {}),
  ...(d.target === 'screen' ? { screenId: d.screenId } : {}),
});

/** The entry's when, as the tools take it: a field left out is null, every day is no days. */
export const entryWhen = (d: EntryDraft) => ({
  priority: d.priority,
  days: d.days.length === 7 ? null : d.days,
  from: d.from || null,
  to: d.to || null,
  startDate: d.startDate || null,
  endDate: d.endDate || null,
});

/**
 * Whether the entry plays on every screen at all hours, always: one that makes its playlist the
 * org's first default when published (the `publish` tool, #243). For any other, the dialog asks.
 */
export const everywhereAlways = (d: EntryDraft) => d.target === 'org' && d.days.length === 7 && !d.from && !d.to && !d.startDate && !d.endDate;

/**
 * Whether a dialog must wait for its person to choose the first default before it publishes (#848): the org has none,
 * the entry would not make one itself (`everywhereAlways`), and nothing is chosen. A narrower entry's playlist never
 * becomes what every screen plays at every other hour unasked.
 */
export const defaultUnchosen = (d: { firstDefault?: string }, hasDefault: boolean, makesItself = false) =>
  !hasDefault && !makesItself && d.firstDefault === undefined;

/** What is wrong with the dialog's entry, as a screen or the tools would refuse it: empty when it can be saved. */
export function entryProblems(d: EntryDraft): string[] {
  const out: string[] = [];
  if (!d.playlistId) out.push('Choose a playlist.');
  if (d.target === 'group' && !d.groupId) out.push('Choose a group.');
  if (d.target === 'screen' && !d.screenId) out.push('Choose a screen.');
  if (!d.days.length) out.push('Choose at least one day.');
  const w = entryWhen(d);
  const entry = {
    id: 'draft',
    playlist: d.playlistId,
    priority: w.priority,
    target: d.target,
    ...(w.days ? { days: w.days } : {}),
    ...(w.from ? { from: w.from } : {}),
    ...(w.to ? { to: w.to } : {}),
    ...(w.startDate ? { startDate: w.startDate } : {}),
    ...(w.endDate ? { endDate: w.endDate } : {}),
  };
  out.push(...scheduleEntryProblems(entry).map((p) => `${p.replace('schedule entry "draft": ', '').replace(/^./, (c) => c.toUpperCase())}.`));
  if (w.startDate && w.endDate && w.endDate < w.startDate) out.push('The last date is before the first.');
  return out;
}

/**
 * Whether closing the entry dialog now would lose an edit, which only Discard changes does: one refused or stale, or
 * one changed so the server would refuse it. The entry stays as its last save left it.
 */
export const closeLoses = (d: Draft<EntryDraft>) => draftError(d.state) !== null || (d.state.kind !== 'opened' && entryProblems(d.edit).length > 0);

/** An entry as the tools take it. */
const entryFields = (d: EntryDraft) => ({ playlistId: d.playlistId, ...aim(d), ...entryWhen(d) });

/** The entry a tool answers with, as a draft takes it on. */
const madeOf = async (answer: Promise<{ entry: { id: string; version: number } }>): Promise<Made> => {
  const { entry } = await answer;
  return { record: entry.id, version: entry.version };
};

/** Changes an entry or a takeover at the version the draft holds. */
const change = ({ record, version }: Made, fields: Omit<ToolInput<'save_schedule_entry'>, 'scheduleEntryId' | 'ifVersion'>) =>
  madeOf(callTool('save_schedule_entry', { scheduleEntryId: record, ...fields, ifVersion: version }));

export const createScheduleSlice: SliceCreator<ScheduleSlice> = (set, get, { router, queryClient }) => {
  const patch = (fn: (s: ScheduleState) => ScheduleState) => set((s) => ({ schedule: fn(s.schedule) }));
  const refresh = (orgId: string) =>
    Promise.all([queryClient.invalidateQueries({ queryKey: scheduleKey(orgId) }), queryClient.invalidateQueries({ queryKey: overviewKey(orgId) })]);
  const common = { makeId: () => crypto.randomUUID(), currentOrg: () => orgOnScreen(router), clock: realClock };

  const entries = createVersionedDrafts<EntryDraft>({
    ...common,
    state: { read: () => get().schedule.entries, write: (change) => patch((s) => ({ ...s, entries: change(s.entries) })) },
    async save({ draft: { orgId, edit }, put }) {
      const out = await put(entryFields(edit), {
        create: (fields, idempotencyKey) => madeOf(callTool('save_schedule_entry', { ...fields, idempotencyKey })),
        change,
      });
      await refresh(orgId);
      return out;
    },
    invalid: ({ edit }) => entryProblems(edit).length > 0,
  });
  // By the draft's id, not its key: a save still waiting when its dialog closed never sends the next one's.
  const saveSoon = autosave(realClock, AUTOSAVE_MS, async (id) => {
    if (get().schedule.entries[DIALOG]?.id === id) await entries.save(DIALOG);
  });

  const takeovers = createVersionedDrafts<TakeoverDraft>({
    ...common,
    state: { read: () => get().schedule.takeovers, write: (change) => patch((s) => ({ ...s, takeovers: change(s.takeovers) })) },
    async save({ draft: { orgId, edit: d }, put }) {
      const fields = { playlistId: d.playlistId, ...aim(d), endsAt: new Date(d.until).toISOString() };
      const out = await put(fields, { create: (f, idempotencyKey) => madeOf(callTool('start_takeover', { ...f, idempotencyKey })), change });
      await refresh(orgId);
      return out;
    },
  });

  /** Saves the dialog's entry in `orgId`: its id once saved, else null (refused, or the dialog is another org's). The dialog closes once saved, unless another has opened. */
  async function saveDialogEntry(orgId: string): Promise<string | null> {
    const d = get().schedule.entries[DIALOG];
    if (d?.orgId !== orgId) return null;
    saveSoon.cancel(d.id);
    // This draft's outcome, though its dialog may have been closed, or opened on another, meanwhile.
    const saved = await entries.save(DIALOG);
    if (saved?.state.kind !== 'saved' || saved.record === null) return null;
    if (get().schedule.entries[DIALOG]?.id === saved.id) entries.drop(DIALOG);
    return saved.record;
  }

  /**
   * A dialog's Reload after a conflict: reads the Schedule afresh, closes the dialog, and answers with its record as it
   * is now, `kind` telling an entry from a takeover. A read that fails keeps the dialog as it was; a record gone from the
   * Schedule closes it. Either is said with `words`. Undefined then, or when the dialog moved on meanwhile.
   */
  async function reread<T extends ScheduleEntryView>(
    orgId: string,
    dialog: 'entries' | 'takeovers',
    kind: (e: ScheduleEntryView) => e is T,
    words: { unread: string; gone: string },
  ): Promise<T | undefined> {
    const draft = get().schedule[dialog][DIALOG];
    let list: ScheduleEntryView[];
    try {
      // `query`, not `invalidateQueries`, which keeps a failed read to itself.
      list = (await queryClient.query({ ...scheduleQuery(orgId), staleTime: 0 })).entries;
    } catch {
      toast.error('Not reloaded', { description: words.unread });
      return undefined;
    }
    // The dialog moved on while the Schedule was read: closed, or opened on another.
    if (get().schedule[dialog][DIALOG]?.id !== draft?.id) return undefined;
    close();
    const now = list.find((e) => e.id === draft?.record);
    if (now && kind(now)) return now;
    toast.error('Not reloaded', { description: words.gone });
    return undefined;
  }

  /** Opens one dialog: the other's draft goes. */
  const close = () => {
    entries.drop(DIALOG);
    takeovers.drop(DIALOG);
  };

  return {
    schedule: { entries: {}, takeovers: {}, weekScreenId: null, newEntry: null, reloadedTakeover: null },

    openNewEntry(orgId, preset = {}) {
      close();
      entries.open(DIALOG, {
        orgId,
        record: null,
        version: null,
        edit: {
          playlistId: '',
          target: 'org',
          groupId: '',
          screenId: '',
          priority: 0,
          days: EVERY_DAY,
          from: '',
          to: '',
          startDate: '',
          endDate: '',
          ...preset,
        },
      });
      const id = get().schedule.entries[DIALOG]?.id ?? null;
      patch((s) => ({ ...s, newEntry: id }));
    },

    openEditEntry(orgId, e) {
      close();
      entries.open(DIALOG, {
        orgId,
        record: e.id,
        version: e.version,
        edit: {
          playlistId: e.playlistId,
          target: e.target,
          groupId: e.groupId ?? '',
          screenId: e.screenId ?? '',
          priority: e.priority,
          days: e.days ?? EVERY_DAY,
          from: e.from ?? '',
          to: e.to ?? '',
          startDate: e.startDate ?? '',
          endDate: e.endDate ?? '',
        },
      });
    },

    editEntry(change) {
      entries.update(DIALOG, (d) => ({ ...d, ...change }));
      const d = get().schedule.entries[DIALOG];
      // A stale entry's edit is kept and never sent (#669): no save waits for it.
      if (d && sendable(d.state)) saveSoon(d.id);
    },

    async saveEntry(orgId) {
      const d = get().schedule.entries[DIALOG];
      if (d?.orgId !== orgId) return;
      saveSoon.cancel(d.id);
      await entries.save(DIALOG);
    },

    async closeEntry(orgId) {
      const d = get().schedule.entries[DIALOG];
      if (d?.orgId !== orgId || closeLoses(d)) return;
      saveSoon.cancel(d.id);
      // Opened and not changed: there is nothing to send, and a save asked for would send it all the same. A new entry the
      // page opened filled in (Schedule on screens…) is the exception: only its save makes it.
      const untouched = d.state.kind === 'opened' && (d.record !== null || entryProblems(d.edit).length > 0);
      const saved = untouched ? d : await entries.save(DIALOG);
      const now = get().schedule.entries[DIALOG];
      // Closed or opened on another meanwhile; or typed into while it saved, or refused: it stays, saying so.
      if (now?.id !== d.id || (now.state.kind !== 'opened' && now.state.kind !== 'saved')) return;
      entries.drop(DIALOG);
      if (saved?.state.kind === 'saved')
        toast.success(get().schedule.newEntry === d.id ? 'Scheduled, as a draft' : 'Saved, as a draft', { description: 'Publish to send it to screens.' });
    },

    async saveAndPublishEntry(orgId) {
      // Read before the save, which drops the dialog's draft. On every screen at all hours, the publish makes the default itself.
      const draft = get().schedule.entries[DIALOG];
      if (draft?.orgId !== orgId) return;
      const d = draft.edit;
      const withDefault = { choice: everywhereAlways(d) ? undefined : d.firstDefault, publishDefault: d.publishDefault === true };
      // Asked about sample text before the entry is saved (#360), in its playlist and any default it would publish: Edit first leaves no draft.
      const acks = await get().checkSampleText(orgId, { playlistId: d.playlistId, alone: true, withDefault, refused: 'Not saved' });
      if (!acks) return;
      const record = await saveDialogEntry(orgId);
      if (record) await get().publishEntry(orgId, record, withDefault, acks);
    },

    async reloadEntry(orgId) {
      const now = await reread(orgId, 'entries', (e): e is ScheduleEntryView => !e.endsAt && !e.deleted, {
        unread: 'Could not read the Schedule. Your change is kept here: reload again to see the entry as it is now.',
        gone: 'The entry was removed from the Schedule, so there is nothing to change.',
      });
      if (now) get().openEditEntry(orgId, now);
    },

    async removeEntry(orgId, e) {
      try {
        await callTool('delete', { type: 'schedule_entry', id: e.id });
        await refresh(orgId);
        toast.success('Removed', { description: e.published ? 'Screens keep it until you publish.' : 'It was never published.' });
      } catch (err) {
        toast.error('Not removed', { description: toolMessage(err) });
      }
    },

    openTakeover(orgId, preset = {}) {
      close();
      takeovers.open(DIALOG, {
        orgId,
        record: null,
        version: null,
        edit: { playlistId: '', target: 'org', groupId: '', screenId: '', until: localMinute(Date.now() + 3_600_000), ...preset },
      });
    },

    editTakeover: (change) => takeovers.update(DIALOG, (d) => ({ ...d, ...change })),

    async reloadTakeover(orgId) {
      const now = await reread(orgId, 'takeovers', (e): e is ScheduleEntryView & { endsAt: string } => !!e.endsAt, {
        unread: 'Could not read the Schedule. The takeover is on it, not published: reload again to start it.',
        gone: 'The takeover is no longer on the Schedule: it was ended or deleted.',
      });
      if (!now) return;
      takeovers.open(DIALOG, {
        orgId,
        record: now.id,
        version: now.version,
        edit: {
          playlistId: now.playlistId,
          target: now.target,
          groupId: now.groupId ?? '',
          screenId: now.screenId ?? '',
          until: localMinute(Date.parse(now.endsAt)),
        },
      });
      const id = get().schedule.takeovers[DIALOG]?.id ?? null;
      patch((s) => ({ ...s, reloadedTakeover: id }));
    },

    async startTakeover(orgId) {
      const draft = get().schedule.takeovers[DIALOG];
      if (draft?.orgId !== orgId) return;
      // A takeover never makes the default itself: the person's choice does, when there is none (#243).
      const withDefault = { choice: draft.edit.firstDefault, publishDefault: draft.edit.publishDefault === true };
      // Asked about sample text before anything is saved (#360), in its playlist and any default it
      // would publish, in one question: Edit first leaves no takeover behind.
      const acks = await get().checkSampleText(orgId, { playlistId: draft.edit.playlistId, alone: false, withDefault, refused: 'Not started' });
      if (!acks) return;
      // This takeover's outcome: one started is published, though its dialog was closed meanwhile.
      const made = await takeovers.save(DIALOG);
      if (made?.state.kind !== 'saved' || made.record === null) return;
      if (get().schedule.takeovers[DIALOG]?.id === made.id) takeovers.drop(DIALOG);
      await get().publishSchedule(orgId, [made.record], withDefault, acks);
    },

    closeScheduleDialog: close,

    chooseWeekScreen: (screenId) => patch((s) => ({ ...s, weekScreenId: screenId })),
  };
};
