/**
 * Player logic with no browser dependency: which playlist is live, what plays next,
 * and which files a manifest still needs. Checking a manifest is the contract's job. The browser shell supplies time, storage and frames.
 */
import {
  boundValue,
  isBaseTemplateKey,
  brandFiles,
  SNAPSHOT_STALE_MS,
  requiredFiles,
  type DataSnapshot,
  type DisplayHours,
  type Playlist,
  type ScheduleEntry,
  type ScreenManifest,
  type Spot,
  type TargetLevel,
} from '@signforge/contract';
import type { ClockTrust } from './clock';

/**
 * Validation lives in the contract, which the server imports too. Re-exported here while callers
 * move to `@signforge/contract`; new code imports from there.
 */
export { displayHoursProblems, requiredFiles, safeUrl, validateManifest, validTimezone } from '@signforge/contract';

// ------------------------------------------------------------------ schedule

export interface LocalTime {
  /** `YYYY-MM-DD` */
  date: string;
  /** 0 = Sunday */
  day: number;
  /** Minutes since local midnight. */
  minutes: number;
}

const DAY_INDEX: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/**
 * One formatter per time zone, kept: building one costs about 2 ms on the Pi and reading it a few hundredths, and the
 * CMS's week view reads hundreds of instants a render.
 */
const formats = new Map<string, Intl.DateTimeFormat>();

/** The wall clock in an IANA time zone, read at any instant. */
function clockIn(timezone: string): (ms: number) => LocalTime {
  let format = formats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    formats.set(timezone, format);
  }
  return (ms) => {
    const parts = format.formatToParts(ms);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
    return {
      date: `${get('year')}-${get('month')}-${get('day')}`,
      day: DAY_INDEX[get('weekday')] ?? 0,
      minutes: Number(get('hour')) * 60 + Number(get('minute')),
    };
  };
}

/** The wall-clock time in a given IANA time zone. */
export const localTime = (now: Date, timezone: string): LocalTime => clockIn(timezone)(now.getTime());

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** The calendar date before a `YYYY-MM-DD` date. */
const previousDate = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/** A local time written as if it were UTC, in milliseconds. */
const wallMs = (t: LocalTime) => Date.parse(`${t.date}T00:00:00Z`) + t.minutes * 60_000;

/** Minutes the clock is ahead of UTC at `ms`, as milliseconds. */
const offsetAt = (read: (ms: number) => LocalTime, ms: number) => wallMs(read(ms)) - Math.floor(ms / 60_000) * 60_000;

/**
 * The longest a clock goes back in one change: Antarctica/Casey's three hours, the most the tz database holds from
 * 2000 to 2040. A repeated stretch lasts that long at most.
 */
const LONGEST_SETBACK_MS = 3 * 3_600_000;

/**
 * The last instant a whole number of minutes before `ms` that the clock read on its offset before a change, given a
 * change in the `LONGEST_SETBACK_MS` before `ms`.
 */
function beforeChange(read: (ms: number) => LocalTime, ms: number): number {
  const after = offsetAt(read, ms);
  let before = LONGEST_SETBACK_MS / 60_000;
  let since = 0;
  while (before - since > 1) {
    const mid = Math.floor((before + since) / 2);
    if (offsetAt(read, ms - mid * 60_000) === after) since = mid;
    else before = mid;
  }
  return ms - before * 60_000;
}

/**
 * The local time a schedule reads at `now`: the wall clock, except through the time a clock change repeats, where it
 * holds the last minute before the clock went back until the clock passes it again. So a window is one span per date
 * (`ScheduleEntry`'s `from`, #808): it starts at the first reading of `from` or later and ends at the first of `to`.
 */
export function scheduleTime(now: Date, timezone: string): LocalTime {
  const read = clockIn(timezone);
  const ms = now.getTime();
  const t = read(ms);
  const offset = wallMs(t) - Math.floor(ms / 60_000) * 60_000;
  const setback = offsetAt(read, ms - LONGEST_SETBACK_MS) - offset;
  // A reading the clock repeats was first read one setback earlier, on the offset before the change.
  if (offsetAt(read, ms - setback) === offset) return t;
  return read(beforeChange(read, ms));
}

export function entryApplies(e: ScheduleEntry, t: LocalTime): boolean {
  const from = e.from ? toMinutes(e.from) : 0;
  const to = e.to ? toMinutes(e.to) : 24 * 60;
  const crossesMidnight = to <= from && !!e.to && !!e.from;
  const inWindow = crossesMidnight ? t.minutes >= from || t.minutes < to : t.minutes >= from && t.minutes < to;
  if (!inWindow) return false;
  // After midnight, an overnight window still belongs to the day and date it started on.
  const tail = crossesMidnight && t.minutes < to;
  const date = tail ? previousDate(t.date) : t.date;
  if (e.startDate && date < e.startDate) return false;
  if (e.endDate && date > e.endDate) return false;
  if (e.days && !e.days.includes(tail ? (t.day + 6) % 7 : t.day)) return false;
  return true;
}

const inWindow = (w: { from: string; to: string }, minutes: number) => {
  const from = toMinutes(w.from),
    to = toMinutes(w.to);
  return to <= from ? minutes >= from || minutes < to : minutes >= from && minutes < to;
};

/**
 * Whether the display should be on at `now`. A dated exception replaces the weekly hours for that whole date,
 * including the tail of an overnight window from the day before. Its windows are spans as a schedule's are
 * (`scheduleTime`, #808).
 */
export function displayOn(hours: DisplayHours | undefined, timezone: string, now: Date): boolean {
  if (!hours) return true;
  const t = scheduleTime(now, timezone);
  const exception = hours.exceptions?.find((e) => e.date === t.date);
  if (exception) return exception.on.some((w) => toMinutes(w.to) > toMinutes(w.from) && inWindow(w, t.minutes));
  return hours.weekly.some((w) => {
    if (!entryApplies({ id: '', playlist: '', priority: 0, target: 'screen', ...w }, t)) return false;
    // The after-midnight tail of an overnight window belongs to the previous date, so an
    // exception on that date replaces it too.
    const tail = toMinutes(w.to) <= toMinutes(w.from) && t.minutes < toMinutes(w.to);
    return !(tail && hours.exceptions?.some((e) => e.date === previousDate(t.date)));
  });
}

/**
 * The first instant the clock in `timezone` reads `minutes` into `date` or later: its first reading where a change
 * repeats it, and the jump where a change skips it. A window's edge falls there (`scheduleTime`).
 */
function firstReading(date: string, minutes: number, timezone: string): number {
  const read = clockIn(timezone);
  const wall = Date.parse(`${date}T00:00:00Z`) + minutes * 60_000;
  // The offsets a day either side: the clock reads `wall` at `wall` less one of them, if at all.
  const offsets = [offsetAt(read, wall - 86_400_000), offsetAt(read, wall + 86_400_000)];
  const readings = offsets.map((o) => wall - o).filter((t) => offsetAt(read, t) === wall - t);
  // Neither: a jump skips `wall`, and the clock first reads past it at the jump, before the later candidate.
  return readings.length ? Math.min(...readings) : beforeChange(read, wall - Math.min(...offsets)) + 60_000;
}

/** How far ahead `nextDisplayChange` looks: past a week, so a weekly window is always found. */
const DISPLAY_LOOKAHEAD_DAYS = 9;

/**
 * When the display next turns on or off by its hours, after `now`: the CMS's "wakes 07:00", and
 * the end of a display override. Undefined for a screen without hours, or one whose hours do not
 * change in the next nine days. Changes happen only at a window's edge or at local midnight (an
 * exception's day), so only those instants are checked.
 */
export function nextDisplayChange(hours: DisplayHours | undefined, timezone: string, now: Date): Date | undefined {
  if (!hours) return undefined;
  const edges = new Set<number>([0]);
  for (const w of [...hours.weekly, ...(hours.exceptions ?? []).flatMap((e) => e.on)]) {
    edges.add(toMinutes(w.from) % 1440);
    edges.add(toMinutes(w.to) % 1440);
  }
  const today = localTime(now, timezone).date;
  const start = Date.parse(`${today}T00:00:00Z`);
  const candidates: number[] = [];
  for (let d = -1; d <= DISPLAY_LOOKAHEAD_DAYS; d++) {
    const date = new Date(start + d * 86_400_000).toISOString().slice(0, 10);
    for (const m of edges) candidates.push(firstReading(date, m, timezone));
  }
  const on = displayOn(hours, timezone, now);
  const after = [...new Set(candidates)].filter((t) => t > now.getTime()).sort((a, b) => a - b);
  const found = after.find((t) => displayOn(hours, timezone, new Date(t)) !== on);
  return found === undefined ? undefined : new Date(found);
}

const LEVEL: Record<TargetLevel, number> = { org: 0, group: 1, screen: 2 };

/** A base template's `alert` spot. An org's own template of that name is not one. */
const isAlert = (s: Spot | undefined) =>
  s?.kind === 'template' && isBaseTemplateKey(s.template) && s.template.slice(s.template.indexOf('/') + 1).startsWith('alert@');

/**
 * Whether an entry applies at `now`: its local window, days and dates in `t`, and its absolute bounds. On a clock the
 * screen does not trust, an entry with either bound never applies, better a takeover missed than one that never ends,
 * except a takeover whose playlist plays only alerts (owner, #200): an alert that is live is not held back. It applies
 * while `notBefore`, the earliest the real time can be, says it has surely started and not yet surely ended, whatever
 * its local window says, since the local time is unknown (owner, 2026-12-03). An alert published to start at once was
 * started before the sync that brought it, so it plays; one scheduled for later waits until it has surely started.
 */
function applies(view: ScheduleView, e: ScheduleEntry, now: Date, t: LocalTime, trust: ClockTrust): boolean {
  if (e.startsAt === undefined && e.endsAt === undefined) return entryApplies(e, t);
  if (trust.clockTrusted === false) {
    const alert = view.alertsOnly(e.playlist);
    const started = e.startsAt === undefined || Date.parse(e.startsAt) <= trust.notBefore;
    return alert && started && e.endsAt !== undefined && trust.notBefore < Date.parse(e.endsAt);
  }
  const ms = now.getTime();
  const within = !(e.startsAt !== undefined && ms < Date.parse(e.startsAt)) && !(e.endsAt !== undefined && ms >= Date.parse(e.endsAt));
  return within && entryApplies(e, t);
}

/** An entry's `startsAt` for the tie-break: one without counts as earliest. */
const startOf = (e: ScheduleEntry) => (e.startsAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(e.startsAt));

/**
 * The entry that plays at `now` (`ScheduleEntry`'s rule): highest priority, then the more specific
 * target, then the later `startsAt`, then the later in `schedule` (the order entries were added), so of two
 * takeovers the newest wins. Undefined: the default playlist.
 */
function winningEntry(view: ScheduleView, now: Date, trust: ClockTrust): ScheduleEntry | undefined {
  const t = scheduleTime(now, view.timezone);
  let best: { e: ScheduleEntry; at: number } | undefined;
  for (const e of view.schedule) {
    if (!view.has(e.playlist) || !applies(view, e, now, t, trust)) continue;
    const at = startOf(e);
    // At least as good: an entry later in the list wins a full tie.
    if (
      !best ||
      e.priority > best.e.priority ||
      (e.priority === best.e.priority && (LEVEL[e.target] > LEVEL[best.e.target] || (LEVEL[e.target] === LEVEL[best.e.target] && at >= best.at)))
    )
      best = { e, at };
  }
  return best?.e;
}

/**
 * What the screen's rule reads of its schedule (#330): a manifest's (`scheduleOf`), or a schedule the CMS's week view
 * reads as drafted, which has no manifest.
 */
export interface ScheduleView {
  timezone: string;
  schedule: readonly ScheduleEntry[];
  defaultPlaylist: string;
  /** Whether the screen has the playlist: an entry naming one it lacks never wins. */
  has: (playlistId: string) => boolean;
  /** Whether the playlist plays only alerts: a takeover of alerts alone plays on a clock the screen does not trust. */
  alertsOnly: (playlistId: string) => boolean;
}

/** A manifest's schedule, as the screen's rule reads it. */
export const scheduleOf = (manifest: ScreenManifest): ScheduleView => ({
  timezone: manifest.screen.timezone,
  schedule: manifest.schedule,
  defaultPlaylist: manifest.defaultPlaylist,
  has: (id) => !!manifest.playlists[id],
  alertsOnly: (id) => {
    const items = manifest.playlists[id]?.items ?? [];
    return items.length > 0 && items.every((i) => isAlert(manifest.spots[i.spot]));
  },
});

/**
 * What plays at `now`: the winning entry's playlist, else the default; the winning entry (`entry`, absent when the
 * default plays), and the takeover, when the winner has an `endsAt`. Highest priority wins; on a tie the more specific
 * target, then the later `startsAt`, then the later in the schedule.
 */
export function playing(view: ScheduleView, now: Date, trust: ClockTrust = {}): { playlist: string; entry?: string; takeover?: string } {
  const e = winningEntry(view, now, trust);
  if (!e) return { playlist: view.defaultPlaylist };
  return { playlist: e.playlist, entry: e.id, ...(e.endsAt !== undefined ? { takeover: e.id } : {}) };
}

/** Highest priority wins; on a tie the more specific target wins; otherwise the default playlist. */
export function resolvePlaylist(manifest: ScreenManifest, now: Date, trust: ClockTrust = {}): Playlist {
  const id = playing(scheduleOf(manifest), now, trust).playlist;
  const playlist = manifest.playlists[id];
  if (!playlist) throw new Error(`manifest ${manifest.id} has no playlist "${id}"`);
  return playlist;
}

/**
 * The takeover playing at `now` (the winning entry, when it has an `endsAt`), or undefined. When it
 * changes, the player ends the spot on screen at once instead of at its end (M3-19).
 */
export function activeTakeover(manifest: ScreenManifest, now: Date, trust: ClockTrust = {}): string | undefined {
  return playing(scheduleOf(manifest), now, trust).takeover;
}

/** The next instant after `now` at which a takeover starts or ends: when the player checks `activeTakeover` again, offline too. */
export function nextTakeoverEdge(manifest: ScreenManifest, now: Date): Date | undefined {
  const edges = manifest.schedule
    .filter((e) => e.endsAt !== undefined)
    .flatMap((e) => [e.startsAt, e.endsAt].flatMap((at) => (at === undefined ? [] : [Date.parse(at)])))
    .filter((ms) => ms > now.getTime());
  return edges.length ? new Date(Math.min(...edges)) : undefined;
}

// ----------------------------------------------------------------- sequencer

export interface Step {
  playlist: Playlist;
  spot: Spot;
  /** Position of the spot in the playlist. */
  index: number;
}

/** Where a playlist is: the item that last played there, and whether `again` asked for it once more. */
interface Place {
  spot: string;
  index: number;
  again: boolean;
}

/**
 * Walks the live playlist one spot at a time (docs/architecture.md, Player > Sequencer). The schedule is re-evaluated
 * on every step, so a daypart change or a new manifest takes effect at the next spot boundary. Each playlist keeps its
 * place by spot, so a new manifest, or the playlist coming back, continues after the spot that last played there.
 */
export class Sequencer {
  private readonly places = new Map<string, Place>();
  /** The playlist of the last step, which `again` repeats. */
  private lastPlaylist?: string;

  constructor(private manifest: ScreenManifest) {}

  /** Swap in a new manifest. Each playlist's place carries over, found by its spot; a playlist the manifest lacks loses its place. */
  setManifest(manifest: ScreenManifest): void {
    this.manifest = manifest;
    // A screen stays up through years of publishes: places of playlists gone from the manifest would pile up.
    for (const id of this.places.keys()) if (!Object.hasOwn(manifest.playlists, id)) this.places.delete(id);
  }

  get manifestId(): string {
    return this.manifest.id;
  }

  /** The next spot at `now`. On a clock the screen does not trust, bounded entries are skipped but for an alert (`resolvePlaylist`). */
  next(now: Date, trust: ClockTrust = {}): Step | undefined {
    const step = this.peek(now, trust);
    if (step) {
      this.places.set(step.playlist.id, { spot: step.playlist.items[step.index]!.spot, index: step.index, again: false });
      this.lastPlaylist = step.playlist.id;
    }
    return step;
  }

  /** Make the next step of the playlist that last played repeat its place, from the manifest then set. Before any step, nothing. */
  again(): void {
    const place = this.lastPlaylist === undefined ? undefined : this.places.get(this.lastPlaylist);
    if (place) place.again = true;
  }

  /** What `next` would return, without moving. Used to prepare the following spot early. */
  peek(now: Date, trust: ClockTrust = {}): Step | undefined {
    const playlist = resolvePlaylist(this.manifest, now, trust);
    const { items } = playlist;
    const place = this.places.get(playlist.id);
    let first = 0;
    if (place) {
      const at = items[place.index]?.spot === place.spot ? place.index : items.findIndex((i) => i.spot === place.spot);
      if (at >= 0) first = place.again ? at : at + 1;
    }
    for (let k = 0; k < items.length; k++) {
      const index = (first + k) % items.length;
      const spot = this.manifest.spots[items[index]!.spot];
      if (spot) return { playlist, spot, index };
    }
    return undefined;
  }
}

// ----------------------------------------------------------------- live data

/** A live value that was refused: the source it came from and what is wrong with it. */
export interface Rejected {
  source: string;
  problem: string;
}

/** The poller's longest wait between tries of a failing source. */
export const BACKOFF_MAX_MS = 6 * 3_600_000;

/** How long the poller waits before polling a source again after its `failures`th failure in a row. */
export const pollBackoffMs = (refreshS: number, failures: number) => Math.min(refreshS * 1000 * 2 ** failures, BACKOFF_MAX_MS);

/**
 * The `staleS` the server gives a snapshot of a source of `format` polled every `refreshS` seconds (#624), from the
 * source as it is when the snapshot is sent, so a new poll interval reaches screens with no publish. A calendar
 * (`ical`) outlives one failed poll and its retry (`pollBackoffMs`): the poll due `refreshS` after the last success
 * fails, the retry comes `2 * refreshS` later, and ten minutes cover a screen hearing of it (its sync, and the
 * poller's minute). That is 25 minutes at a calendar's default 5-minute poll, and at most a day. The ten minutes
 * assume the poller keeps up: it polls at most 6 sources a minute platform-wide (`POLLS_PER_RUN` in apps/api), so
 * more than 60 sources due in the same ten minutes delay some past it. Any other kind keeps the day: old weather,
 * news or a menu misleads no one into a booked room.
 */
export function sourceStaleS(format: string, refreshS: number): number | undefined {
  if (format !== 'ical') return undefined;
  return Math.min((refreshS * 1000 + pollBackoffMs(refreshS, 1)) / 1000 + 600, SNAPSHOT_STALE_MS / 1000);
}

/** A snapshot's `staleS` field from its source as it is now: none for a source that keeps the day. */
export function staleAge(source: { format: string; refreshS: number }): { staleS?: number } {
  const staleS = sourceStaleS(source.format, source.refreshS);
  return staleS === undefined ? {} : { staleS };
}

/**
 * Whether a snapshot is stale at `now` (#624): not confirmed (`checkedAt`) within its `staleS`, or a day
 * (`SNAPSHOT_STALE_MS`) without one, or with no `checkedAt` the screen can read. On a clock the screen does not trust
 * (`Clock.trusted`: its corrected time is before the player's build or its last sync, such as a reboot that lost the
 * time) the age cannot be told, so a snapshot
 * with a shorter `staleS` than a day is stale, and any other is judged by the day as before: a menu keeps playing
 * offline. A stale snapshot plays the spot's fallback, which the template is told of (`InitPayload.fallback`).
 */
export function isStale(snapshot: Pick<DataSnapshot, 'checkedAt' | 'staleS'>, now: number, clockTrusted: boolean): boolean {
  const at = Date.parse(snapshot.checkedAt);
  if (!Number.isFinite(at)) return true;
  const staleMs = snapshot.staleS === undefined ? SNAPSHOT_STALE_MS : snapshot.staleS * 1000;
  if (!clockTrusted && staleMs < SNAPSHOT_STALE_MS) return true;
  return now - at > staleMs;
}

/**
 * The data a template spot plays with at `now`: its static values, with each bound field replaced
 * by the latest snapshot value when that value fits the field (the contract's `boundValue`; a
 * table's rows mapped onto a list field, numbers written in `locale`). A missing source, or a
 * stale snapshot (`isStale`, on a clock the screen trusts or not), leaves the static fallback in place quietly; a value that is missing at its path or does not fit also leaves the
 * fallback, and is listed in `rejected` so a broken feed can be seen, as is a table row left out.
 * `fallback` names each bound field left on its static value, for `init` to tell the template (#225); a list that
 * kept some rows of a table is live.
 */
export function resolveSpotData(
  spot: Extract<Spot, { kind: 'template' }>,
  fields: unknown,
  snapshots: ReadonlyMap<string, DataSnapshot>,
  now: number,
  clockTrusted: boolean,
  locale: string,
): { data: Record<string, unknown>; rejected: Rejected[]; fallback: string[] } {
  const data = { ...spot.data };
  const rejected: Rejected[] = [];
  const fallback: string[] = [];
  for (const [field, b] of Object.entries(spot.bindings ?? {})) {
    const snapshot = snapshots.get(b.source);
    if (!snapshot || isStale(snapshot, now, clockTrusted)) {
      fallback.push(field);
      continue;
    }
    const { value, problems } = boundValue(fields, field, b, snapshot.data, locale);
    rejected.push(...problems.map((problem) => ({ source: b.source, problem })));
    if (value !== undefined) data[field] = value;
    else fallback.push(field);
  }
  return { data, rejected, fallback };
}

// --------------------------------------------------------------------- files

/**
 * The files one spot needs to play: a template spot its bundle and assets with their samples, and
 * from frame protocol 2 the brand kit's fonts and logo, which it reads as it prepares; an image or
 * video its file.
 */
export function spotFiles(spot: Spot, manifest: ScreenManifest): Set<string> {
  const out = new Set<string>();
  if (spot.kind === 'template') {
    const t = manifest.templates[spot.template];
    if (t) out.add(t.html);
    for (const a of Object.values(spot.assets)) {
      out.add(a);
      const sample = manifest.files[a]?.sample;
      if (sample) out.add(sample);
    }
    if (manifest.brand && (t?.manifest.protocol ?? 1) >= 2) brandFiles(manifest.brand).forEach((f) => out.add(f));
  } else if (spot.kind === 'image' || spot.kind === 'video') out.add(spot.file);
  return out;
}

/** Files to download before a manifest can go live, and files no longer needed once it has. */
export function planSync(next: ScreenManifest, have: Iterable<string>): { missing: string[]; stale: string[] } {
  const need = requiredFiles(next);
  const held = new Set(have);
  return {
    missing: [...need].filter((h) => !held.has(h)),
    stale: [...held].filter((h) => !need.has(h)),
  };
}

export { Clock, CLOCK_JUMP_MS, type ClockOptions, type ClockTrust, type PersistedClock } from './clock';
export { PlayLedger, hourOf, type PlayBatch } from './plays';
export { alive, containedFrames, READY_TIMEOUT_MS, TEMPLATE_SANDBOX } from './frame';
export {
  boundFields,
  boundImageHashes,
  hasBoundListImage,
  manifestBoundFields,
  manifestPhotoSources,
  manifestSnapshotFiles,
  PLAYER_LOCALE,
  screenLocale,
  snapshotFit,
  spotSnapshotFiles,
  type BindingSpot,
  type BoundField,
} from './bound';
