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
 * version as `ifVersion` (the one the last autosave left) and offers Reload on a conflict, and a create (a new entry, a takeover)
 * keeps one idempotency key until it is answered, so a retry after a lost answer makes no second; an entry's retry with
 * changed fields learns the entry the lost one made and changes it (`create`).
 */
import { scheduleEntryProblems } from '@signforge/contract';
import { toast } from 'sonner';
import { orgOnScreen } from '~/lib/live';
import type { ScheduleEntryView } from '~/lib/schedule';
import { callTool, isConflict, isStale, Refusal, toolMessage } from '~/lib/tools';
import { overviewKey } from '~/lib/overview';
import { scheduleKey, scheduleQuery } from '~/queries/schedule';
import type { SliceCreator } from './store';
import { autosave, AUTOSAVE_MS, createVersionedDrafts, draftError, realClock, sendable, type Draft, type Drafts } from './versioned-draft';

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
   * the dialog. Unset follows the entry's playlist; '' is none.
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
  /** As an entry's: the default to make first when there is none (#243). Unset follows its playlist; '' is none. */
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
}

/** The key of the one dialog's draft. */
export const DIALOG = 'dialog';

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
  /** After a conflict: reads the schedule again and opens the entry as it is now, to make the change again. */
  reloadEntry: (orgId: string) => Promise<void>;
  /** Removes an entry: at once if it was never published, else at the next publish. */
  removeEntry: (orgId: string, entry: ScheduleEntryView) => Promise<void>;
  openTakeover: (orgId: string, preset?: Partial<TakeoverDraft>) => void;
  editTakeover: (patch: Partial<TakeoverDraft>) => void;
  /** Starts the takeover and publishes it, so screens cut in at once. */
  startTakeover: (orgId: string) => Promise<void>;
  /** Closes either dialog, dropping an edit not saved: Cancel, Discard changes. */
  closeScheduleDialog: () => void;
  chooseWeekScreen: (screenId: string) => void;
}

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 0];

/** An hour from now, to the minute, as a `datetime-local` value in the browser's time zone. */
function inAnHour(): string {
  const d = new Date(Date.now() + 3_600_000);
  d.setSeconds(0, 0);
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

/** The default the dialog's person chose to make first, when it asks (#243): its own choice, else the playlist it plays. */
export const firstDefaultOf = (d: { playlistId: string; firstDefault?: string }) => d.firstDefault ?? d.playlistId;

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
type EntryFields = ReturnType<typeof entryFields>;

/** Whether a create was refused because its idempotency key was used for another call: a conflict with no version. */
const isKeyReused = (err: unknown) => isConflict(err) && !isStale(err);

export const createScheduleSlice: SliceCreator<ScheduleSlice> = (set, get, { router, queryClient }) => {
  const patch = (fn: (s: ScheduleState) => ScheduleState) => set((s) => ({ schedule: fn(s.schedule) }));
  const refresh = (orgId: string) =>
    Promise.all([queryClient.invalidateQueries({ queryKey: scheduleKey(orgId) }), queryClient.invalidateQueries({ queryKey: overviewKey(orgId) })]);
  const common = { makeId: () => crypto.randomUUID(), currentOrg: () => orgOnScreen(router), clock: realClock };

  /**
   * The fields of each create sent under a key that got no answer. One of them may have made the entry, and then the
   * server refuses other fields under that key as a different call; sent again, those fields get the entry it made.
   */
  const unanswered = new Map<string, EntryFields[]>();
  const update = (id: string, version: number, fields: EntryFields) => callTool('save_schedule_entry', { scheduleEntryId: id, ...fields, ifVersion: version });
  /**
   * Creates the entry under `key`, never twice: when an earlier create under it, with other fields, was made though its
   * answer was lost (the server refuses these fields as a different call), the edit goes to the entry that one made.
   */
  async function create(fields: EntryFields, key: string) {
    try {
      const out = await callTool('save_schedule_entry', { ...fields, idempotencyKey: key });
      unanswered.delete(key);
      return out;
    } catch (err) {
      if (err instanceof Refusal && (err.code === 'network' || err.code === 'error')) unanswered.set(key, [...(unanswered.get(key) ?? []), fields]);
      if (!isKeyReused(err)) throw err;
      for (const sent of unanswered.get(key) ?? []) {
        let made: { id: string; version: number };
        try {
          made = (await callTool('save_schedule_entry', { ...sent, idempotencyKey: key })).entry;
        } catch (again) {
          if (isKeyReused(again)) continue;
          throw again;
        }
        // Kept until this is answered: lost too, the next try learns the entry the same way.
        const out = await update(made.id, made.version, fields);
        unanswered.delete(key);
        return out;
      }
      throw err;
    }
  }

  const entries = createVersionedDrafts<EntryDraft>({
    ...common,
    state: { read: () => get().schedule.entries, write: (change) => patch((s) => ({ ...s, entries: change(s.entries) })) },
    async save({ draft: { orgId, record, version, edit, idempotencyKey } }) {
      const fields = entryFields(edit);
      // A held entry: its version is known.
      const out = record === null ? await create(fields, idempotencyKey) : await update(record, version!, fields);
      await refresh(orgId);
      return { record: out.entry.id, version: out.entry.version };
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
    async save({ draft: { orgId, edit: d, idempotencyKey } }) {
      const made = await callTool('start_takeover', { playlistId: d.playlistId, ...aim(d), endsAt: new Date(d.until).toISOString(), idempotencyKey });
      await refresh(orgId);
      return { record: made.entry.id };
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

  /** Opens one dialog: the other's draft goes. */
  const close = () => {
    entries.drop(DIALOG);
    takeovers.drop(DIALOG);
  };

  return {
    schedule: { entries: {}, takeovers: {}, weekScreenId: null, newEntry: null },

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
      const withDefault = { choice: everywhereAlways(d) ? undefined : firstDefaultOf(d), publishDefault: d.publishDefault === true };
      // Asked about sample text before the entry is saved (#360), in its playlist and any default it would publish: Edit first leaves no draft.
      const acks = await get().checkSampleText(orgId, { playlistId: d.playlistId, alone: true, withDefault, refused: 'Not saved' });
      if (!acks) return;
      const record = await saveDialogEntry(orgId);
      if (record) await get().publishEntry(orgId, record, withDefault, acks);
    },

    async reloadEntry(orgId) {
      const id = get().schedule.entries[DIALOG]?.record;
      entries.drop(DIALOG);
      await refresh(orgId);
      const now = queryClient.getQueryData(scheduleQuery(orgId).queryKey)?.entries.find((e) => e.id === id);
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
        edit: { playlistId: '', target: 'org', groupId: '', screenId: '', until: inAnHour(), ...preset },
      });
    },

    editTakeover: (change) => takeovers.update(DIALOG, (d) => ({ ...d, ...change })),

    async startTakeover(orgId) {
      const draft = get().schedule.takeovers[DIALOG];
      if (draft?.orgId !== orgId) return;
      // A takeover never makes the default itself: the person's choice does, when there is none (#243).
      const withDefault = { choice: firstDefaultOf(draft.edit), publishDefault: draft.edit.publishDefault === true };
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
