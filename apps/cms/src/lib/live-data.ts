/**
 * Where a spot's live fields come from (issue #79): the data sources the spot editor picks or
 * makes, as `list_data_sources`, `get_data_source` and `find_places` return them, and the
 * Open-Meteo forecast a place and its units make. A template says which of its fields are live in
 * its manifest's `live` (packages/contract `LiveData`): one source, or several by name (#193); the
 * editor binds each source's fields to one data source. A
 * `table` template's list fields may also be typed: they are live only once bound to a CSV or
 * JSON link (issue #84), with a mapping from the table's columns to their items' properties.
 */
import type { DraftBinding } from '@signforge/compiler/draft';
import {
  boundValue,
  readPath,
  SNAPSHOT_STALE_MS,
  TABLE_ROWS_PATH,
  type FieldDef,
  liveSources,
  type LiveSourceDef,
  type TableMapping,
  type TemplateManifest,
} from '@signforge/contract';
import { isStale, sourceStaleS } from '@signforge/player-core';
import type { ToolOutput } from '@signforge/tools/outputs';
import { forecastUrl, forecastVariables, madeBySpotEditor, WIND_PARAM, type WeatherUnits } from '@signforge/compiler/weather';
import { ago } from './screen-status';

/** One data source, as the data source tools show it. Its feed URL is sealed and never shown. */
export type DataSourceView = ToolOutput<'get_data_source'>['dataSource'];

/** `get_data_source`'s latest snapshot: what a spot bound to the source shows. */
export type SnapshotView = NonNullable<ToolOutput<'get_data_source'>['snapshot']>;

/** A `find_places` result. */
export type PlaceView = ToolOutput<'find_places'>['places'][number];

/** A spot's binding as the spot tools take it. */
export type BindingInput = DraftBinding;

/** The formats a table template reads (`LiveSourceDef` source `table`): a forecast is plain `json`, news `rss`, a calendar `ical`. */
const TABLE_FORMATS = ['csv', 'json-table'] as const;
export type TableFormat = (typeof TABLE_FORMATS)[number];
export const isTableFormat = (format: string): format is TableFormat => TABLE_FORMATS.some((f) => f === format);
type ListDef = Extract<FieldDef, { type: 'list' }>;

/** "Atlanta, Georgia, United States". */
export const placeName = (p: Pick<PlaceView, 'name' | 'region' | 'country'>) => [p.name, p.region, p.country].filter(Boolean).join(', ');

/**
 * The fields a person types: neither live nor one of a source's settings (an Open-Meteo
 * source's units). A table source's live fields are typed until they are bound.
 */
export function typedFields(m: Pick<TemplateManifest, 'fields' | 'live'>, bindings: Record<string, BindingInput>): TemplateManifest['fields'] {
  if (!m.live) return m.fields;
  const skip = new Set(
    Object.values(liveSources(m.live)).flatMap((live) => [
      ...(live.source === 'table' ? Object.keys(live.fields).filter((f) => bindings[f]) : Object.keys(live.fields)),
      live.units?.temperature,
      live.units?.wind,
    ]),
  );
  return Object.fromEntries(Object.entries(m.fields).filter(([name]) => !skip.has(name)));
}

/** One source's live fields, for its fallback section. */
export const liveFields = (m: TemplateManifest, live: LiveSourceDef): TemplateManifest['fields'] =>
  Object.fromEntries(Object.entries(m.fields).filter(([name]) => name in live.fields));

/** The data source a template source's fields are bound to, if any is. */
export function boundSource(live: LiveSourceDef, bindings: Record<string, BindingInput>): string | undefined {
  return Object.keys(live.fields)
    .map((f) => bindings[f]?.dataSourceId)
    .find(Boolean);
}

/**
 * Whose place a weather source's fields show (#241): `screen`, each screen's own (the source is then the fallback), or
 * `source`, the source's everywhere; undefined while none is bound. The tools hold one source's fields to one answer.
 */
export function placeModeOf(live: LiveSourceDef, bindings: Record<string, BindingInput>): 'screen' | 'source' | undefined {
  const bound = Object.keys(live.fields).flatMap((f) => (bindings[f] ? [bindings[f]] : []));
  if (!bound.length) return undefined;
  return bound.some((b) => b.place === 'screen') ? 'screen' : 'source';
}

/** `bindings` with every bound field of a weather source on `mode`. */
export function withPlaceMode(live: LiveSourceDef, bindings: Record<string, BindingInput>, mode: 'screen' | 'source'): Record<string, BindingInput> {
  const out = { ...bindings };
  for (const f of Object.keys(live.fields)) {
    const b = out[f];
    if (!b) continue;
    const { place: _, ...rest } = b;
    out[f] = mode === 'screen' ? { ...rest, place: 'screen' } : rest;
  }
  return out;
}

/**
 * Every field of one template source bound to `dataSourceId` at the template's own path; the
 * spot's other bindings stay. A table source's list fields each get a mapping guessed from the
 * table's `columns`.
 */
export const bindAll = (
  m: TemplateManifest,
  live: LiveSourceDef,
  bindings: Record<string, BindingInput>,
  dataSourceId: string,
  columns: readonly string[] = [],
): Record<string, BindingInput> => ({
  ...bindings,
  ...Object.fromEntries(
    Object.entries(live.fields).map(([field, path]) => {
      const def = m.fields[field];
      return [field, live.source === 'table' && def?.type === 'list' ? { dataSourceId, path, table: guessMapping(def, columns) } : { dataSourceId, path }];
    }),
  ),
});

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Other words a column may go by, per item property name. */
const ALSO: Record<string, string[]> = { name: ['item', 'title', 'dish', 'product'], price: ['cost', 'amount'], description: ['details', 'desc'] };

/**
 * The shortest text property a first mapping cuts to fit (#732): one this long holds words, like a
 * name or a description; a shorter one is a price or a code, which a cut would make say something else.
 */
const CUT_FROM = 20;

/**
 * A first mapping for a list field from a table's columns: each item property to the column named
 * like it (its name, its label, or a usual other word), and a property without a default to the
 * first column not yet taken; mapped text properties of `CUT_FROM` characters or more are cut to
 * fit, so a long row stays on screen. The person changes it in the Source section.
 */
export function guessMapping(def: ListDef, columns: readonly string[]): TableMapping {
  const taken = new Set<string>();
  const mapped: Record<string, string> = {};
  for (const [prop, d] of Object.entries(def.item)) {
    if (d.type === 'image') continue;
    // Own keys only: an org template's item may have a property named `constructor`.
    const words = new Set([prop, d.label, ...(Object.hasOwn(ALSO, prop) ? (ALSO[prop] ?? []) : [])].map(squash));
    const named = columns.find((c) => !taken.has(c) && words.has(squash(c)));
    if (named) mapped[prop] = named;
  }
  for (const c of Object.values(mapped)) taken.add(c);
  for (const [prop, d] of Object.entries(def.item)) {
    if (d.type === 'image' || mapped[prop] || d.default !== undefined) continue;
    const free = columns.find((c) => !taken.has(c));
    if (free === undefined) continue;
    mapped[prop] = free;
    taken.add(free);
  }
  const cut = Object.keys(mapped).filter((prop) => {
    const d = def.item[prop];
    return d?.type === 'text' && (d.maxLength ?? 0) >= CUT_FROM;
  });
  return { columns: mapped, ...(cut.length ? { cut } : {}) };
}

/** The items a table binding fills from a snapshot, as a screen in `locale` would, and what is wrong (the contract's `boundValue`). */
export function tableRows(m: TemplateManifest, field: string, binding: BindingInput, data: unknown, locale: string) {
  const { value, problems } = boundValue(m.fields, field, { source: binding.dataSourceId, path: TABLE_ROWS_PATH, table: binding.table }, data, locale);
  return { items: Array.isArray(value) ? value : undefined, problems };
}

const isTemperature = (v: unknown): v is WeatherUnits['temperature'] => v === '°F' || v === '°C';
const isWind = (v: unknown): v is WeatherUnits['wind'] => v === 'mph' || v === 'km/h';

/** The wind unit that goes with a temperature unit: km/h with °C, mph with °F. */
const windFor = (temperature: WeatherUnits['temperature']): WeatherUnits['wind'] => (temperature === '°C' ? 'km/h' : 'mph');

/** The units the spot's data says for an Open-Meteo source, else the template's defaults, else °F and the wind unit that goes with it. */
export function unitsOf(m: TemplateManifest, live: LiveSourceDef, data: Record<string, unknown>): WeatherUnits {
  const value = (field: string | undefined) => {
    if (!field) return undefined;
    const def = m.fields[field];
    return data[field] ?? (def && 'default' in def ? def.default : undefined);
  };
  const t = value(live.units?.temperature);
  const w = value(live.units?.wind);
  const temperature = isTemperature(t) ? t : '°F';
  return { temperature, wind: isWind(w) ? w : windFor(temperature) };
}

/** `units` with one of them changed to `value`, if it is a unit of that kind. */
export function withUnit(units: WeatherUnits, kind: keyof WeatherUnits, value: string): WeatherUnits {
  if (kind === 'temperature') return isTemperature(value) ? { ...units, temperature: value } : units;
  return isWind(value) ? { ...units, wind: value } : units;
}

/** Whether two of `weatherSource`'s ids are for the same place and units, whatever variables each asks for. */
export const sameWeather = (a: string, b: string) =>
  madeBySpotEditor(a) && madeBySpotEditor(b) && a.slice(0, a.lastIndexOf('-')) === b.slice(0, b.lastIndexOf('-'));

/** A `weatherSource` id without its wind unit. */
const windless = (id: string) => id.replace(/-(?:mph|kmh)-(?=[0-9a-f]{6}$)/, '-');

/**
 * A source the org has that the spot can read instead of making `wanted`: `wanted` itself, or, for a template with no
 * wind unit (Info frame), one for the same place, temperature and variables in either wind unit, such as a °C and mph
 * org's Weather made, or an Info frame source made before wind followed temperature (review of #546).
 */
export const weatherToReuse = (live: LiveSourceDef, wanted: string, existing: readonly string[]) =>
  existing.includes(wanted) ? wanted : live.units?.wind ? undefined : existing.find((id) => madeBySpotEditor(id) && windless(id) === windless(wanted));

/**
 * The source a spot stays on when `wanted` cannot be made (the org at its ten, #541): one it binds now (`bound`), that
 * the editor made for the same place and units and the org still has (`existing`). Its variables are fewer, the
 * template's own; the merge waits until a source is free.
 */
export const weatherToKeep = (wanted: string, bound: readonly (string | undefined)[], existing: readonly string[]) =>
  bound.find((id): id is string => id !== undefined && sameWeather(id, wanted) && existing.includes(id));

/**
 * The Open-Meteo forecast for a place, in these units, with the variables `forecastVariables` asks for. Its id
 * follows from the place, the units and the variables, so every spot for the same place and units shares one source
 * whichever base template it is (#345), and only a template reading more gets its own.
 */
export async function weatherSource(live: LiveSourceDef, place: PlaceView, asked: WeatherUnits) {
  // A template with no wind unit (Info frame) asks for the one that goes with its temperature, whatever the picker
  // holds: a metric org's spots of every base template then share one source for a place (#541).
  const units = live.units?.wind ? asked : { ...asked, wind: windFor(asked.temperature) };
  const variables = await forecastVariables(live);
  return {
    id: `weather-${place.id}-${units.temperature === '°C' ? 'c' : 'f'}-${WIND_PARAM[units.wind]}-${variables.key}`,
    name: `Weather, ${placeName(place)} (${units.temperature}, ${units.wind})`.slice(0, 100),
    feedUrl: forecastUrl(variables, place, units),
  };
}

/**
 * How long screens keep a source's data with no confirmed check (#624): a calendar's minutes, or a day. A push
 * source's, for good: sync sends it as checked now, since a system may push only when something changes (#86).
 */
export const keepsFor = (source: { format: string; refreshS: number }) =>
  source.format === 'push' || source.format === 'push-table'
    ? Number.POSITIVE_INFINITY
    : (sourceStaleS(source.format, source.refreshS) ?? SNAPSHOT_STALE_MS / 1000) * 1000;

/** `keepsFor` in words: "a day", or how many minutes or hours. */
export const keepsForWords = (source: { format: string; refreshS: number }) => (keepsFor(source) === SNAPSHOT_STALE_MS ? 'a day' : ago(keepsFor(source)));

/**
 * Whether screens show the snapshot: not stale by the age the server gives its source (player-core's `isStale`). The
 * browser's clock counts as trusted: a screen's untrusted clock rule is about the screen, and a browser clock a little
 * behind the server's is no reason to call fresh data stale.
 */
export const isFresh = (source: { format: string; refreshS: number }, snapshot: SnapshotView | null, now: number): snapshot is SnapshotView =>
  snapshot !== null && !isStale({ checkedAt: snapshot.checkedAt, staleS: keepsFor(source) / 1000 }, now, true);

/** How fresh the source's data is, and what screens do about it. */
export function freshness(source: DataSourceView, snapshot: SnapshotView | null, now: number): string {
  const failing = source.lastError ? pollErrorWords(source.lastError) : undefined;
  if (!snapshot)
    return failing
      ? `The first check failed: ${failing}. Screens show the fallback values until it works.`
      : 'Waiting for the first check, within a minute. Until then screens show the fallback values.';
  const since = now - Date.parse(snapshot.checkedAt);
  if (!isFresh(source, snapshot, now)) return `Not confirmed for ${ago(since)}: screens show the fallback values.`;
  const when = since < 60_000 ? 'Checked just now.' : `Checked ${ago(since)} ago.`;
  if (!failing) return when;
  const keeps = keepsFor(source) === Number.POSITIVE_INFINITY ? 'until the next good push' : `for ${keepsForWords(source)}, then show the fallback values`;
  return `${when} The last check failed: ${failing}. Screens keep this data ${keeps}.`;
}

/** WMO weather codes, as Open-Meteo sends them, in words. */
const WMO: [number[], string][] = [
  [[0], 'clear'],
  [[1], 'mainly clear'],
  [[2], 'partly cloudy'],
  [[3], 'overcast'],
  [[45, 48], 'fog'],
  [[51, 53, 55, 56, 57], 'drizzle'],
  [[61, 63, 65, 66, 67], 'rain'],
  [[71, 73, 75, 77], 'snow'],
  [[80, 81, 82], 'rain showers'],
  [[85, 86], 'snow showers'],
  [[95, 96, 99], 'thunderstorm'],
];
export const weatherWords = (code: unknown) => WMO.find(([codes]) => typeof code === 'number' && codes.includes(code))?.[1];

/** The live value at a binding's path in the snapshot. */
export const liveValue = (snapshot: SnapshotView | null, path: string): unknown => (snapshot ? readPath(snapshot.data, path) : undefined);

/** Why a poll failed, from the poller's category (apps/api `PollError`), or why a push was refused (#724), in words. */
function pollErrorWords(code: string): string {
  switch (code) {
    case 'timeout':
      return 'the feed took too long to answer';
    case 'http-status':
      return 'the feed answered with an error';
    case 'dns':
    case 'network':
      return 'the feed could not be reached';
    case 'private-address':
    case 'blocked-address':
    case 'ip-literal':
      return 'the feed is on a private address';
    case 'too-large':
      return 'the feed is larger than a screen may hold';
    case 'doctype':
    case 'malformed':
    case 'unknown-format':
      return 'the feed is not one SignForge can read';
    case 'unfit':
      return 'its data does not fit the spots that use it';
    case 'missing-column':
      return 'the file no longer has a column a spot uses';
    case 'not-a-table':
      return 'the JSON is not a list of objects at that path';
    case 'sheet-not-published':
      return 'the Google Sheet is no longer published to the web';
    case 'signature':
      return "a push's signature did not match the source's signing secret";
    case 'clock':
      return "a push's SignForge-Timestamp was missing, or more than 5 minutes behind the time or 30 s ahead of it";
    case 'content-type':
      return 'a push was not marked application/json';
    case 'rate-limited':
      return 'the system pushed more than 60 times a minute';
    default:
      return `the check failed (${code})`;
  }
}

/**
 * The first rows of a live list by their `title`: a `NewsFeed` item's headline, a `CalendarFeed`
 * event's name. Read by name: the poller stores snapshots with sorted keys, so a row's first text
 * is its date or its source.
 */
export function rowTitles(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 3).flatMap((row: unknown) => {
    const title = readPath(row, 'title');
    return typeof title === 'string' && title ? [title] : [];
  });
}
