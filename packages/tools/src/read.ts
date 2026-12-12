/**
 * `read` and `describe` (#345): one tool an agent reads every type with, and one that says what a type holds. They run
 * today's list and get tools in-process, so a type reads exactly what its tool reads, through the same scoped
 * repositories, with that tool's scope and role checked as the dispatcher checks them: one agent call is one count
 * against its limits and one D1 budget. Today's tools stay in the registry for the CMS and for clients that call them
 * by name; agents are no longer listed them (`READ_TOOLS`).
 */
import { TEMPLATE_BUDGET, TEMPLATE_SOURCE, VIDEO_SPEC } from '@signforge/contract';
import { z } from 'zod';
import { effectiveScopes, type Grant, grantOf, permits } from './dispatch';
import { agentTimeProperties, applyTimes, type TimePlan, timePlan } from './agent-times';
import { outputs } from './outputs';
import { describeInput, inputs, MIN_REFRESH_S, READ_TYPE_NAMES, type ReadType, RSS_REFRESH_S, readInput } from './inputs';
import { type AnyTool, defineTool, ToolError, type ToolContext, type ToolServices } from './tool';
import { TEMPLATE_SUBMISSIONS_PER_DAY } from './templates';

type Row = Record<string, unknown>;

/** The H.264 profiles `VIDEO_SPEC.profileIdcs` names, by profile_idc, as describe says them. */
const PROFILE_NAMES: Readonly<Record<number, string>> = { 66: 'Baseline', 77: 'Main', 100: 'High' };

/** How a type is read: its list tool and the key its rows are under, its get tool by id, or one tool that answers whole. */
interface TypeDef {
  about: string;
  list?: { tool: string; items: string };
  /**
   * Its get tool, by id: at most `maxIds` a call, so one call stays within 40 D1 statements (each id costs its get's,
   * measured in apps/api/test/read-cost.test.ts); `rename` moves a get's extra off a row field of the same name; with
   * `latest`, the id `latest` reads the newest (its get's id is optional).
   */
  get?: { tool: string; id: string; item: string; maxIds: number; rename?: Readonly<Record<string, string>>; latest?: true };
  one?: string;
  /** What an agent needs to know of it beyond its fields, which `describe` gives rather than every tool's description (#345). */
  rules?: string;
  /** What `detail: "summary"` (the default) keeps of each row: its fields, or a shape of its own. */
  summary: readonly string[] | ((row: Row) => Row);
}

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A publish at summary detail: who made it, when, and how it rolled out. Read by id, its `rollout` names each screen it
 * has not reached yet, with where it stands on it and its state now, so an agent asking which screens it did not reach
 * needs no full read (#541); those playing it are only counted (`playing`), so the summary stays small however many
 * screens took it (review of #569). full has every screen, with its manifest, files missing, wake time and last sync.
 */
export function publishSummary(row: Row): Row {
  const pick = ['id', 'revision', 'by', 'createdAt', 'reached', 'screens', 'playing', 'changes'] as const;
  const picked = Object.fromEntries(pick.map((k) => [k, row[k]]));
  // A listed publish has no rollout: none is given, as its list gives none.
  if (!Array.isArray(row.rollout)) return picked;
  const waiting = row.rollout.filter((s) => isRow(s) && s.outcome !== 'playing').filter(isRow);
  return { ...picked, rollout: waiting.map((s) => ({ screenId: s.screenId, name: s.name, outcome: s.outcome, state: s.state })) };
}

/**
 * A template's summary: its key and name, and its newest approved version's id, description, orientations and field
 * names, which is what choosing one and filling a spot need. Its versions' whole manifests and check reports are `full`.
 */
function templateSummary(row: Row): Row {
  const versions = Array.isArray(row.versions) ? row.versions.filter(isRow) : [];
  const latest = versions.filter((v) => v.status === 'approved').at(-1);
  const manifest = isRow(latest?.manifest) ? latest.manifest : {};
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    latestApproved: latest
      ? {
          id: latest.id,
          version: latest.version,
          description: manifest.description ?? null,
          orientations: manifest.orientations ?? [],
          fields: isRow(manifest.fields) ? Object.keys(manifest.fields) : [],
        }
      : null,
  };
}

export const READ_TYPES = {
  screen: {
    about: 'screens: name, state, settings, labels, place, what they play',
    rules:
      "A screen's place is where it is: a place from find_places (name, latitude, longitude, timezone), set by a person or an agent with update_screen or at pairing, never detected, at most one per screen and none for groups. It is not a label. Weather spots on \"Each screen's place\" show its forecast and its name there; a screen without one shows the spot's own place, the fallback. Like any setting it reaches the screen at the next publish, and preview_publish names it as that screen's reason; it changes only screens playing such a spot. Its time zone does not change the screen's: set timezone as well if it should.",
    list: { tool: 'list_screens', items: 'screens' },
    get: { tool: 'get_screen', id: 'screenId', item: 'screen', maxIds: 4 },
    summary: ['id', 'name', 'state', 'lastSeenAt', 'timezone', 'orientation', 'labels', 'version'],
  },
  screen_status: {
    about: "each screen's state and when it was last heard from, cheaply",
    list: { tool: 'list_screen_status', items: 'screens' },
    summary: ['id', 'state', 'lastSeenAt'],
  },
  group: { about: 'screen groups and their screens', list: { tool: 'list_groups', items: 'groups' }, summary: ['id', 'name', 'screenIds', 'version'] },
  label_key: {
    about: 'the label keys screens carry, and their values',
    list: { tool: 'list_label_keys', items: 'keys' },
    summary: ['key', 'system', 'screens', 'values'],
  },
  publish: {
    about: 'publishes, newest first, and how each rolled out',
    rules:
      "Nothing reaches a screen until the organization has a default playlist: when it has none, and the regular schedule entries a publish makes live on every screen at all hours all play one playlist, that playlist becomes the default (madeDefault); a takeover or a narrower entry never sets it, so set one with set_default_playlist first, or its screens get nothing (each listed with that problem). A publish removes the deleted schedule entries it covers (all of them, or the pinned ones) and the takeovers that have ended, listed in removed. A pinned draft that needs no promotion is still checked: one changed since fails the publish as a conflict (details { id, version }, the version now). A draft that fails its checks keeps its published version and is listed in held with why. drafts: [] promotes none and compiles every screen again, as a deleted schedule entry or a new default playlist needs. ifDefault, ifBrand and ifScreens hold a publish to what a person was shown, each checked again as it commits: ifDefault, the default playlist (for drafts pinned because they are the default, it and its spots), else a conflict { defaultPlaylistId }; ifBrand, the brand kits and their assignments as the agent drawer's publish card read them, else a conflict { brand: true }; ifScreens, exactly the screens it switches, else a conflict { screens } naming the ones it would switch now, and a screen added or deleted before it commits makes it read again. A spot it would promote that still holds its template's sample text (its sampleFields) in a field it shows (one its toggle switches off, such as showQr, does not count) refuses the whole publish with sample_text before any screen is compiled, details { spots: [{ id, name, version, fields }] }: replace the text, or a person publishes again with allowSample naming those spots, versions and fields ({ spotId, version, fields } as the refusal named them). allowSample covers that version of each and those fields only, any other refuses again, and an agent passing it is refused. A screen a publish cannot compile keeps what it plays and is listed with its problems. A publish's rollout gives each screen it switched and where it stands. playing: it says it plays it. downloading: it is fetching the new files (filesMissing). asleep: outside its display hours until wakesAt; it takes it when it wakes. unreachable: not heard from since lastSeenAt; it plays what it has from its cache and takes it when back. An outcome is where the screen stands on this publish; state is the screen's state now, { kind, reason } as read screen_status gives it: a screen playing it may since be unreachable, and one unreachable before it took it reads needs_you, reason behind. waiting: online, and switching now. fell_back: the new manifest played nothing, so it went back to its last good one. revoked: its credential was revoked. replaced: a later publish switched it since. roll_back_publish puts each screen back to the manifest it had right after that publish; screens no publish up to it reached keep what they play. The roll back is itself a publish, which can be rolled back. Drafts and their published versions are not changed, so the next publish sends the current published content again. A publish keeps the data sources and assets the one before it used, so undoing the latest publish finds them all; a roll back further than that can reach a manifest whose data source or asset has since been deleted, and a screen then shows that spot's last values, then its fallback. ifLatest refuses it with a conflict if a later publish has been made since, which a roll back would undo too. A publish made more than 90 days ago is refused with a conflict (details { tooOld: true }): the storage clean-up keeps the files of the last 90 days' publishes, and no older.",
    list: { tool: 'list_publishes', items: 'publishes' },
    get: { tool: 'get_publish', id: 'publishId', item: 'publish', maxIds: 7, rename: { screens: 'rollout' }, latest: true },
    summary: publishSummary,
  },
  publish_request: {
    about: 'requests to publish drafts, and their decisions',
    list: { tool: 'list_publish_requests', items: 'requests' },
    get: { tool: 'get_publish_request', id: 'publishRequestId', item: 'request', maxIds: 12 },
    summary: ['id', 'status', 'requestedBy', 'drafts', 'reason', 'createdAt', 'publishId', 'version'],
  },
  draft_count: {
    about: 'how many spots, playlists and schedule entries are unpublished',
    one: 'count_drafts',
    summary: ['spots', 'playlists', 'scheduleEntries'],
  },
  template: {
    about: 'templates a spot can use; summary: key, name, the latest approved version and its fields',
    rules: `A built template is uploaded with create_template_upload: its bundle (the built HTML file) and its sources (a JSON object of the author's file names to text), each by SHA-256 and size, at most ${TEMPLATE_BUDGET.maxBundleBytes / 1000} kB. It gives { uploads }, a PUT URL and headers per file the org lacks, until expiresAt. register_template_version then checks each file against its hash: one that does not match is deleted and refused, so upload it again. It lints them as \`sf build\` does: the manifest, forbidden CSS (backdrop-filter), the size budget and network references on the bundle, and forbidden code (fetch, navigation) on the sources. An org's new version is then rendered headless in the player's sandbox, with no network, in each orientation it supports (a few seconds): any request, navigation, uncaught error, failed prepare, no ready within 2 s, or no second of frames within 3 s of play refuses it. Colour literals in the CSS outside a var(--sf-*) fallback are warnings in the check report and do not stop the version. Registering an existing version with the same bundle and manifest changes nothing, and with different ones is refused: bump the version. A change that breaks a move to or from its neighbours on the same major is refused unless the major goes up. A person approves a version before spots use it. Without a build toolchain, submit_template_source sends the files as text (${TEMPLATE_SOURCE.files.join(', ')}; at most ${TEMPLATE_SOURCE.maxBytes / 1000} kB), importing only ${TEMPLATE_SOURCE.imports.join(' and ')}; style.css may use the look kit's @fontsource files under ./node_modules. The server builds it in the org's own container, with no network, and registers it as register_template_version does; read template_submission until it is refused, with each problem, or registered, with its version. ${TEMPLATE_SUBMISSIONS_PER_DAY} a day.`,
    list: { tool: 'list_templates', items: 'templates' },
    get: { tool: 'get_template', id: 'templateId', item: 'template', maxIds: 18 },
    summary: templateSummary,
  },
  template_submission: {
    about: 'template source sent to be built, and how it ended',
    get: { tool: 'get_template_submission', id: 'submissionId', item: 'submission', maxIds: 20 },
    summary: ['id', 'status', 'problems', 'templateVersionId'],
  },
  asset: {
    about: 'images and videos',
    rules: `An image is uploaded as a landscape and a portrait rendition, each the smallest that covers its screen box (1920x1080, 1080x1920). A video ships as it is exported, with no transcoding: H.264 MP4, profile ${VIDEO_SPEC.profileIdcs.map((p) => PROFILE_NAMES[p] ?? p).join(', ')} up to level ${VIDEO_SPEC.maxLevel / 10}, ${VIDEO_SPEC.bitDepth}-bit 4:2:0, progressive, at most ${VIDEO_SPEC.maxWidth}x${VIDEO_SPEC.maxHeight} either way round, ${VIDEO_SPEC.maxFps} fps, ${VIDEO_SPEC.maxBitrate / 1e6} Mbit/s and ${VIDEO_SPEC.maxBytes / 1e6} MB (@signforge/media-check checks it). An asset is usable once its status is verified. start_upload takes an image's renditions as JPEG, PNG or WebP (an SVG as it is, for both), each with its SHA-256, type, bytes, pixel size and, if raster without transparent pixels, its sample, a PNG @signforge/media makes; it gives { asset, uploads }, a PUT URL and headers per file the server lacks, until expiresAt. A pending image's assetId alone gets new URLs for its files not yet PUT. A video, an MP4 screens play as it is, gives { asset, upload }: a multipart upload, part n being bytes from (n-1)*partBytes; keep each part's ETag for finalize_upload. upload is null when the file is held already. finalize_upload re-hashes what landed and checks it against what was claimed: an image's type, size and pixel size against its screen box, a video's MP4 header against the video spec. If all pass, the asset becomes verified and usable. If any fails, its files are deleted, the asset is marked rejected, and the call is refused with each problem (a video's with how to export one that passes); upload it again as a new asset. A file not uploaded yet, or parts R2 cannot complete, are refused without changing anything, so PUT them and retry. Finalizing a verified asset changes nothing.`,
    list: { tool: 'list_assets', items: 'assets' },
    get: { tool: 'get_asset', id: 'assetId', item: 'asset', maxIds: 12 },
    summary: ['id', 'name', 'kind', 'status', 'width', 'height', 'durationMs', 'usageCount'],
  },
  font: { about: 'fonts a brand kit can use', list: { tool: 'list_fonts', items: 'fonts' }, summary: ['id', 'family', 'roles', 'weights', 'available'] },
  brand_kit: {
    about: 'brand kits: colors, fonts, logo, where they apply',
    rules:
      "Leave out onPrimary and onAccent to have them derived for 4.5:1 contrast; pairs below 4.5:1 come back as warnings. In a change, null derives onPrimary or onAccent again, takes the template's font, or removes the logo; a logo is an SVG or PNG image asset. The organization's first kit becomes its default. The default kit is the kit of every screen with no choice of its own and none from its groups (assign_brand_kit chooses one). Screens get a kit's change at the next publish, by anyone, as kits have no drafts; a save's result says which screens it will reach. So an agent changes or assigns kits only with content:publish; a person needs content:draft.",
    list: { tool: 'list_brand_kits', items: 'brandKits' },
    get: { tool: 'get_brand_kit', id: 'brandKitId', item: 'brandKit', maxIds: 9 },
    summary: ['id', 'name', 'colors', 'displayFont', 'bodyFont', 'isDefault', 'version'],
  },
  data_source: {
    about: 'live data sources (feeds, tables, weather); full with ids adds the latest snapshot',
    rules: `A weather source made from a place (id weather-<place>-<units>-<hash>) can follow each screen's place: a spot binding its fields with place: 'screen' shows, on each screen with a place, that place's forecast, and on a screen without one this source's, as the fallback. The publish polls one forecast per place (rounded to a tenth of a degree), shared by every screen and spot there, and lists none of them: the source's places counts those screens show now, not one kept only for Undo. A source made from a feed URL shows only its own place. A new source is polled within a minute, then every refreshS seconds (default ${RSS_REFRESH_S} for rss, ${MIN_REFRESH_S} for the rest); a new URL, resource or rows path is polled afresh within a minute, and null clears horizonDays or rowsPath. A csv source's feedUrl may be a Google Sheets link, read as its tab's CSV. A provider source reads a resource through one of the org's connections (describe(connection)) instead of a URL, in its provider's format. A source's format and connection are fixed once made. A push or push-table source is not polled: a system POSTs its JSON (push kept as it is, push-table read as a json-table) to /v1/ingest/<id> on the CMS's address, with Authorization: Bearer <ingestToken>, SignForge-Timestamp (Unix seconds, at most 5 minutes behind the server's clock and 30 s ahead, and not older than the last push's) and SignForge-Signature: v1=<hex HMAC-SHA256 of "<timestamp>.<body>" under the signingSecret>; screens that show it sync within seconds, and its data stays current until the next push. Make the ingestToken and signingSecret each 32 random bytes in base64url (32 to 128 of A-Z, a-z, 0-9, _ and -, two different values); a new push source needs both, both again rotate them, and neither is ever shown again.`,
    list: { tool: 'list_data_sources', items: 'dataSources' },
    get: { tool: 'get_data_source', id: 'dataSourceId', item: 'dataSource', maxIds: 18 },
    summary: ['id', 'name', 'format', 'refreshS', 'lastError', 'version'],
  },
  spot: {
    about: 'spots: what plays, as drafted; full has their data',
    rules:
      "A template spot's field can be bound to one of the organization's data sources (bindings): it then shows the source's value at its path, and the field's value in data stays as the fallback a screen shows without fresh data. A template's manifest says which fields are live and their usual paths: live.fields for one source, or each named source's fields under live.sources, each source's fields bound to a data source of its kind. A list field can be filled from a csv or json-table source's rows (path rows, with a table mapping of item properties to columns). A weather source's fields bound with place: 'screen' show each screen's own place instead, and its place field shows that place's name (describe(data_source)); every field of one source says the same. Nothing reaches a screen until the spot is published. A new spot's durationMs defaults to its template's default, or 10 s. A template spot's data must pass its template's checks; a field left out takes its default. A spot's kind and template are fixed once made, and a change replaces each of data, assets and bindings whole. A Version move changes a template spot's templateVersionId to another approved version of its template, newer or older, keeping its id, playlists and takeovers; screens keep the old version until the next publish, and no version moves a spot on its own. Fields map by key: values for fields the version dropped are discarded and named in dropped, a field new in it starts with its default (or its sample copy, marked, while the spot still holds sample copy), and sample copy still unedited becomes the new version's. The moved draft must pass the new version's checks: the same save's data, assets and bindings can supply what it asks for. Within one major a move fits for versions registered since semver was enforced; the save refuses any that does not. sample: true starts a new template spot's texts and lists with its template's sample copy (its defaults; live fields stay empty), in place of data, recorded as sampleFields until each is edited: publish refuses the spot while any is left, unless a person allows it. An image it gives no asset starts switched off by its toggle (showPhoto false), so it plays at once; a save that gives an image an asset while its toggle is off ticks the toggle on (showPhoto true), unless the same save's data sets that toggle. An idempotencyKey keeps a retry from creating it twice; ifVersion keeps a change made since from being overwritten.",
    list: { tool: 'list_spots', items: 'spots' },
    get: { tool: 'get_spot', id: 'spotId', item: 'spot', maxIds: 30 },
    summary: ['id', 'name', 'kind', 'durationMs', 'templateVersionId', 'url', 'version', 'published', 'draftChanged'],
  },
  agent_draft: {
    about: "what an agent's draft of a spot or playlist changes (filter: spotId or playlistId)",
    one: 'get_agent_draft',
    summary: ['kind', 'id', 'version', 'by', 'rejected', 'changes'],
  },
  playlist: {
    about: 'playlists and the spots they play, in order',
    list: { tool: 'list_playlists', items: 'playlists' },
    get: { tool: 'get_playlist', id: 'playlistId', item: 'playlist', maxIds: 12 },
    summary: ['id', 'name', 'spotIds', 'isDefault', 'version', 'published', 'draftChanged'],
  },
  schedule_entry: {
    about: 'schedule entries and takeovers: which playlist plays where and when',
    rules:
      "What a screen plays, from the next publish: of the entries that apply to it now (in its own time zone, within their dates, days and window), the highest priority wins, and a takeover's is above every entry's. On a tie the more specific target wins (screen, then group, then org), then the later startsAt, so of two takeovers aimed alike the newer wins, then the one added later (an edit keeps an entry's place). Where none applies, the organization's default playlist. A published takeover cuts in at once, ending the spot on screen, and ends on time with the network down, but for an alert on a screen that does not trust its clock: there a stale last sync can keep it up past its real end, until the earliest the real time can be passes endsAt. Once over it is left out of every publish and deleted at the next. A takeover's playlist changed later reaches a screen at the end of the spot on screen. A change may set the playlist and whom it is aimed at, and for a schedule entry its priority, dates, weekdays and window, or for a takeover its startsAt and endsAt (end it early, or extend it to at most 24 hours from its start).",
    list: { tool: 'list_schedule_entries', items: 'entries' },
    summary: [
      'id',
      'playlistId',
      'target',
      'groupId',
      'screenId',
      'priority',
      'startDate',
      'endDate',
      'days',
      'from',
      'to',
      'startsAt',
      'endsAt',
      'takeover',
      'version',
      'draftChanged',
    ],
  },
  audit_entry: {
    about: 'the audit log: who changed what, newest first',
    list: { tool: 'list_audit_log', items: 'entries' },
    summary: ['at', 'actor', 'action', 'target'],
  },
  member: {
    about: "the organization's members and their roles",
    list: { tool: 'list_members', items: 'members' },
    summary: ['id', 'userId', 'name', 'email', 'role'],
  },
  org: {
    about: 'the organization: its id and name, your role and scopes, its settings and AI provider',
    summary: ['id', 'name', 'role', 'scopes', 'settings', 'aiProvider'],
  },
  connection: {
    about: "connections to a provider's data",
    rules:
      "Only a person connects an account, in the CMS. A provider source reads a resource (a Google calendar's id, a Square location's id) through a connection, in its provider's format (google-calendar: ical; square: json-table): find_connection_resources lists what the account can read, read_connection_resource reads one now as the poller would and stores nothing (a calendar's private events as Booked, with no title, place or organiser, and counts of the events read, shown, private and skipped as declined or cancelled), and save_data_source adds it with connectionId and resource. Both reads, like adding the source, need the right to publish, and each counts against the caller's rate limit. disconnect revokes the grant at the provider where it allows it and deletes the credentials: a connection no source reads through is deleted, and one that sources still read through is kept as disconnected, so they say why they fail, until they are deleted or it is reconnected.",
    list: { tool: 'list_connections', items: 'connections' },
    summary: ['id', 'provider', 'nickname', 'status', 'lastError'],
  },
  alert_delivery: {
    about: "alerts sent to the org's channels",
    list: { tool: 'list_alert_deliveries', items: 'deliveries' },
    summary: ['id', 'channel', 'eventType', 'status', 'attempts', 'lastError'],
  },
  alert_channels: { about: "the org's alert channels", one: 'get_alert_channels', summary: ['slack', 'webhook'] },
  invitation: {
    about: 'pending invitations to the organization',
    list: { tool: 'list_invitations', items: 'invitations' },
    summary: ['id', 'email', 'role', 'status', 'expiresAt'],
  },
} as const satisfies Record<ReadType, TypeDef>;

/** The tools that change each type, as describe names them: explicit, so a tool named alike is never one of them. */
const CHANGED_BY = {
  screen: ['update_screen', 'screen_command', 'revoke_screen_credential', 'update_screen_labels', 'assign_brand_kit'],
  screen_status: ['screen_command', 'revoke_screen_credential'],
  group: ['save_group', 'delete_group'],
  label_key: ['update_screen_labels'],
  publish: ['publish', 'roll_back_publish', 'takeover'],
  publish_request: ['request_publish'],
  draft_count: ['publish'],
  template: ['create_template_upload', 'register_template_version', 'submit_template_source'],
  template_submission: ['submit_template_source'],
  asset: ['start_upload', 'finalize_upload', 'delete'],
  font: [],
  brand_kit: ['save_brand_kit', 'assign_brand_kit'],
  data_source: ['save_data_source', 'delete'],
  spot: ['save_spot'],
  agent_draft: [],
  playlist: ['save_playlist', 'delete', 'set_default_playlist'],
  schedule_entry: ['save_schedule_entry', 'start_takeover', 'delete', 'takeover'],
  audit_entry: [],
  member: [],
  org: ['update_org_settings'],
  connection: ['disconnect'],
  alert_delivery: [],
  alert_channels: [],
  invitation: ['cancel_invitation'],
} as const satisfies Record<ReadType, readonly string[]>;
const TYPE_NAMES = READ_TYPE_NAMES;
const defOf = (type: ReadType): TypeDef => READ_TYPES[type];

export const isReadType = (v: unknown): v is ReadType => typeof v === 'string' && v in READ_TYPES;

/** The `org` type's tools: its settings and its AI provider. */
const ORG_TOOLS = ['get_org_settings', 'get_ai_provider'];

/** The registry tools a type reads with. */
export function toolsOf(type: ReadType): string[] {
  const def = defOf(type);
  if (type === 'org') return ORG_TOOLS;
  return [def.list?.tool, def.get?.tool, def.one].filter((t): t is string => t !== undefined);
}

/** Today's read tools that `read` stands for: kept in the registry, listed to no agent. */
export const READ_TOOLS: ReadonlySet<string> = new Set(TYPE_NAMES.flatMap(toolsOf));

/** The registry's tools, which `read` runs and describes: passed in, as the registry is built with `read` in it. */
export type Tools = ReadonlyMap<string, AnyTool<any>>;

const toolNamed = (tools: Tools, name: string): AnyTool<any> => {
  const tool = tools.get(name);
  if (!tool) throw new Error(`read: no registry tool ${name}`);
  return tool;
};

/**
 * The types `grant` may read: `read` is its to use, every tool the type reads with is too, none is a person's alone,
 * and, when `services` are known, each has the services it needs (a connection's provider).
 */
export const readTypes = (tools: Tools, grant: Grant, services?: ToolServices): ReadType[] => {
  // `read` itself is a viewer's with content:read: without it, nothing.
  if (!effectiveScopes(grant).includes('content:read')) return [];
  return TYPE_NAMES.filter((type) =>
    toolsOf(type).every((name) => {
      const tool = toolNamed(tools, name);
      return permits(grant, tool) && !tool.people && (services === undefined || (tool.needs ?? []).every((n) => services[n] !== undefined));
    }),
  );
};

/** Whether `read` serves registry read `name` for `grant`: if not, the tool is listed as it is (an `org:manage` grant's invitations). */
export const servedByRead = (tools: Tools, grant: Grant, name: string, services?: ToolServices) =>
  readTypes(tools, grant, services).some((type) => toolsOf(type).includes(name));

/** `read`'s description for `types`: one line each, so a model picks a type without describing it first. */
export const readDescription = (types: readonly ReadType[]) =>
  [
    "Read anything in the organization. Give its type, and ids to read those, or a filter, to list a page of them; pass next as cursor for the next page. detail is summary by default: the fields most tasks need, with names beside ids; full has every field, and with ids what the type's own page shows (a screen's credentials and events, a data source's snapshot). Read with detail full before you change a thing whole (a spot's data). fields picks fields. A wrong filter or field is refused with the right ones. Types:",
    ...types.map((t) => `${t}: ${defOf(t).about}.`),
    'Returns { type, items, next }.',
  ].join(' ');

/** The JSON Schema properties of one of a tool's outputs: the rows under `key`, or the output itself. */
function propertiesOf(tools: Tools, tool: string, key?: string): Record<string, unknown> {
  const schema: Row = z.toJSONSchema(toolNamed(tools, tool).output, { io: 'output', unrepresentable: 'any' });
  const props = isRow(schema.properties) ? schema.properties : {};
  if (key === undefined) return props;
  const at = props[key];
  const item = isRow(at) && at.type === 'array' && isRow(at.items) ? at.items : at;
  return isRow(item) && isRow(item.properties) ? item.properties : {};
}

/** What a get adds to a row, renamed where it shares a name with a row field (a publish's rollout). */
function extrasOf(tools: Tools, type: ReadType): Record<string, unknown> {
  const { get } = defOf(type);
  if (!get) return {};
  const { [get.item]: _row, ...extras } = propertiesOf(tools, get.tool);
  return Object.fromEntries(Object.entries(extras).map(([k, v]) => [get.rename?.[k] ?? k, v]));
}

/** The fields of a type's rows as its list gives them, or, with ids, as its get does, with what the get adds. */
function rowFieldsOf(tools: Tools, type: ReadType, byIds: boolean): Record<string, unknown> {
  const { list, get } = defOf(type);
  if (byIds && get) return { ...propertiesOf(tools, get.tool, get.item), ...extrasOf(tools, type) };
  return list ? propertiesOf(tools, list.tool, list.items) : fieldsOf(tools, type);
}

/** Every field of `type`'s `full` rows as JSON Schema, each time as an agent reads it, ISO 8601 (`agentOutputOf`). */
function fieldsOf(tools: Tools, type: ReadType): Record<string, unknown> {
  return agentTimeProperties(fieldsAsTools(tools, type));
}

/** Every field of `type`'s `full` rows as its own read tools give them: a time as ms since the epoch. */
function fieldsAsTools(tools: Tools, type: ReadType): Record<string, unknown> {
  const def = defOf(type);
  if (type === 'org')
    return {
      id: { type: 'string' },
      name: { type: 'string' },
      role: { type: 'string' },
      scopes: { type: 'array', items: { type: 'string' } },
      settings: { type: 'object', properties: propertiesOf(tools, 'get_org_settings', 'settings') },
      aiProvider: propertiesOf(tools, 'get_ai_provider').provider,
    };
  if (def.one) return propertiesOf(tools, def.one);
  const fromGet = def.get ? { ...propertiesOf(tools, def.get.tool, def.get.item), ...extrasOf(tools, type) } : {};
  return { ...(def.list ? propertiesOf(tools, def.list.tool, def.list.items) : {}), ...fromGet };
}

/** A tool's input fields, as JSON Schema. */
const inputFieldsOf = (tools: Tools, tool: string): Row => {
  const schema: Row = z.toJSONSchema(toolNamed(tools, tool).input, { io: 'input', unrepresentable: 'any' });
  return isRow(schema.properties) ? schema.properties : {};
};

/** A type's filters: its list (or one) tool's input, less paging and what `read` takes itself. */
function filtersOf(tools: Tools, type: ReadType): Row {
  const def = defOf(type);
  const tool = def.list?.tool ?? def.one;
  if (!tool) return {};
  const { limit: _limit, cursor: _cursor, query: _query, ...filters } = inputFieldsOf(tools, tool);
  return filters;
}

/** What a read by ids takes besides them: its get tool's other input (a spot's published version). */
function idOptionsOf(tools: Tools, type: ReadType): Row {
  const { get } = defOf(type);
  if (!get) return {};
  const { [get.id]: _id, ...options } = inputFieldsOf(tools, get.tool);
  return options;
}

const searchable = (tools: Tools, type: ReadType) => {
  const tool = defOf(type).list?.tool;
  return tool !== undefined && 'query' in inputFieldsOf(tools, tool);
};

/** Refused with what to send instead: the model learns the type's shape from the refusal, or from describe. */
const teach = (message: string, type: ReadType, options?: ErrorOptions) =>
  new ToolError('invalid_input', `${message} (or call describe({ type: '${type}' }))`, undefined, false, options);

/** Runs a registry read for `ctx`'s caller (`ctx.run`, the dispatcher's own checks); a wrong input says how to send it. */
async function runRead(ctx: ToolContext<unknown>, name: string, input: Row, type: ReadType): Promise<Row> {
  let output: unknown;
  try {
    output = await ctx.run(name, input);
  } catch (err) {
    if (err instanceof ToolError && err.code === 'invalid_input') throw teach(err.message.replaceAll('\n', ' '), type, { cause: err });
    throw err;
  }
  if (!isRow(output)) throw new Error(`read: ${name} answered no object`);
  return output;
}

type ReadInput = z.output<ReturnType<typeof readInput>>;

/** The tools that change `type` and that `grant` may use. */
const changedBy = (tools: Tools, type: ReadType, grant: Grant) =>
  CHANGED_BY[type].filter((name) => {
    const tool = tools.get(name);
    return tool !== undefined && !tool.people && permits(grant, tool);
  });

/**
 * `read` and `describe` over `tools`, the registry's other tools: built by the registry, which holds them too, so neither
 * module imports the other.
 */
export function readTools(tools: Tools) {
  const read = defineTool({
    name: 'read',
    description: readDescription(TYPE_NAMES),
    listedDescription: (grant, services) => readDescription(readTypes(tools, grant, services)),
    scope: 'content:read',
    minRole: 'viewer',
    mutates: false,
    input: inputs.read,
    listedInput: (grant, services) => readInput(readTypes(tools, grant, services)),
    output: outputs.read,
    example: { type: 'screen', filter: { selector: { all: [{ key: 'orientation', op: 'eq', values: ['portrait'] }] } } },
    handler: async (ctx) => {
      const { type, ids, filter = {}, query, detail = 'summary', fields, limit, cursor } = ctx.input satisfies ReadInput;
      const def = defOf(type);
      const byIds = ids !== undefined;
      const known = Object.keys(rowFieldsOf(tools, type, byIds));
      const wrong = (fields ?? []).filter((f) => !known.includes(f));
      if (wrong.length) throw teach(`${type} ${byIds ? 'read by ids' : 'listed'} has no field ${wrong.join(', ')}: its fields are ${known.join(', ')}`, type);
      const filters = Object.keys(byIds ? idOptionsOf(tools, type) : filtersOf(tools, type));
      const unknown = Object.keys(filter).filter((k) => !filters.includes(k));
      if (unknown.length) {
        const takes = filters.length ? `it takes ${filters.join(', ')}` : 'it takes none';
        throw teach(`${type}${byIds ? ' read by ids' : ''} has no filter ${unknown.join(', ')}: ${takes}`, type);
      }
      if (query !== undefined && (byIds || !searchable(tools, type)))
        throw teach(
          `${type} cannot be searched by query${byIds ? ' with ids' : ''}: ${TYPE_NAMES.filter((t) => searchable(tools, t)).join(' and ')} can`,
          type,
        );
      if (byIds && !def.get) throw teach(`${type} cannot be read by ids: list it, with a filter`, type);
      if (byIds && (limit !== undefined || cursor !== undefined)) throw teach(`limit and cursor page a list: read ${type} by ids without them`, type);
      if (byIds && def.get && ids.length > def.get.maxIds) throw teach(`at most ${def.get.maxIds} ${type} ids a call: read the rest in another call`, type);

      const shown = (row: Row): Row => {
        if (fields) return Object.fromEntries(fields.filter((f) => f in row).map((f) => [f, row[f]]));
        if (detail === 'full') return row;
        const { summary } = def;
        return typeof summary === 'function' ? summary(row) : Object.fromEntries(summary.filter((f) => f in row).map((f) => [f, row[f]]));
      };

      if (type === 'org') {
        const [{ settings }, { provider }] = await Promise.all([runRead(ctx, 'get_org_settings', {}, type), runRead(ctx, 'get_ai_provider', {}, type)]);
        const row = { id: ctx.org.orgId, name: await ctx.org.name(), role: ctx.role, scopes: [...ctx.scopes], settings, aiProvider: provider };
        return { type, items: [shown(row)], next: null };
      }
      if (def.one) return { type, items: [shown(await runRead(ctx, def.one, filter, type))], next: null };
      if (byIds && def.get) {
        const { get } = def;
        const rows = [];
        for (const one of ids) {
          const input = one === 'latest' && get.latest ? filter : { ...filter, [get.id]: one };
          const { [get.item]: main, ...extras } = await runRead(ctx, get.tool, input, type);
          // None to read: the newest publish of an org that has never published (`publish: null`).
          if (!isRow(main)) continue;
          const renamed = Object.fromEntries(Object.entries(extras).map(([k, v]) => [get.rename?.[k] ?? k, v]));
          rows.push(shown({ ...main, ...renamed }));
        }
        return { type, items: rows, next: null };
      }
      if (!def.list) throw teach(`${type} cannot be listed`, type);
      const { items: key } = def.list;
      const out = await runRead(
        ctx,
        def.list.tool,
        { ...filter, ...(query === undefined ? {} : { query }), ...(limit === undefined ? {} : { limit }), ...(cursor === undefined ? {} : { cursor }) },
        type,
      );
      const { [key]: rows, next, total, ...extra } = out;
      return {
        type,
        items: (Array.isArray(rows) ? rows : []).filter(isRow).map(shown),
        next: typeof next === 'string' ? next : null,
        ...(typeof total === 'number' ? { total } : {}),
        ...(Object.keys(extra).length ? { extra } : {}),
      };
    },
  });

  const describe = defineTool({
    name: 'describe',
    description:
      'What read gives for a type: its rules, filters, whether it reads by ids or searches, the fields of summary and of full, and the tools that change it. Call it once for a type before you filter it or pick its fields. Returns { type, about, rules, ids, query, filters, summary, fields, changedBy }.',
    scope: 'content:read',
    minRole: 'viewer',
    mutates: false,
    input: inputs.describe,
    listedInput: (grant, services) => describeInput(readTypes(tools, grant, services)),
    output: outputs.describe,
    example: { type: 'spot' },
    handler: async ({ input: { type }, org, role, scopes, services, actor }) => {
      // As read is listed to the caller: a type it may not read with these services is not described either.
      const grant = await grantOf({ org, role, scopes, actor });
      if (!readTypes(tools, grant, services).includes(type)) throw new ToolError('forbidden', `reading ${type} is not open to this caller`);
      const def = defOf(type);
      const { summary } = def;
      return {
        type,
        about: def.about,
        rules: def.rules ?? null,
        ids: def.get !== undefined,
        maxIds: def.get?.maxIds ?? 0,
        idOptions: idOptionsOf(tools, type),
        query: searchable(tools, type),
        filters: filtersOf(tools, type),
        summary: typeof summary === 'function' ? Object.keys(summary({})) : [...summary],
        fields: fieldsOf(tools, type),
        changedBy: changedBy(tools, type, grant),
      };
    },
  });

  return [read, describe];
}

/**
 * A tool's output as an agent reads it (#345): each time its output schema declares as ISO 8601 (./agent-times.ts),
 * and `read`'s rows by their type's own fields, as `describe` lists them. Nothing else is touched: no value a schema
 * leaves opaque (a snapshot's data, a spot's data, an audit entry's detail), and no output of a name no tool has.
 */
export function agentOutputOf(tools: Tools) {
  const plans = new Map<string, TimePlan | undefined>();
  const planOf = (key: string, make: () => TimePlan | undefined) => {
    if (!plans.has(key)) plans.set(key, make());
    return plans.get(key);
  };
  return (name: string, input: unknown, output: unknown): unknown => {
    if (name === 'read') {
      const type = typeof input === 'object' && input !== null && 'type' in input ? input.type : undefined;
      if (!isReadType(type)) return output;
      const rows = () => timePlan({ type: 'object', properties: fieldsAsTools(tools, type) });
      return applyTimes(
        planOf(`read/${type}`, () => ({ props: { items: { items: rows() } } })),
        output,
      );
    }
    const tool = tools.get(name);
    if (!tool) return output;
    return applyTimes(
      planOf(name, () => timePlan(z.toJSONSchema(tool.output, { io: 'output', unrepresentable: 'any' }))),
      output,
    );
  };
}
