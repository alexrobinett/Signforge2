/**
 * Open-Meteo weather sources: the forecast a place and units make, the one the CMS's spot editor makes for a place
 * picked with `find_places` (`weatherSource` in apps/cms), and the place sources a publish makes for screens showing
 * "Each screen's place" (#241). Both build their URL here, so a screen's own place is asked for exactly as the editor
 * would have asked for it.
 */
import type { LiveSourceDef, WEATHER_UNITS } from '@signforge/contract';

/** The units a forecast is fetched in, as a weather template's unit fields write them. */
export interface WeatherUnits {
  temperature: (typeof WEATHER_UNITS.temperature)[number];
  wind: (typeof WEATHER_UNITS.wind)[number];
}

/** Where one screen is (#241): a place picked from `find_places`, with the time zone it gave. */
export interface ScreenPlace {
  name: string;
  latitude: number;
  longitude: number;
  timezone: string;
}

export const TEMPERATURE_PARAM = { '°F': 'fahrenheit', '°C': 'celsius' } as const;
export const WIND_PARAM = { mph: 'mph', 'km/h': 'kmh' } as const;

/**
 * What every weather source asks Open-Meteo for: the variables and days the base templates' live paths read, Weather's
 * and Info frame's (each one's template.json under templates/). A source for a place and units then serves them all (#345).
 */
const BASE_WEATHER = {
  current: ['is_day', 'relative_humidity_2m', 'temperature_2m', 'weather_code', 'wind_speed_10m'],
  daily: ['sunrise', 'sunset', 'temperature_2m_max', 'temperature_2m_min', 'weather_code'],
  days: 4,
};

/** The ids the spot editor's weather sources have: the place's geocoder id, the units and a hash of the variables. */
const WEATHER_SOURCE_ID = /^weather-\d+-([cf])-(mph|kmh)-([0-9a-f]{6})$/;

/**
 * Whether the CMS's spot editor made this source from a place and units (apps/cms/test/registry/editor-sources.test.ts
 * holds the editor to it). The editor deletes one when a save stops binding it, but not while a published version still
 * does; a publish deletes it once nothing binds it (packages/tools `publish.ts`). A feed or calendar added by its address is a person's
 * to delete.
 */
export const madeBySpotEditor = (dataSourceId: string) => WEATHER_SOURCE_ID.test(dataSourceId);

/** What every place source's id starts with, and no other source's may (#241). */
export const PLACE_SOURCE_PREFIX = 'wxp-';

/** The place sources a screen manifest reads, by id. */
export const placeSourcesOf = (m: { dataSources: Record<string, unknown> }) => Object.keys(m.dataSources).filter((id) => id.startsWith(PLACE_SOURCE_PREFIX));

/** The units a spot editor's weather source is fetched in, read from its id; undefined for any other source. */
export function unitsOfSource(dataSourceId: string): WeatherUnits | undefined {
  const m = WEATHER_SOURCE_ID.exec(dataSourceId);
  if (!m) return undefined;
  return { temperature: m[1] === 'c' ? '°C' : '°F', wind: m[2] === 'kmh' ? 'km/h' : 'mph' };
}

export async function shortHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 3)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The variables and days a forecast asks for: the base templates' (`BASE_WEATHER`) and any other the template's live
 * paths read (`current.x`, `daily.x.N`), sorted, so every spot for the same place and units shares one source whichever
 * base template it is (#345), and only a template reading more gets its own. `key` names them, for an id.
 */
export async function forecastVariables(live: LiveSourceDef) {
  const current = new Set<string>(BASE_WEATHER.current);
  const daily = new Set<string>(BASE_WEATHER.daily);
  let days = BASE_WEATHER.days;
  for (const path of Object.values(live.fields)) {
    const [block, variable, index] = path.split('.');
    if (!variable) continue;
    // Open-Meteo always includes `current.time` and `daily.time` and rejects `time` in the query list.
    if (block === 'current' && variable !== 'time') current.add(variable);
    if (block === 'daily') {
      if (variable !== 'time') daily.add(variable);
      days = Math.max(days, Number(index ?? 0) + 1);
    }
  }
  const variables = { current: [...current].sort().join(','), daily: [...daily].sort().join(','), days };
  return { ...variables, key: await shortHash(`current=${variables.current}&daily=${variables.daily}&days=${days}`) };
}

/**
 * The forecast URL for a point in these units. `timezone` is the place's, or `auto` for the point's own, by which
 * daily values are for days there. `timeformat=unixtime` makes times numbers, which number fields take.
 */
export function forecastUrl(
  variables: Awaited<ReturnType<typeof forecastVariables>>,
  point: { latitude: number; longitude: number; timezone: string },
  units: WeatherUnits,
): string {
  const params = new URLSearchParams({
    latitude: String(point.latitude),
    longitude: String(point.longitude),
    current: variables.current,
    daily: variables.daily,
    forecast_days: String(variables.days),
    temperature_unit: TEMPERATURE_PARAM[units.temperature],
    wind_speed_unit: WIND_PARAM[units.wind],
    timezone: point.timezone,
    timeformat: 'unixtime',
  });
  return `https://api.open-meteo.com/v1/forecast?${params.toString().replaceAll('%2C', ',')}`;
}

/**
 * Screens whose places round to the same point share one forecast: a tenth of a degree, 11 km north to south, about
 * the grid of Open-Meteo's global models (9 to 13 km), so screens across one city get one poll per forecast setting and the same weather.
 */
const PLACE_GRID = 10;
const onGrid = (degrees: number) => Math.round(degrees * PLACE_GRID);

/**
 * The place source that stands in for `base` on a screen at `place` (#241): the forecast the spot editor would make for
 * that place, in `base`'s units and the template's variables, at the rounded point and in that point's own time zone.
 * Its id names nothing but those, so every screen and spot at that point, whichever source it falls back to, shares it.
 * Undefined when `base` is not a spot editor's weather source, which only "this place" can show.
 */
export async function placeSource(live: LiveSourceDef, base: { id: string; refreshS: number }, place: ScreenPlace) {
  const units = unitsOfSource(base.id);
  if (!units) return undefined;
  const variables = await forecastVariables(live);
  const [lat, lon] = [onGrid(place.latitude), onGrid(place.longitude)];
  const point = `${lat < 0 ? 's' : 'n'}${Math.abs(lat)}${lon < 0 ? 'w' : 'e'}${Math.abs(lon)}`;
  const t = units.temperature === '°C' ? 'c' : 'f';
  return {
    id: `${PLACE_SOURCE_PREFIX}${t}-${WIND_PARAM[units.wind]}-${variables.key}-${base.refreshS}-${point}`,
    name: `Weather, ${place.name}`.slice(0, 100),
    url: forecastUrl(variables, { latitude: lat / PLACE_GRID, longitude: lon / PLACE_GRID, timezone: 'auto' }, units),
    refreshS: base.refreshS,
  };
}
