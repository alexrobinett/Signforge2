/**
 * What the Screens page and Overview say about screens, as #253, #334, #357, #397, docs/research/cms-ux.md and the CMS
 * README's Decided rules state it, written from them and not from `src/`. Local times come from the schedule model's zone
 * table. No clock, no randomness, no `Intl`.
 */
import { nameOrder } from './schedule-targets-model';
import { localTime } from './schedule-week-model';

type Kind = 'online' | 'updating' | 'asleep' | 'unreachable' | 'needs_you';
type Reason = 'behind' | 'revoked' | 'nothing_published' | 'fallback' | null;

export interface Screen {
  kind: Kind;
  reason: Reason;
  /**
   * What it reports showing: a spot (id and name), the playlist its schedule plays it from, whether the display sleeps,
   * and whether no schedule entry plays now, so the default playlist does (`byDefault`, false while asleep).
   */
  showing: { spot: { id: string; name: string } | null; playlist: { id: string; name: string }; asleep: boolean; byDefault: boolean } | null;
  desiredManifestId: string | null;
  reportedManifestId: string | null;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The line under the Screens heading: how many screens; how many play now (online, updating, unreachable, which still
 * plays from its cache, and behind, which plays an older version; not one gone back to its fallback: README, Playing
 * now); then, only when there are some, how many sleep on purpose, are unreachable, and need someone.
 */
export function summary(screens: readonly Pick<Screen, 'kind' | 'reason'>[]): string {
  const n = (...kinds: Kind[]) => screens.filter((s) => kinds.includes(s.kind)).length;
  const behind = screens.filter((s) => s.kind === 'needs_you' && s.reason === 'behind').length;
  const parts = [count(screens.length, 'screen'), `${n('online', 'updating', 'unreachable') + behind} playing now`];
  if (n('asleep')) parts.push(`${n('asleep')} asleep on purpose`);
  if (n('unreachable')) parts.push(`${n('unreachable')} unreachable, still playing`);
  if (n('needs_you')) parts.push(`${n('needs_you')} ${n('needs_you') === 1 ? 'needs' : 'need'} you`);
  return parts.join(' · ');
}

/** Retired: its credential was revoked, so it plays nothing until paired again. */
export const retired = (s: Pick<Screen, 'kind' | 'reason'>) => s.kind === 'needs_you' && s.reason === 'revoked';

/** In touch, so a restart reaches it (#253): not unreachable, and not unreachable and behind. */
export const inTouch = (s: Pick<Screen, 'kind' | 'reason'>) => s.kind !== 'unreachable' && !(s.kind === 'needs_you' && s.reason === 'behind');

/** How many screens need someone, retired ones left out. */
export const needing = (screens: readonly Pick<Screen, 'kind' | 'reason'>[]) => screens.filter((s) => s.kind === 'needs_you' && !retired(s)).length;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = (n: number) => String(n).padStart(2, '0');

/** An instant in the screen's zone: "07:00" when it is today there, "Thu 07:00" on another day. */
export function clockThere(at: number, timezone: string, now: number): string {
  const t = localTime(at, timezone);
  const time = `${pad(Math.floor(t.minute / 60))}:${pad(t.minute % 60)}`;
  return t.date === localTime(now, timezone).date ? time : `${WEEKDAYS[t.weekday]} ${time}`;
}

/**
 * An online screen's pill and line (#848, #855): "Online", and why it plays what it plays. The default plays where no
 * entry does, and the line says so, not "as scheduled". `line` is the whole line when it shows a spot; with none it is
 * null, as only its reason is decided (`why`), and the law checks that the line ends with it and names no spot.
 */
export function onlineLine(s: Pick<Screen, 'showing'>) {
  const why = s.showing?.byDefault ? 'the default playlist: nothing is scheduled now' : 'as scheduled';
  const spot = s.showing?.spot?.name;
  return { tone: 'online', word: 'Online', line: spot ? `Playing ${spot} · ${why}` : null, why };
}

/** Whether a screen has taken the publish meant for it: it reports the manifest it should play. */
const took = (s: Screen) => s.desiredManifestId !== null && s.reportedManifestId === s.desiredManifestId;

/**
 * Overview's Playing now (#357, #397): one row per spot the counted screens show and playlist their schedule plays it
 * from (README, Playing now), with how many show it; most first, then by the spot's name, then the playlist's, in the
 * one name order (README, One name order). A screen
 * counts when it has taken its publish and shows a spot, and is not asleep (by its state or what it shows), retired, or
 * one that needs someone.
 */
export function playingRows(screens: readonly Screen[]) {
  const rows = new Map<string, { spot: string; playlist: string; screens: number }>();
  for (const s of screens) {
    const spot = s.showing?.spot;
    if (!spot || !s.showing || s.showing.asleep || s.kind === 'asleep' || s.kind === 'needs_you' || !took(s)) continue;
    const key = `${spot.id} ${s.showing.playlist.id}`;
    const row = rows.get(key) ?? { spot: spot.name, playlist: s.showing.playlist.name, screens: 0 };
    row.screens += 1;
    rows.set(key, row);
  }
  return [...rows.values()].toSorted((a, b) => b.screens - a.screens || nameOrder(a.spot, b.spot) || nameOrder(a.playlist, b.playlist));
}

/**
 * The setup checklist (#334), as screens see it: a spot from a template; a default playlist published with spots; with
 * that, a screen that is not retired and reports a manifest.
 */
export function checklist(d: { templateSpot: boolean; publishedSpotCount: number | null; screens: readonly Screen[] }) {
  const published = (d.publishedSpotCount ?? 0) > 0;
  return { spot: d.templateSpot, default: published, screen: published && d.screens.some((s) => !retired(s) && s.reportedManifestId !== null) };
}

export interface Draft {
  kind: 'spot' | 'playlist' | 'entry';
  id: string;
  name: string;
  published: boolean;
  deleted: boolean;
  takeover: boolean;
  updatedAt: number;
}

/**
 * Overview's unpublished drafts: the five newest edits of all three lists, newest first, each saying what screens have
 * of it: removed, not published; changes not published; or never published. An entry is named "Schedule: <playlist>"
 * or "Takeover: <playlist>", "a playlist" when the name is missing.
 */
export function newestDrafts(drafts: readonly Draft[]) {
  return drafts
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 5)
    .map((d) => ({
      kind: d.kind,
      id: d.id,
      name: d.kind === 'entry' ? `${d.takeover ? 'Takeover' : 'Schedule'}: ${d.name || 'a playlist'}` : d.name,
      word: d.deleted ? 'removed, not published' : d.published ? 'changes not published' : 'never published',
    }));
}
