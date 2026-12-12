/**
 * The publish model: from an org's rows to each screen's `CompileInput`, and drafts promoted to
 * published. See docs/backend-plan.md#publishing.
 *
 *   - `loadOrg(org)` reads everything a publish needs in a fixed number of queries.
 *   - `promoteDrafts(graph, opts)` checks each changed draft (spot, playlist, schedule entry) and
 *     stages publishing the ones that pass. One that fails keeps its published version, if any,
 *     and is reported; it never blocks the rest.
 *   - `compileInputFor(graph, screenId)` is a screen's published graph as `compileScreen` takes it.
 *   - `publishOrg(org, opts)` does all three and compiles every screen. It stages its writes and
 *     never commits; the caller (the publish tool, ./publish.ts) does, through the dispatcher, in one batch
 *     with the screens' desired-manifest switches, which the writes put in order.
 *
 * Brand: `screenInput` gives the compiler the kits this screen may get (its own, its groups',
 * the default) and its choices; the compiler picks one (`chooseBrandKit`) and freezes it into the
 * manifest. Kits have no drafts: a publish takes each kit as it is then.
 */
import type { SampleFields } from '@signforge/contract';
import { brandFont, compileScreen, targetIdOf, type CompileInput, type CompileOptions, type TargetedEntry } from '@signforge/compiler';
import { resolveGroups } from './memberships';
import { reaches } from '@signforge/compiler/schedule';
import {
  assetFile,
  bindingOf,
  compileProbe,
  sampleShown,
  spotFromDraft,
  type DraftBinding,
  type DraftReads,
  type Probe,
  type SpotDraft,
} from '@signforge/compiler/draft';
import {
  liveSources,
  templateKey,
  type Binding,
  type BrandKit,
  type DataSource,
  type Playlist,
  type Spot,
  type TemplateManifest,
  type Transition,
} from '@signforge/contract';
import {
  brandStateOf,
  draftChanged,
  published,
  type Asset,
  type DraftRow,
  type AssetRendition,
  type BrandAssignment,
  type BrandKitRow,
  type OrgScope,
  type PlaceSource,
  type PlaylistRow,
  type PublishedPlaylist,
  type ScheduleEntryRow,
  type Screen,
  type SpotRow,
  type TemplateVersion,
  type Write,
} from '@signforge/db';
import { renditionView } from './assets';
import { kitColors } from './brand';
import { ended } from './schedule';
import { z } from 'zod';
import { ToolError } from './tool';
import { placeOf } from './screens';
import { placeSource, type ScreenPlace } from '@signforge/compiler/weather';

type Orientation = Screen['orientation'];

export interface OrgGraph {
  screens: Screen[];
  /** Each screen's groups, list and smart, as read (`resolveGroups`, #186). */
  groupsOf: Map<string, string[]>;
  /** The org's smart groups' rules, and its screens' labels (none read without a rule), as read: what a smart group's takeover is held to. */
  rules: { id: string; selectorJson: string }[];
  labels: { screenId: string; key: string; value: string }[];
  /** Every group, by id with its name, as read: what a publish records each one reached (#187). */
  groups: { id: string; name: string }[];
  /** Template versions spots may play (approved or retired), and draft ones, by version id. */
  templateVersions: Map<string, { key: string; manifest: TemplateManifest; html: string; size: number; status: TemplateVersion['status'] }>;
  assets: Map<string, { asset: Asset; renditions: AssetRendition[] }>;
  dataSources: DataSource[];
  /** Draft rows. A row's published version is `published(row)`. */
  spots: SpotRow[];
  playlists: PlaylistRow[];
  /** Draft playlist items, by playlist id. */
  items: Map<string, string[]>;
  entries: ScheduleEntryRow[];
  defaultPlaylist: string | null;
  brandKits: Map<string, BrandKitRow>;
  brandAssignments: BrandAssignment[];
  /** The org's publish revision as read with the rest: a publish commits only if it is still this. */
  publishRevision: number;
  /** The settings' version as read: a default a publish sets commits only if no one set one since (#243). */
  settingsVersion: number;
  /** The org's time zone for new screens, if it has one: the probe screen's. */
  timezone: string | null;
}

export async function loadOrg(org: OrgScope): Promise<OrgGraph> {
  // The publish revision first, before any content: a publish that commits after this read moves
  // it on, so whatever it changed cannot be in what is read below without failing the guard.
  const settings = await org.settings.get();
  const [screens, { members, rules, labels, groups }, versions, assets, renditions, dataSources, spots, [playlists, items], entries] = await Promise.all([
    org.screens.list(),
    // A smart group's members are the screens its rule matches as labelled now (#186): the labels are read only when
    // the org has one, so an org without costs no query more.
    org.screenGroups.membership().then(async (m) => ({ ...m, labels: m.rules.length ? await org.screens.labels.list() : [] })),
    org.templates.versions.list(),
    org.assets.list(),
    org.assets.renditions.list(),
    org.dataSources.list(),
    org.spots.list(),
    // Versions before items: an items edit moves its playlist's version on, so items newer than
    // the version read fail that playlist's promotion guard instead of publishing unseen.
    org.playlists.list().then(async (p) => [p, await org.playlists.allItems()] as const),
    org.scheduleEntries.list(),
  ]);
  const [brandKits, brandAssignments] = await Promise.all([org.brandKits.list(), org.brandKits.assignments.list()]);
  const groupsOf = resolveGroups(screens, labels, rules, members);
  const templateVersions: OrgGraph['templateVersions'] = new Map();
  for (const v of versions) {
    const manifest = JSON.parse(v.manifestJson) as TemplateManifest;
    // Registering stores the check report, with the bundle's size, on every version.
    const size = v.checkReportJson ? Number((JSON.parse(v.checkReportJson) as { bundleBytes?: unknown }).bundleBytes) || 0 : 0;
    templateVersions.set(v.id, { key: templateKey(manifest, v.orgId ?? 'base'), manifest, html: v.bundleSha256, size, status: v.status });
  }
  const byAsset = Map.groupBy(renditions, (r) => r.assetId);
  return {
    screens,
    groupsOf,
    rules,
    labels,
    groups,
    templateVersions,
    assets: new Map(assets.map((a) => [a.id, { asset: a, renditions: byAsset.get(a.id) ?? [] }])),
    // The feed URL stays on the server; a screen learns the id and refresh rate.
    dataSources: dataSources.map((d) => ({ id: d.id, refreshS: d.refreshS })),
    spots,
    playlists,
    items,
    entries,
    defaultPlaylist: settings?.defaultPlaylistId ?? null,
    brandKits: new Map(brandKits.map((k) => [k.id, k])),
    brandAssignments,
    publishRevision: settings?.publishRevision ?? 0,
    // An org with no settings row is at version 1 (`settings.stage.set`).
    settingsVersion: settings?.rowVersion ?? 1,
    timezone: settings?.timezone ?? null,
  };
}

const json = <T>(text: string | null, fallback: T): T => (text == null ? fallback : (JSON.parse(text) as T));

/** The org's assets and template versions as the draft-to-spot module reads them (@signforge/compiler `DraftReads`). */
function graphReads(graph: OrgGraph): DraftReads {
  return {
    asset: (id) => {
      const a = graph.assets.get(id);
      return a && { ...a.asset, renditions: a.renditions.map(renditionView) };
    },
    templateVersion: (id) => graph.templateVersions.get(id),
  };
}

/** A binding as a spot row stores it (`bindings_json`): the contract's, and whether it shows each screen's place (#241). */
export type StoredBinding = Binding & Pick<DraftBinding, 'place'>;

/** A draft binding as the row stores it. */
export const storedBinding = (b: DraftBinding): StoredBinding => ({ ...bindingOf(b), ...(b.place ? { place: b.place } : {}) });

/** Bindings as tools take them, from the row's. */
function bindingsView(text: string | null): SpotDraft['bindings'] {
  const stored = json<Record<string, StoredBinding> | null>(text, null);
  return (
    stored &&
    Object.fromEntries(
      Object.entries(stored).map(([field, b]) => [
        field,
        { dataSourceId: b.source, path: b.path, ...(b.table ? { table: b.table } : {}), ...(b.place ? { place: b.place } : {}) },
      ]),
    )
  );
}

/** A spot row (draft or published version) as `get_spot` gives it: what the draft-to-spot module takes. */
export const spotDraft = (row: SpotRow): SpotDraft => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  durationMs: row.durationMs,
  templateVersionId: row.templateVersionId,
  data: json(row.dataJson, null),
  assets: json(row.assetMapJson, null),
  bindings: bindingsView(row.bindingsJson),
  assetId: row.assetId,
  fit: row.fit,
  url: row.url,
});

/**
 * A kit as the manifest carries it for one orientation, or why it cannot be. A logo is its
 * asset's rendition for the screen. A catalogue font whose files are not added yet is left out,
 * so templates draw with their own font until it is (compiler `FONTS`).
 */
function toBrandKit(graph: OrgGraph, row: BrandKitRow, orientation: Orientation, files: CompileInput['files']): { kit?: BrandKit; problems: string[] } {
  const problems: string[] = [];
  const logoFile = (assetId: string | null) => {
    if (!assetId) return undefined;
    const f = assetFile(graphReads(graph), assetId, orientation, files);
    if (f.problem) problems.push(`logo ${f.problem}`);
    return f.sha;
  };
  const onDark = logoFile(row.logoOnDarkAssetId);
  const onLight = logoFile(row.logoOnLightAssetId);
  const display = brandFont(row.displayFontId, files);
  const body = brandFont(row.bodyFontId, files);
  if (problems.length) return { problems };
  return {
    kit: {
      id: row.id,
      colors: kitColors(row).colors,
      shape: row.shape,
      fonts: { ...(display ? { display } : {}), ...(body ? { body } : {}) },
      ...(onDark ? { logo: { onDark, ...(onLight ? { onLight } : {}) } } : {}),
    },
    problems,
  };
}

/** The kits a screen may get and its choices, as `compileScreen` takes them; plus why a kit could not be built. */
function brandInput(
  graph: OrgGraph,
  screen: Screen,
  files: CompileInput['files'],
): { brand: NonNullable<CompileInput['brand']>; unavailable: Map<string, string[]> } {
  const groups = new Set(graph.groupsOf.get(screen.id) ?? []);
  const brand: NonNullable<CompileInput['brand']> = { kits: {}, groups: {} };
  for (const a of graph.brandAssignments) {
    if (a.target === 'org') brand.default = a.brandKitId;
    else if (a.target === 'screen' && a.screenId === screen.id) brand.screen = a.brandKitId;
    else if (a.target === 'group' && groups.has(a.groupId!)) brand.groups[a.groupId!] = a.brandKitId;
  }
  const unavailable = new Map<string, string[]>();
  const wanted = new Set([brand.screen, brand.default, ...Object.values(brand.groups)].filter((k) => k !== undefined));
  for (const id of wanted) {
    const row = graph.brandKits.get(id);
    if (!row) continue;
    // Built into a scratch file list: only the chosen kit's files belong in the manifest.
    const own: CompileInput['files'] = {};
    const { kit, problems } = toBrandKit(graph, row, screen.orientation, own);
    if (kit) {
      brand.kits[id] = kit;
      Object.assign(files, own);
    } else unavailable.set(id, problems);
  }
  return { brand, unavailable };
}

const toPlaylist = (p: PublishedPlaylist): Playlist => ({
  id: p.id,
  name: p.name,
  transition: JSON.parse(p.transitionJson) as Transition,
  items: p.items.map((spot) => ({ spot })),
});

/** A row as the Screen schedule takes it: sorted by when it was added, which an edit or a publish never moves (#811). */
function toEntry(e: ScheduleEntryRow): TargetedEntry {
  const days = json<number[] | null>(e.daysJson, null);
  const targetId = targetIdOf(e);
  return {
    id: e.id,
    order: e.createdAt,
    playlist: e.playlistId,
    priority: e.priority,
    target: e.target,
    ...(targetId === undefined ? {} : { targetId }),
    ...(e.startDate ? { startDate: e.startDate } : {}),
    ...(e.endDate ? { endDate: e.endDate } : {}),
    ...(days ? { days } : {}),
    ...(e.fromTime ? { from: e.fromTime } : {}),
    ...(e.toTime ? { to: e.toTime } : {}),
    ...(e.startsAt !== null ? { startsAt: new Date(e.startsAt).toISOString() } : {}),
    ...(e.endsAt !== null ? { endsAt: new Date(e.endsAt).toISOString() } : {}),
  };
}

/** The place sources a publish names (#241), by id, each with the sources it stands in for. */
export type PlaceSources = Map<string, PlaceSource>;

/**
 * A spot draft as it plays at `place` (#241): each weather field bound with place `screen` reads the place source for
 * that place instead of its own source, which screens without a place keep as the fallback, and its source's place
 * field shows the place's name. The place sources it names are added to `named`.
 */
async function atPlace(draft: SpotDraft, graph: OrgGraph, place: ScreenPlace, named: PlaceSources): Promise<SpotDraft> {
  const m = draft.templateVersionId ? graph.templateVersions.get(draft.templateVersionId)?.manifest : undefined;
  if (!m?.live || !draft.bindings) return draft;
  const bindings = { ...draft.bindings };
  const data = { ...draft.data };
  for (const live of Object.values(liveSources(m.live))) {
    if (live.source !== 'open-meteo') continue;
    let shown = false;
    for (const field of Object.keys(live.fields)) {
      const b = bindings[field];
      const base = b?.place === 'screen' ? graph.dataSources.find((d) => d.id === b.dataSourceId) : undefined;
      // A source deleted since is the compile's to report, under its own id.
      const made = b && base && (await placeSource(live, base, place));
      if (!made) continue;
      named.set(made.id, { ...made, for: [...new Set([...(named.get(made.id)?.for ?? []), base.id])] });
      bindings[field] = { ...b, dataSourceId: made.id };
      shown = true;
    }
    const def = live.place ? m.fields[live.place] : undefined;
    // A place's name is up to 100 characters; a template's place field may hold fewer.
    if (shown && live.place && def?.type === 'text') data[live.place] = place.name.slice(0, def.maxLength);
  }
  return { ...draft, bindings, data };
}

/**
 * A screen's published graph as `compileScreen` takes it, plus why any published spot could not be included, and the
 * place sources its spots read at the screen's place, whether or not its schedule reaches them.
 */
async function screenInput(
  graph: OrgGraph,
  screen: Screen,
): Promise<{ input: CompileInput; unavailable: Map<string, string[]>; unavailableKits: Map<string, string[]>; places: PlaceSources }> {
  const templates: CompileInput['templates'] = {};
  const files: CompileInput['files'] = {};
  const spots: Spot[] = [];
  const unavailable = new Map<string, string[]>();
  const reads = graphReads(graph);
  const place = placeOf(screen);
  const own: PlaceSources = new Map();
  for (const row of graph.spots) {
    const pub = published(row);
    if (!pub) continue;
    const draft = place ? await atPlace(spotDraft(pub), graph, place, own) : spotDraft(pub);
    const { spot, problems } = spotFromDraft(draft, screen.orientation, reads, { templates, files });
    if (spot) spots.push(spot);
    else unavailable.set(row.id, problems);
  }
  const playlists = graph.playlists.flatMap((row) => {
    const pub = published(row);
    return pub ? [toPlaylist(pub)] : [];
  });
  // Ordered, and kept to what reaches the screen, by the compiler's Screen schedule.
  const schedule = graph.entries.flatMap((row) => {
    const pub = published(row);
    return pub ? [toEntry(pub)] : [];
  });
  const displayHours = screen.displayHoursJson ? JSON.parse(screen.displayHoursJson) : undefined;
  const { brand, unavailable: unavailableKits } = brandInput(graph, screen, files);
  return {
    input: {
      screen: {
        id: screen.id,
        name: screen.name,
        timezone: screen.timezone,
        orientation: screen.orientation,
        ...(screen.locale ? { locale: screen.locale } : {}),
        ...(displayHours ? { displayHours } : {}),
      },
      groups: graph.groupsOf.get(screen.id) ?? [],
      templates,
      files,
      spots,
      playlists,
      schedule,
      dataSources: [...graph.dataSources, ...[...own.values()].map((p) => ({ id: p.id, refreshS: p.refreshS }))],
      defaultPlaylist: graph.defaultPlaylist ?? '',
      brand,
    },
    unavailable,
    unavailableKits,
    places: own,
  };
}

/** A screen's published graph as `compileScreen` takes it; undefined for a screen the org does not have. */
export async function compileInputFor(graph: OrgGraph, screenId: string): Promise<CompileInput | undefined> {
  const screen = graph.screens.find((s) => s.id === screenId);
  return screen && (await screenInput(graph, screen)).input;
}

/** The loader: an org's published graph, read through its scope, for one screen. */
export async function loadCompileInput(org: OrgScope, screenId: string): Promise<CompileInput | undefined> {
  return compileInputFor(await loadOrg(org), screenId);
}

// ------------------------------------------------------------------ preview

/** What the spot editor's stage compiles a draft against: everything of a `CompileInput` but the screen and the content. */
export type PreviewInput = Pick<CompileInput, 'templates' | 'files' | 'dataSources'> & { brand?: NonNullable<CompileInput['brand']> };

/**
 * A preview's template, brand kit and data sources for one orientation, built as a publish builds
 * them, so the stage draws what a screen would. The kit is `brandKitId`, else the org's default;
 * one that cannot be built (an unverified logo) is left out and its problems returned.
 */
export function previewInput(
  graph: OrgGraph,
  orientation: Orientation,
  opts: { templateVersionId?: string; brandKitId?: string },
): { input: PreviewInput; brandKitId: string | null; problems: string[] } {
  const input: PreviewInput = { templates: {}, files: {}, dataSources: graph.dataSources };
  const v = opts.templateVersionId ? graph.templateVersions.get(opts.templateVersionId) : undefined;
  if (v) {
    input.templates[v.key] = { manifest: v.manifest, html: v.html };
    input.files[v.html] = { size: v.size, type: 'text/html' };
  }
  const kitId = opts.brandKitId ?? graph.brandAssignments.find((a) => a.target === 'org')?.brandKitId;
  const row = kitId ? graph.brandKits.get(kitId) : undefined;
  if (!row) return { input, brandKitId: null, problems: [] };
  const own: CompileInput['files'] = {};
  const { kit, problems } = toBrandKit(graph, row, orientation, own);
  if (!kit) return { input, brandKitId: row.id, problems: problems.map((p) => `brand kit ${row.id}: ${p}`) };
  Object.assign(input.files, own);
  return { input: { ...input, brand: { kits: { [kit.id]: kit }, groups: {}, screen: kit.id } }, brandKitId: row.id, problems };
}

// ------------------------------------------------------------------ drafts

export type DraftKind = 'spot' | 'playlist' | 'schedule_entry';
export interface DraftReport {
  /** Drafts published by this publish. */
  promoted: { kind: DraftKind; id: string }[];
  /** Drafts that failed their checks: they keep their published version, if any. For the CMS to show. */
  held: { kind: DraftKind; id: string; problems: string[] }[];
  /** Schedule entries this publish deleted: deletions it applied, and takeovers over for good. */
  removed: { kind: 'schedule_entry'; id: string }[];
}

/**
 * Check drafts the way a screen would: the draft-to-spot module's probe screen, of one
 * orientation, in the org's time zone (UTC without one). Its problems are the ones a screen
 * reaching the drafts would get; the CMS's stage compiles the same probe.
 */
export const probeDrafts = (graph: OrgGraph, orientation: Orientation, opts: CompileOptions, content: Pick<Probe, 'spots' | 'playlist' | 'entry'>) =>
  compileProbe({ ...content, orientation, timezone: graph.timezone ?? 'UTC', dataSources: graph.dataSources }, graphReads(graph), opts);

/**
 * Promote every changed draft that passes its checks, in dependency order: spots, then playlists
 * (every item must be a published spot), then schedule entries (their playlist must be published).
 * Deleted schedule entries go too (`removals`), as their deletion's turn comes like an edit's, and
 * so do the ids in `end` whatever the pins, and with any publish a takeover over for good. Returns
 * the graph as it will be once the writes commit.
 */
export async function promoteDrafts(
  org: OrgScope,
  graph: OrgGraph,
  opts: CompileOptions,
  pins?: ReadonlyMap<string, number>,
  end: ReadonlySet<string> = new Set(),
  exact = false,
): Promise<{ graph: OrgGraph; writes: Write[]; removals: Write[]; drafts: DraftReport }> {
  const writes: Write[] = [];
  const removals: Write[] = [];
  // With pins, only the pinned drafts are candidates: every other draft stays as it is published.
  const chosen = (kind: DraftKind, row: DraftRow) => !pins || pins.has(pinKey(kind, row.id));
  const changed = (kind: DraftKind, row: DraftRow, items?: string[]) => chosen(kind, row) && draftChanged(row, items);
  const drafts: DraftReport = { promoted: [], held: [], removed: [] };
  // Every orientation a screen of this org has: a spot's files differ by orientation.
  const orientations = [...new Set<Orientation>(graph.screens.length ? graph.screens.map((s) => s.orientation) : ['landscape'])].sort();
  const check = async (content: { spots: SpotRow[]; playlist?: Playlist; entry?: TargetedEntry }) => {
    for (const o of orientations) {
      const { problems } = await probeDrafts(graph, o, opts, { ...content, spots: content.spots.map(spotDraft) });
      if (problems.length) return problems;
    }
    return [];
  };

  const spots: SpotRow[] = [];
  for (const row of graph.spots) {
    if (!changed('spot', row)) {
      spots.push(row);
      continue;
    }
    const problems: string[] = [];
    const v = row.kind === 'template' && row.templateVersionId ? graph.templateVersions.get(row.templateVersionId) : undefined;
    // A retired version stays playable for a spot already published with it, but nothing new may use it.
    if (v && v.status !== 'approved' && !(v.status === 'retired' && published(row)?.templateVersionId === row.templateVersionId)) {
      problems.push(`template ${v.key} is ${v.status}; only an approved version can be published`);
    } else {
      problems.push(...(await check({ spots: [row] })));
    }
    if (problems.length) {
      drafts.held.push({ kind: 'spot', id: row.id, problems });
      spots.push(row);
    } else {
      const s = org.spots.stage.publish(row);
      writes.push(...s.writes);
      spots.push(s.row);
      drafts.promoted.push({ kind: 'spot', id: row.id });
    }
  }
  const publishedSpots = new Map(
    spots.flatMap((r) => {
      const p = published(r);
      return p ? [[r.id, p] as const] : [];
    }),
  );

  const playlists: PlaylistRow[] = [];
  for (const row of graph.playlists) {
    const items = graph.items.get(row.id) ?? [];
    if (!changed('playlist', row, items)) {
      playlists.push(row);
      continue;
    }
    const missing = [...new Set(items.filter((id) => !publishedSpots.has(id)))];
    const draft = toPlaylist({ ...row, items });
    const problems = missing.length
      ? missing.map((id) => `spot ${id} is not published`)
      : await check({ spots: [...new Set(items)].map((id) => publishedSpots.get(id)!), playlist: draft });
    if (problems.length) {
      drafts.held.push({ kind: 'playlist', id: row.id, problems });
      playlists.push(row);
    } else {
      const s = org.playlists.stage.publish(row, items);
      writes.push(...s.writes);
      playlists.push(s.row);
      drafts.promoted.push({ kind: 'playlist', id: row.id });
    }
  }
  const publishedPlaylists = new Map(
    playlists.flatMap((r) => {
      const p = published(r);
      return p ? [[r.id, p] as const] : [];
    }),
  );

  const entries: ScheduleEntryRow[] = [];
  for (const row of graph.entries) {
    // An approved request takes away only what it pins (`exact`): an ended takeover it does not pin waits for another publish.
    if (ended(row, opts.now.getTime()) && (!exact || pins?.has(pinKey('schedule_entry', row.id)))) {
      removals.push(...org.scheduleEntries.stage.remove(row).writes);
      drafts.removed.push({ kind: 'schedule_entry', id: row.id });
      continue;
    }
    if (end.has(row.id) || (row.deletedAt !== null && chosen('schedule_entry', row))) {
      removals.push(...org.scheduleEntries.stage.remove(row).writes);
      drafts.removed.push({ kind: 'schedule_entry', id: row.id });
      continue;
    }
    // A deletion this publish does not apply: screens keep the published version.
    if (row.deletedAt !== null || !changed('schedule_entry', row)) {
      entries.push(row);
      continue;
    }
    const playlist = publishedPlaylists.get(row.playlistId);
    const problems = !playlist
      ? [`playlist ${row.playlistId} is not published`]
      : await check({ spots: [...new Set(playlist.items)].flatMap((id) => publishedSpots.get(id) ?? []), playlist: toPlaylist(playlist), entry: toEntry(row) });
    if (problems.length) {
      drafts.held.push({ kind: 'schedule_entry', id: row.id, problems });
      entries.push(row);
    } else {
      const s = org.scheduleEntries.stage.publish(row);
      writes.push(...s.writes);
      entries.push(s.row);
      drafts.promoted.push({ kind: 'schedule_entry', id: row.id });
    }
  }

  const order = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind.localeCompare(b.kind) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  drafts.promoted.sort(order);
  drafts.held.sort(order);
  drafts.removed.sort(order);
  return { graph: { ...graph, spots, playlists, entries }, writes, removals, drafts };
}

export interface ScreenPublish {
  screenId: string;
  /** The screen's desired manifest as read: one compiled to the same id changes nothing. */
  current: string | null;
  /** Absent when the screen cannot be published; it keeps the manifest it has. */
  manifest?: Awaited<ReturnType<typeof compileScreen>>['manifest'];
  problems: string[];
}

export type SwitchingScreen = ScreenPublish & { manifest: NonNullable<ScreenPublish['manifest']> };

/**
 * What a publish read and compiled: the screens it switches, by id, sorted; the default playlist as read, null for none
 * (still null when this publish makes the first one, #243); and the brand state.
 */
export interface PublishHolds {
  screens: string[];
  defaultPlaylist: string | null;
  brand: string;
}

/** A draft chosen for a publish, at the version it was chosen at. */
export interface DraftPin {
  kind: DraftKind;
  id: string;
  version: number;
}

const pinKey = (kind: DraftKind, id: string) => `${kind}:${id}`;

/**
 * A person's word that a spot may go live with sample text (#360): the spot, the version they were
 * shown, and the fields named to them. It covers that version and those fields only.
 */
export interface SampleAck {
  spotId: string;
  version: number;
  fields: string[];
}

/** What a publish is asked to do: every changed draft, without `pins`. */
export interface PublishAsk {
  /**
   * Only these drafts are promoted, and only at the version pinned: one that changed or was deleted since is refused
   * (`conflict`, details `{ id, version }`, the version now, 0 if gone).
   */
  pins?: readonly DraftPin[];
  /** Schedule entries this publish deletes, whatever the pins (`takeover`'s end). */
  end?: readonly string[];
  /** An approved request's: nothing removed that it does not pin, and its pins' guards go with its decision. */
  exact?: boolean;
  /** The sample text a person was shown and published anyway (#360). */
  allowSample?: readonly SampleAck[];
  /** Schedule entries the caller staged before these writes in its batch, read as if they were there (`takeover`'s publish). */
  added?: readonly ScheduleEntryRow[];
  /** The org as the caller read it (`loadOrg`), for a caller that needs it twice; else read here. */
  loaded?: OrgGraph;
}

/** What a publish refused for sample text names (#360): each spot, at its version, and its fields still holding the sample. */
const sampleRefusal = z.object({ spots: z.array(z.object({ id: z.string(), name: z.string(), version: z.number(), fields: z.array(z.string()) })) });

/**
 * A publish worked out as `publishOrg` works it out, writing nothing, for a person to see before they
 * press (the agent drawer's publish card, #351; the approvals queue, #115): the spots it would refuse
 * for their template's sample text are named, and it is worked out again acknowledging exactly those,
 * as the person's press does. Any other refusal is thrown.
 */
export async function dryPublish(org: OrgScope, opts: CompileOptions, ask: Pick<PublishAsk, 'pins' | 'exact' | 'loaded'> = {}) {
  // The org read once, for the first run and the one acknowledging sample text alike: nothing is written between them.
  const graph = ask.loaded ?? (await loadOrg(org));
  const run = (allowSample: SampleAck[]) => publishOrg(org, opts, { ...ask, allowSample, loaded: graph });
  try {
    return { result: await run([]), samples: [] };
  } catch (err) {
    if (!(err instanceof ToolError) || err.code !== 'sample_text') throw err;
    const { spots } = sampleRefusal.parse(err.details);
    return { result: await run(spots.map((x) => ({ spotId: x.id, version: x.version, fields: x.fields }))), samples: spots };
  }
}

/**
 * Promote drafts, then compile every screen from the published graph. A screen that cannot be
 * compiled is reported and the others still publish. Stages writes; the caller commits them with
 * its switch of each screen's desired manifest, in one batch. The writes put the publish in order
 * (`publishes.stage.advance`) and each promotion is guarded by its draft's version, so a batch
 * that lost to another publish or to an edit fails with `StaleVersionError` and writes nothing.
 *
 * A takeover that has ended is in no screen's manifest, and goes with the publish; with `exact` only if it is pinned.
 * `revision` is the org's publish revision as read; the publish moves it to the next. `read` is the org as read, and
 * `graph` as it will be once the writes commit, its drafts promoted. `removals` delete schedule entries: commit them
 * with the rest, and also when no draft was promoted and no screen changed, which makes no publish.
 */
export async function publishOrg(
  org: OrgScope,
  opts: CompileOptions,
  { pins, end = [], exact = false, allowSample = [], added = [], loaded }: PublishAsk = {},
): Promise<{
  writes: Write[];
  removals: Write[];
  /** A pin's guard that it is still the version pinned, for the ones not promoted: committed beside a write, never alone (`runPublish`). */
  pinGuards: Write[];
  /**
   * What is kept beside each spot and playlist this publish covers (#116), cleared: every one it pins, or
   * with no pins every one, changed or not, but those it held back. Commit them whatever else is, as `removals`.
   */
  keptCleared: Write[];
  drafts: DraftReport;
  screens: ScreenPublish[];
  switching: SwitchingScreen[];
  holds: PublishHolds;
  /** The place sources the manifests it compiled name (#241): what its batch makes if new. */
  places: PlaceSources;
  revision: number;
  read: OrgGraph;
  graph: OrgGraph;
  madeDefault: { id: string; name: string } | null;
}> {
  // Entries staged earlier in the same batch (`takeover`'s publish): read as if they were there, so the publish promotes them with the rest.
  const base = loaded ?? (await loadOrg(org));
  // Which drafts have one kept beside them (#116), read with the org and before anything is compiled: each one this publish
  // clears is guarded below at the version this read has, so a draft written after it (and its kept draft) is never cleared.
  const kept = await org.draftSnapshots.kept();
  const read = added.length ? { ...base, entries: [...base.entries, ...added] } : base;
  const pinned = pins && new Map(pins.map((p) => [pinKey(p.kind, p.id), p.version]));
  if (pins) {
    const rows: Record<DraftKind, DraftRow[]> = { spot: read.spots, playlist: read.playlists, schedule_entry: read.entries };
    for (const p of pins) {
      const now = rows[p.kind].find((r) => r.id === p.id)?.rowVersion ?? 0;
      if (now !== p.version) {
        throw new ToolError('conflict', `${p.kind.replace('_', ' ')} ${p.id} has changed since it was chosen for this publish; it is now version ${now}`, {
          id: p.id,
          version: now,
        });
      }
    }
  }
  const promoted = await promoteDrafts(org, read, opts, pinned, new Set(end), exact);
  const { writes: promotions, removals, drafts } = promoted;
  // A spot this would put live with its template's sample copy untouched (#360) refuses the publish,
  // before any screen is compiled, unless a person was shown that version and those fields.
  const sample = drafts.promoted.flatMap((p) => {
    const row = p.kind === 'spot' ? read.spots.find((r) => r.id === p.id) : undefined;
    const kept: SampleFields | null = row?.sampleFieldsJson ? JSON.parse(row.sampleFieldsJson) : null;
    if (!row || !kept) return [];
    // A field its toggle switched off reaches no screen (#850).
    const draft = spotDraft(row);
    const template = row.templateVersionId ? read.templateVersions.get(row.templateVersionId)?.manifest.fields : undefined;
    const fields = sampleShown(template ?? {}, kept, { data: draft.data ?? {}, bindings: draft.bindings ?? {} });
    if (!fields.length) return [];
    const acked = allowSample.some((a) => a.spotId === row.id && a.version === row.rowVersion && fields.every((f) => a.fields.includes(f)));
    return acked ? [] : [{ id: row.id, name: row.name, version: row.rowVersion, fields }];
  });
  if (sample.length)
    throw new ToolError(
      'sample_text',
      `still holding the template's sample text: ${sample.map((s) => `spot ${s.name} (${s.id}): ${s.fields.join(', ')}`).join('; ')}. Replace it, or have a person publish it anyway`,
      { spots: sample },
    );
  const writes = [...org.publishes.stage.advance(read.publishRevision).writes, ...promotions];
  // A pin that needs no promotion (live as it is) or is held is still pinned at its version: an edit
  // of it that lands before the batch fails it, as one of a promoted pin does, whenever the batch writes anything.
  const pinGuards: Write[] = [];
  if (pins) {
    const acted = new Set([...drafts.promoted, ...drafts.removed].map((d) => pinKey(d.kind, d.id)));
    for (const p of pins) {
      if (acted.has(pinKey(p.kind, p.id))) continue;
      if (p.kind === 'spot') pinGuards.push(...org.spots.stage.unchanged(read.spots.find((r) => r.id === p.id)!).writes);
      if (p.kind === 'playlist') pinGuards.push(...org.playlists.stage.unchanged(read.playlists.find((r) => r.id === p.id)!).writes);
      if (p.kind === 'schedule_entry') pinGuards.push(...org.scheduleEntries.stage.unchanged(read.entries.find((r) => r.id === p.id)!).writes);
    }
  }
  const brand = brandStateOf([...read.brandKits.values()], read.brandAssignments);
  // With no default playlist no screen can be compiled, and a new org's first schedule entry would
  // reach none (#243): one on every screen at all hours makes its playlist the default, in the same batch.
  // Guarded by the settings' version as read: a default set by hand since (set_default_playlist moves
  // no publish revision) fails the batch, and the publish runs again from a fresh read, which finds it.
  const madeDefault = read.defaultPlaylist ? null : firstDefault(promoted.graph, drafts);
  if (madeDefault) writes.push(...(await org.settings.stage.set({ defaultPlaylistId: madeDefault.id }, read.settingsVersion)).writes);
  const graph = madeDefault ? { ...promoted.graph, defaultPlaylist: madeDefault.id } : promoted.graph;
  // A takeover whose published version has ended plays nowhere again, though its draft may run on.
  const now = opts.now.getTime();
  const compiled = { ...graph, entries: graph.entries.filter((r) => (published(r)?.endsAt ?? Number.POSITIVE_INFINITY) > now) };
  const screens: ScreenPublish[] = [];
  const places: PlaceSources = new Map();
  for (const screen of [...graph.screens].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const current = screen.desiredManifestId;
    if (!graph.defaultPlaylist) {
      screens.push({ screenId: screen.id, current, problems: ['the organization has no default playlist'] });
      continue;
    }
    const { input, unavailable, unavailableKits, places: own } = await screenInput(compiled, screen);
    const result = await compileScreen(input, opts);
    for (const id of Object.keys(result.manifest?.dataSources ?? {})) {
      const p = own.get(id);
      if (p) places.set(id, { ...p, for: [...new Set([...(places.get(id)?.for ?? []), ...p.for])] });
    }
    // A published spot that could not be loaded shows up as unknown; say why.
    const reasons = [...unavailable]
      .filter(([id]) => result.problems.some((p) => p.includes(`spot "${id}"`)))
      .flatMap(([id, ps]) => ps.map((p) => `spot ${id}: ${p}`));
    // A chosen kit that could not be built shows up as not available; say why.
    const kitReasons = [...unavailableKits]
      .filter(([id]) => result.problems.includes(`brand: brand kit ${id} is not available`))
      .flatMap(([id, ps]) => ps.map((p) => `brand: brand kit ${id}: ${p}`));
    const problems = [...reasons, ...kitReasons, ...result.problems];
    screens.push(result.manifest ? { screenId: screen.id, current, manifest: result.manifest, problems } : { screenId: screen.id, current, problems });
  }
  // A draft it covers is no longer an agent's proposal, though it needed no promotion (published as it is, or put back as
  // published): every one it pins, or with no pins every one, but those it held back; only those in this publish's read with
  // one kept, so a publish that changes nothing still writes nothing. Each is held to the version read: by its promotion, by
  // its pin's guard, or else by a guard of its own here, so an edit landing before the batch (an agent's new proposal, or a
  // person's draft kept anew) fails it and the publish runs again from a fresh read (review of #410).
  const held = new Set(drafts.held.map((h) => pinKey(h.kind, h.id)));
  const guarded = new Set([...drafts.promoted.map((d) => pinKey(d.kind, d.id)), ...(pinned?.keys() ?? [])]);
  const keptCleared = kept.flatMap((k) => {
    const key = pinKey(k.kind, k.id);
    if ((pinned && !pinned.has(key)) || held.has(key)) return [];
    const spot = k.kind === 'spot' ? read.spots.find((r) => r.id === k.id) : undefined;
    const playlist = k.kind === 'playlist' ? read.playlists.find((r) => r.id === k.id) : undefined;
    if (!spot && !playlist) return [];
    const guard = guarded.has(key) ? [] : spot ? org.spots.stage.unchanged(spot).writes : playlist ? org.playlists.stage.unchanged(playlist).writes : [];
    return [...guard, ...org.draftSnapshots.stage.clear(k.kind, k.id).writes];
  });
  const switching = screens.flatMap((s) => (s.manifest && s.manifest.id !== s.current ? [{ ...s, manifest: s.manifest }] : []));
  const holds = { screens: switching.map((s) => s.screenId), defaultPlaylist: read.defaultPlaylist, brand };
  return { writes, removals, pinGuards, keptCleared, drafts, screens, switching, holds, places, revision: read.publishRevision, read, graph, madeDefault };
}

/**
 * The screens an entry aimed at `aim` reaches now, by id, sorted: a smart group's as its rule matches them.
 */
export function screensReached(read: Pick<OrgGraph, 'screens' | 'groupsOf'>, aim: Parameters<typeof targetIdOf>[0]): string[] {
  const at = { target: aim.target, targetId: targetIdOf(aim) };
  return read.screens
    .filter((s) => reaches(at, { id: s.id, groups: read.groupsOf.get(s.id) ?? [] }))
    .map((s) => s.id)
    .toSorted();
}

/** What a takeover of `playlist` plays, each at the version screens have of it (null: never published). */
export interface TakeoverPlays {
  playlist: number | null;
  /** Its published items' spots, or its draft's if it was never published. */
  spots: Record<string, number | null>;
}

export function playsOf(read: Pick<OrgGraph, 'spots' | 'items'>, playlist: PlaylistRow): TakeoverPlays {
  const items = published(playlist)?.items ?? read.items.get(playlist.id) ?? [];
  return {
    playlist: playlist.publishedVersion,
    spots: Object.fromEntries(read.spots.filter((s) => items.includes(s.id)).map((s) => [s.id, s.publishedVersion])),
  };
}

/** Whether an entry plays on every screen at all hours, always: what a default playlist does. */
function everywhereAlways(e: ScheduleEntryRow): boolean {
  const days: unknown = e.daysJson ? JSON.parse(e.daysJson) : null;
  const everyDay = days === null || (Array.isArray(days) && new Set(days).size === 7);
  return e.target === 'org' && everyDay && !e.fromTime && !e.toTime && !e.startDate && !e.endDate && e.startsAt === null && e.endsAt === null;
}

/**
 * The default an org with none gets from a publish: the playlist of the regular schedule entries it
 * made live that play on every screen at all hours, if they all play one, published. Owner decision
 * on #243: a takeover or a narrower entry never sets it (the CMS asks for one instead); nor do
 * several such playlists, which would be a guess.
 */
function firstDefault(graph: OrgGraph, drafts: DraftReport): { id: string; name: string } | null {
  const made = new Set(drafts.promoted.filter((d) => d.kind === 'schedule_entry').map((d) => d.id));
  const playlists = new Set(graph.entries.filter((e) => made.has(e.id) && everywhereAlways(e)).map((e) => e.playlistId));
  const [only] = playlists;
  if (playlists.size !== 1 || only === undefined) return null;
  const row = graph.playlists.find((p) => p.id === only);
  const live = row && published(row);
  return live ? { id: only, name: live.name } : null;
}

/** Whom one group reached at a publish (#187): its screens as resolved then, a smart group's by its rule. */
export interface GroupReach {
  groupId: string;
  name: string;
  rule: boolean;
  screenIds: string[];
}

/**
 * `publishes.targets_json` as stored: each screen id once, each group's members as indexes into them, and each screen's
 * place as compiled (`places`, #241, beside `screens`: the stored place or null; absent before #241, when none had one).
 */
interface TargetsRecord {
  screens: string[];
  groups: { id: string; name: string; rule: boolean; members: number[] }[];
  places?: (string | null)[];
}

/** Every group's members in `graph`, and each screen's place, as a publish records them (`publishes.targets_json`), by id. */
export function recordTargets(graph: Pick<OrgGraph, 'groups' | 'groupsOf' | 'rules' | 'screens'>): string {
  // Every screen, with groups or not: each has a place to record.
  const screens = [...new Set([...graph.groupsOf.keys(), ...graph.screens.map((s) => s.id)])].toSorted();
  const at = new Map(screens.map((id, i) => [id, i]));
  const ruled = new Set(graph.rules.map((r) => r.id));
  const placeJson = new Map(graph.screens.map((s) => [s.id, s.placeJson]));
  const record: TargetsRecord = {
    screens,
    places: screens.map((id) => placeJson.get(id) ?? null),
    groups: graph.groups
      .toSorted((a, b) => (a.id < b.id ? -1 : 1))
      .map((g) => ({
        id: g.id,
        name: g.name,
        rule: ruled.has(g.id),
        members: screens.flatMap((id) => (graph.groupsOf.get(id)?.includes(g.id) ? [at.get(id)!] : [])),
      })),
  };
  return JSON.stringify(record);
}

/** Each screen's place as a stored record (`recordTargets`) has it: its `place_json`, null for none. */
export function readPlaces(json: string): Map<string, string | null> {
  const record: TargetsRecord = JSON.parse(json);
  return new Map(record.screens.map((id, i) => [id, record.places?.[i] ?? null]));
}

/** A stored record (`recordTargets`) read back, each group with its screens' ids, by name. */
export function readTargets(json: string): GroupReach[] {
  const record: TargetsRecord = JSON.parse(json);
  return record.groups
    .map((g) => ({ groupId: g.id, name: g.name, rule: g.rule, screenIds: g.members.map((i) => record.screens[i]!) }))
    .toSorted((a, b) => a.name.localeCompare(b.name) || (a.groupId < b.groupId ? -1 : 1));
}

/**
 * Each group's joins and leaves in `graph` against a publish's record of it, of the screens in `moving` only (#187): a
 * move no screen plays differently is not news. A group deleted since is left by all it had. Names as `graph` has them.
 */
export function groupMoves(before: readonly GroupReach[], graph: Pick<OrgGraph, 'groups' | 'groupsOf'>, moving: ReadonlySet<string>) {
  const names = new Map([...before.map((g) => [g.groupId, g.name] as const), ...graph.groups.map((g) => [g.id, g.name] as const)]);
  const ids = [...new Set([...graph.groups.map((g) => g.id), ...before.map((g) => g.groupId)])];
  return ids.flatMap((id) => {
    const members = new Set([...graph.groupsOf].flatMap(([screen, gs]) => (gs.includes(id) ? [screen] : [])));
    const had = new Set(before.find((x) => x.groupId === id)?.screenIds);
    const joined = [...members].filter((x) => !had.has(x) && moving.has(x)).toSorted();
    const left = [...had].filter((x) => !members.has(x) && moving.has(x)).toSorted();
    return joined.length || left.length ? [{ groupId: id, name: names.get(id) ?? id, joined, left }] : [];
  });
}
