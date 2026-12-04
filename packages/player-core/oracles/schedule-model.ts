/**
 * The schedule rule as `ScheduleEntry` and docs/architecture.md (Schedule rules, Player > Clock) state it,
 * written from those documents and not from `src/`. The oracles compare the player's answer with
 * this one. It reads only the instant it is given: no clock and no randomness.
 *
 * Local time is computed for fixed-offset zones only, from the table below, so the model needs no
 * time-zone database: a daylight-saving zone is outside what the oracles generate (#808).
 */
import type { ScheduleEntry, ScreenManifest } from '@signforge/contract';

/** Minutes east of UTC. `Etc/GMT-3` is three hours ahead of UTC: the sign in IANA's `Etc` names is reversed. */
export const ZONE_OFFSET_MINUTES: Readonly<Record<string, number>> = { UTC: 0, 'Etc/GMT-3': 180, 'Etc/GMT+5': -300 };

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const DAY_MINUTES = 1440;

/** A local calendar day: its date and its weekday (0 = Sunday). */
interface LocalDay {
  date: string;
  weekday: number;
}

interface LocalTime extends LocalDay {
  /** Whole minutes since local midnight. */
  minute: number;
}

const hhmm = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3, 5));

export function localTime(instant: number, timezone: string): LocalTime {
  const offset = ZONE_OFFSET_MINUTES[timezone];
  if (offset === undefined) throw new Error(`the model has no offset for ${timezone}`);
  const shifted = instant + offset * MINUTE_MS;
  const midnight = Math.floor(shifted / DAY_MS) * DAY_MS;
  const day = new Date(midnight);
  return { date: day.toISOString().slice(0, 10), weekday: day.getUTCDay(), minute: Math.floor((shifted - midnight) / MINUTE_MS) };
}

function dayBefore(day: LocalDay): LocalDay {
  const previous = new Date(Date.parse(`${day.date}T00:00:00Z`) - DAY_MS);
  return { date: previous.toISOString().slice(0, 10), weekday: previous.getUTCDay() };
}

/**
 * The local day whose window `t` is in, or undefined outside the window. `from` is inclusive and
 * `to` exclusive; a missing `from` is 00:00 and a missing `to` 24:00. A window with both whose `to`
 * is at or before its `from` runs past midnight, 24 hours when they are equal, and its morning part
 * belongs to the day it opened on.
 */
function windowDay(e: ScheduleEntry, t: LocalTime): LocalDay | undefined {
  const from = e.from === undefined ? 0 : hhmm(e.from);
  const to = e.to === undefined ? DAY_MINUTES : hhmm(e.to);
  if (e.from === undefined || e.to === undefined || to > from) return from <= t.minute && t.minute < to ? t : undefined;
  if (t.minute >= from) return t;
  if (t.minute < to) return dayBefore(t);
  return undefined;
}

/** The local part of the rule: the window, then the dates and days of the day it opened on. */
export function appliesLocally(e: ScheduleEntry, t: LocalTime): boolean {
  const day = windowDay(e, t);
  if (!day) return false;
  if (e.startDate !== undefined && day.date < e.startDate) return false;
  if (e.endDate !== undefined && day.date > e.endDate) return false;
  return e.days === undefined || e.days.includes(day.weekday);
}

/** How far the screen trusts its clock, as `Clock.trust()` reports it. */
export type Trust = { kind: 'trusted' } | { kind: 'untrusted'; notBefore: number };

/** Whether a playlist plays nothing but base `alert` templates: at least one item, and every item's spot is one. */
function alertsOnly(manifest: ScreenManifest, playlistId: string): boolean {
  const items = manifest.playlists[playlistId]?.items ?? [];
  if (items.length === 0) return false;
  for (const item of items) {
    const spot = manifest.spots[item.spot];
    if (spot?.kind !== 'template' || !/^base\/alert@/.test(spot.template)) return false;
  }
  return true;
}

/**
 * Whether an entry applies. Without bounds: its local part. On a trusted clock, its local part and
 * its bounds, `startsAt` inclusive and `endsAt` exclusive. On an untrusted one, a bounded entry
 * applies only when it is a takeover (it has `endsAt`) of alerts alone and `notBefore` is at or after
 * its start and before its end, its local part unread: the local time is unknown.
 */
function applies(manifest: ScreenManifest, e: ScheduleEntry, now: number, trust: Trust): boolean {
  const local = () => appliesLocally(e, localTime(now, manifest.screen.timezone));
  const start = e.startsAt === undefined ? undefined : Date.parse(e.startsAt);
  const end = e.endsAt === undefined ? undefined : Date.parse(e.endsAt);
  if (start === undefined && end === undefined) return local();
  if (trust.kind === 'untrusted')
    return end !== undefined && alertsOnly(manifest, e.playlist) && (start ?? -Infinity) <= trust.notBefore && trust.notBefore < end;
  return (start === undefined || start <= now) && (end === undefined || now < end) && local();
}

const LEVEL = { org: 0, group: 1, screen: 2 } as const;

/** The ranking of an entry that applies: compared left to right, higher wins. */
const rank = (e: ScheduleEntry, position: number) => [
  e.priority,
  LEVEL[e.target],
  e.startsAt === undefined ? Number.NEGATIVE_INFINITY : Date.parse(e.startsAt),
  position,
];

function outranks(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** The entries that apply at `now`, each with its place in the schedule. */
export function applying(manifest: ScreenManifest, now: number, trust: Trust): { entry: ScheduleEntry; position: number }[] {
  return manifest.schedule
    .map((entry, position) => ({ entry, position }))
    .filter(({ entry }) => manifest.playlists[entry.playlist] !== undefined && applies(manifest, entry, now, trust));
}

/** The entry that plays: the highest ranked of those that apply, or undefined for the default playlist. */
function winner(manifest: ScreenManifest, now: number, trust: Trust): ScheduleEntry | undefined {
  let best: { entry: ScheduleEntry; key: number[] } | undefined;
  for (const { entry, position } of applying(manifest, now, trust)) {
    const key = rank(entry, position);
    if (!best || outranks(key, best.key)) best = { entry, key };
  }
  return best?.entry;
}

/** What the screen plays at `now`, and the takeover it names. */
export function expectedPlaying(manifest: ScreenManifest, now: number, trust: Trust): { playlist: string; takeover: string | undefined } {
  const e = winner(manifest, now, trust);
  return { playlist: e?.playlist ?? manifest.defaultPlaylist, takeover: e?.endsAt === undefined ? undefined : e.id };
}
