/**
 * The model of `drafts-publish.oracle.ts`: an org's drafts as the publish reads them, and the drafts
 * each way of publishing pins. Written from the `PublishingSlice` comments in
 * `src/state/publishing.ts`, M3-19, #181, #361 and the owner's decision of 2026-12-03 on the Schedule
 * page's Publish with nothing to publish, and imports nothing from the CMS. Each pin set is stated
 * as a set comprehension over the drafts, the way the comments state it. The sample-text question
 * (#360, #850) is stated from apps/cms/README.md (src/state/publishing.ts's line) and
 * docs/template-spec.md, Toggles.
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
/**
 * The one template the spots are made from, as `list_templates` gives it: a headline, a QR code's label and the
 * boolean `showQr` that switches the label off (docs/template-spec.md, Toggles: `showQr` switches `qrUrl` and
 * `qrLabel`), on by default.
 */
export const TEMPLATE_VERSION = 'tv_1';
export const SAMPLE_LABELS = { headline: 'Headline', qrLabel: 'QR code label' } as const;
export type SampleField = keyof typeof SAMPLE_LABELS;
/** The fields `showQr` switches off. */
const SWITCHED_BY_QR: readonly SampleField[] = ['qrLabel'];

/** A spot's sample text as the publish reads it (#360), and how the toggle that may switch a field off stands (#850). */
export interface Sample {
  /** The fields still holding the template's sample text (`sampleFields.texts`); none is `sampleFields: null`. */
  fields: SampleField[];
  /**
   * The spot's `showQr`: set on or off, left to the template's default (on), or set off but bound to a source, which
   * never counts as off since the next snapshot may turn it on (`switchedOff`, #252).
   */
  toggle: 'on' | 'off' | 'default' | 'bound';
  /** Whether its template version is one the templates list (`read`); one that is not names no toggle and no labels. */
  template: 'read' | 'gone';
}
interface SpotRow extends Row {
  sample: Sample;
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
  spots: SpotRow[];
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
  const pins = pinsOf(h);
  return pins && [...new Set(pins.map(pinKey))].sort();
}

/** The drafts the publish pins, each as often as the way of publishing names it, or null when it sends no publish. */
function pinsOf(h: History): Pin[] | null {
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
  return pins;
}

/** One spot the sample-text question asks about, as `allowSample` acknowledges it: the spot at the version read, and its fields. */
export interface SampleAck {
  spotId: string;
  version: number;
  fields: string[];
}
/** What a publish asks about sample text before it sends anything, and what Publish anyway then acknowledges. */
export interface SampleQuestion {
  /** Each question's sentences, one per spot (`sampleWords`), sorted: no order between spots is decided. */
  asked: string[][];
  /** The `publish` call's `allowSample`, sorted by spot; none when nothing was asked. */
  allowSample: SampleAck[] | null;
}

const and = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

/**
 * The sample-text question of the Schedule page's Publish, an entry's and the agent's drafts together, each of which
 * asks before it sends anything (apps/cms/README.md, src/state/publishing.ts: asked before a default is set or an
 * entry saved; the agent's drawer publishes all its drafts in one publish after one question, #360). It asks once
 * about the spots it pins that it would promote (their drafts changed) and that still show sample text: each field
 * still marked, but one its toggle switched off, which reaches no screen (#850, docs/template-spec.md, Toggles). It
 * names each field by its template's label, a field whose template cannot be read as it is (`ask`). Publish anyway
 * (the history's only answer) sends the publish acknowledging exactly those spots at those versions and fields
 * (`allowSample`, README). Undefined for the sidebar's Publish and a playlist editor's, which do not ask first: what
 * they ask comes from the server's refusal, which the fake never gives.
 */
export function expectedSample(h: History): SampleQuestion | undefined {
  const { publish, org } = h;
  if (publish.kind === 'all' || publish.kind === 'playlist') return undefined;
  const pinned = new Set((pinsOf(h) ?? []).filter((p) => p.kind === 'spot').map((p) => p.id));
  const shown = (s: SpotRow) => s.sample.fields.filter((f) => !(s.sample.template === 'read' && s.sample.toggle === 'off' && SWITCHED_BY_QR.includes(f)));
  const marked = org.spots.filter((s) => pinned.has(s.id) && s.draftChanged && shown(s).length > 0);
  if (!marked.length) return { asked: [], allowSample: null };
  const sentence = (s: SpotRow) => {
    const labels = shown(s).map((f) => (s.sample.template === 'read' ? SAMPLE_LABELS[f] : f));
    return `In ${s.id}, ${and(labels)} still ${labels.length === 1 ? 'has' : 'have'} sample text.`;
  };
  return {
    asked: [marked.map(sentence).sort()],
    allowSample: marked.map((s) => ({ spotId: s.id, version: s.version, fields: shown(s) })).sort((a, b) => a.spotId.localeCompare(b.spotId)),
  };
}
