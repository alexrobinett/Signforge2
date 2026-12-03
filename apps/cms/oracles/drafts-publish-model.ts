/**
 * The model of `drafts-publish.oracle.ts`: an org's drafts as the publish reads them, and the drafts
 * each way of publishing pins. Written from the `PublishingSlice` comments in
 * `src/state/publishing.ts`, M3-19, #181, #361 and the owner's decision of 2026-12-03 on the Schedule
 * page's Publish with nothing to publish, and imports nothing from the CMS. Each pin set is stated
 * as a set comprehension over the drafts, the way the comments state it.
 */

export type Kind = 'spot' | 'playlist' | 'schedule_entry';

interface Row {
  id: string;
  version: number;
  /** Reached screens at least once. */
  published: boolean;
  /** Its draft differs from what is published. */
  draftChanged: boolean;
}
interface PlaylistRow extends Row {
  spotIds: string[];
}
interface EntryRow extends Row {
  playlistId: string;
  /** A removal: the entry is deleted in its draft. */
  deleted: boolean;
}

export interface Org {
  spots: Row[];
  playlists: PlaylistRow[];
  entries: EntryRow[];
}

export type Publish =
  /** The Schedule page's Publish: the entries named, or with none named every entry with a changed draft; none to pin, no publish (owner, 2026-12-03). */
  | { kind: 'schedule'; entryIds: string[] | null }
  /** One entry's dialog publishing it alone (#181). */
  | { kind: 'entry'; entryId: string }
  /** The sidebar's Publish: asked, then confirmed (#361). */
  | { kind: 'all' }
  /** The agent's drafts published together. */
  | { kind: 'together'; items: { kind: Kind; id: string }[] }
  /** A playlist editor's Publish. */
  | { kind: 'playlist'; playlistId: string };

export interface History {
  org: Org;
  publish: Publish;
}

interface Pin {
  kind: Kind;
  id: string;
  version: number;
}

/** A pin's place in a sorted list: the contract leaves the order of `drafts` free, so sets are compared sorted. */
const pinKey = (p: Pin) => `${p.kind}:${p.id}@${p.version}`;

/** The drafts the publish pins, sorted, or null when it sends no publish. */
export function expectedPins(h: History): string[] | null {
  const { org, publish } = h;
  const pin =
    (kind: Kind) =>
    (r: Row): Pin => ({ kind, id: r.id, version: r.version });
  const playlist = (id: string) => org.playlists.filter((p) => p.id === id);
  const spotsOf = (p: PlaylistRow, keep: (s: Row) => boolean) => org.spots.filter((s) => p.spotIds.includes(s.id) && keep(s));
  const changed = (r: Row) => r.draftChanged;
  const never = (r: Row) => !r.published;
  /** What an entry cannot play without, when published alone: its playlist and that playlist's spots, while it was never published. */
  const needs = (e: EntryRow) =>
    playlist(e.playlistId)
      .filter(never)
      .flatMap((p) => [pin('playlist')(p), ...spotsOf(p, never).map(pin('spot'))]);
  let pins: Pin[];
  switch (publish.kind) {
    case 'schedule': {
      const chosen = org.entries.filter((e) => (publish.entryIds ? publish.entryIds.includes(e.id) : e.draftChanged));
      pins = [
        ...chosen.map(pin('schedule_entry')),
        // A removal needs nothing; an entry needs its playlist's changes and its spots' changes.
        ...chosen
          .filter((e) => !e.deleted)
          .flatMap((e) => playlist(e.playlistId))
          .flatMap((p) => [...(p.draftChanged ? [pin('playlist')(p)] : []), ...spotsOf(p, changed).map(pin('spot'))]),
      ];
      // Nothing to publish (another tab published it first): no publish, which would compile every screen unseen.
      if (!chosen.length) return null;
      break;
    }
    case 'entry':
      pins = org.entries.filter((e) => e.id === publish.entryId).flatMap((e) => [pin('schedule_entry')(e), ...needs(e)]);
      break;
    case 'all':
      pins = [
        ...org.spots.filter(changed).map(pin('spot')),
        ...org.playlists.filter(changed).map(pin('playlist')),
        ...org.entries.filter(changed).map(pin('schedule_entry')),
      ];
      // Nothing changed, and the preview shows no screen to change: nothing is offered.
      if (!pins.length) return null;
      break;
    case 'together':
      pins = publish.items.flatMap(({ kind, id }) => {
        if (kind === 'spot') return org.spots.filter((s) => s.id === id).map(pin('spot'));
        if (kind === 'playlist') return playlist(id).flatMap((p) => [pin('playlist')(p), ...spotsOf(p, changed).map(pin('spot'))]);
        return org.entries.filter((e) => e.id === id).flatMap((e) => [pin('schedule_entry')(e), ...needs(e)]);
      });
      break;
    case 'playlist':
      pins = playlist(publish.playlistId).flatMap((p) => [pin('playlist')(p), ...spotsOf(p, changed).map(pin('spot'))]);
      break;
  }
  return [...new Set(pins.map(pinKey))].sort();
}
