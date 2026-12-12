/**
 * Runtime checks for every shape a screen or a tool receives. Each validator takes any JSON value
 * and returns a list of problems, empty when the value is valid. None of them throws, whatever the
 * input: they are fed random JSON in `validate.test.ts`.
 *
 * A problem is one sentence that names where it is: `spot "promo": field "price" must be at most 100`.
 * Keys are quoted; a value from the input is shown through `show`, never interpolated raw, because
 * an object with a `toString` key that is not a function throws when turned into a string.
 *
 * Lookups by a key taken from the input go through `own`: `fields["constructor"]` is a function on
 * every plain object, and must not count as a field.
 */
import {
  BINDING_PATH,
  BRAND_COLORS,
  BRAND_SHAPES,
  brandColourWarnings,
  FORBIDDEN_CSS,
  FORBIDDEN_TEMPLATE_CODE,
  ID_PATTERN,
  LIVE_SOURCES,
  MAX_IDENTIFY_SECONDS,
  MAX_SNAPSHOT_BYTES,
  SNAPSHOT_STALE_MS,
  FAILED_RELEASE_REASONS,
  MAX_RELEASE_BYTES,
  MAX_RELEASE_FILES,
  MAX_RELEASE_MANIFEST_BYTES,
  MAX_RELEASE_PATH_LENGTH,
  PLAYER_RELEASE_FORMAT,
  RELEASE_PATH_SEGMENT,
  RELEASE_SIGNATURE,
  RESERVED_RELEASE_PATH,
  PLAYER_CHANNELS,
  MAX_SYNC_BLOBS,
  MAX_SYNC_PLAY_COUNTS,
  MAX_SYNC_RESPONSE_BLOBS,
  PREVIEW_PROTOCOL,
  SCREEN_KINDS,
  SUPERVISOR_SERVER_SOURCES,
  DEVICE_API_BASE,
  HANDOFF_KEY,
  HANDOFF_SIGNATURE,
  PAIR_VOUCH_VALUE,
  SERVER_HOST,
  SERVER_NAME_LENGTH,
  PAIRING_CODE_ALPHABET,
  PAIRING_CODE_LENGTH,
  RELEASE_PUBLIC_KEY,
  MAX_IMAGE_BOX,
  MAX_URL_BYTES,
  SUPPORTED_MANIFEST_SCHEMAS,
  TABLE_ROWS_PATH,
  TEMPLATE_BUDGET,
  TEMPLATE_CHECKS,
  templateKey,
  WEATHER_UNITS,
  type BrandKit,
  type DisplayHours,
  type DisplayOutput,
  type SyncResponse,
  type SyncRequest,
  type FailedPlayerRelease,
  type PlayerReleaseManifest,
  type PlayerReleaseFile,
  type PlayerReleaseOffer,
  type PlayerChannel,
  type SupervisorAliveResponse,
  type Sha256,
  type ServerSocketMessage,
  type ScreenKind,
  type PlayCount,
  type PairStartResponse,
  type PairStartRequest,
  type PairPollRequest,
  type PairPollResponse,
  type PairHandoffRequest,
  type PairHandoffResponse,
  type PairVouchRequest,
  type PairVouchResponse,
  type PairStatusRequest,
  type PairStatusResponse,
  type ServerIdentity,
  type SupervisorServer,
  type SupervisorCredential,
  type DisplayStatus,
  type DisplayOverride,
  type DeviceSocketMessage,
  type DeviceCommand,
  type DataSnapshot,
  type Capability,
  type FieldDef,
  type ListItemFieldDef,
  type LiveData,
  type PreviewHostMessage,
  type TemplateBuildResult,
  type TemplateFit,
  type TemplateRuntimeReport,
  type Orientation,
  type Playlist,
  type ScheduleEntry,
  type Spot,
  type TargetLevel,
  type NewsImage,
  type ScalarFieldDef,
  type ScreenManifest,
  type TableFeed,
  type TableMapping,
  type TemplateCheckReport,
  type TemplateManifest,
} from './shapes.ts';
import { playsProtocol, playsSchema, THIS_PLAYER } from './playable.ts';
import {
  accepted,
  assertSame,
  custom,
  type Infer,
  is,
  listOf,
  literal,
  object,
  optional,
  record,
  refused,
  said,
  type Same,
  type Shape,
  variant,
  within,
} from './shape.ts';
import { bundleScripts } from './scripts.ts';

// ------------------------------------------------------------------ helpers

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** `o[k]` when `o` is an object that has `k` as its own key; otherwise undefined. */
const own = (o: unknown, k: unknown): unknown => (isObj(o) && typeof k === 'string' && Object.hasOwn(o, k) ? o[k] : undefined);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isText = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const isIdValue = (v: unknown): v is string => typeof v === 'string' && ID_PATTERN.test(v);
/** A lowercase hex SHA-256 hash: manifest ids, file hashes and feed image hashes. */
const isSha256 = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const isManifestId = isSha256;
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
// Array.from reads a hole as undefined, which `every` would skip: JSON has none, but a value passed in by hand may.
const wholeNumbers = (v: unknown): v is number[] => Array.isArray(v) && Array.from(v).every((n) => Number.isSafeInteger(n));
const versions: (v: unknown) => v is readonly number[] = wholeNumbers;
/** Whether `v` is a `NewsImage` (`{ file, thumb }`, both lowercase hex SHA-256 hashes). */
export const isNewsImage = (v: unknown): v is NewsImage => isObj(v) && isSha256(v.file) && isSha256(v.thumb);
/** A snapshot's stale age: whole seconds from a minute to SNAPSHOT_STALE_MS. */
const isStaleS = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= MIN_REFRESH_S && (v as number) * 1000 <= SNAPSHOT_STALE_MS;
/** An ISO 8601 date and time, such as `2026-11-17T13:00:00Z`. */
const isInstant = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) && !Number.isNaN(Date.parse(v));

/** A value from the input, safe to put in a message: never throws, never long. */
export function show(v: unknown): string {
  let s: string | undefined;
  if (typeof v === 'string') s = v;
  else {
    try {
      s = JSON.stringify(v);
    } catch {
      s = undefined;
    }
  }
  s ??= typeof v;
  return s.length > 60 ? `${s.slice(0, 57)}...` : s;
}

/** The problems `shape` finds in `v`: none when it reads. */
const problemsOf = <T>(shape: Shape<T>, v: unknown): string[] => {
  const r = shape.read(v);
  return r.ok ? [] : r.problems;
};

/** `rules`, in the words and order they always had, and then `shape`, which gives back only the declared keys (#156). */
const checked = <T>(rules: (v: unknown) => string[], shape: Shape<T>): Shape<T> =>
  custom((v) => {
    const problems = rules(v);
    return problems.length ? refused(problems) : shape.read(v);
  });

const text = (what: string) => is(isStr, `${what} must be text`);
const number = (what: string) => is(isNum, `${what} must be a number`);
const textMap = (what: string) => record(text('it'), (k) => `${what} "${k}"`, `${what}s must map names to text`);
const texts = (what: string) => is((v): v is string[] => Array.isArray(v) && Array.from(v).every(isStr), `${what} must be a list of text`);
const oneOf = <const L extends readonly string[]>(values: L, problem: string) => is((v): v is L[number] => values.some((x) => x === v), problem);

const prefix = (where: string, problems: string[]) => problems.map((p) => `${where}: ${p}`);
/** Check each item of a list; problems are prefixed with the 1-based position. */
const list = (where: string, v: unknown, check: (item: unknown) => string[]): string[] =>
  Array.isArray(v) ? v.flatMap((item, i) => prefix(`${where} ${i + 1}`, check(item))) : [`${where} must be a list`];

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Whether `tz` is an IANA time zone this runtime knows. */
export function validTimezone(tz: unknown): boolean {
  if (!isText(tz)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Whether `locale` is one BCP 47 language tag. */
export function validLocale(locale: unknown): boolean {
  if (!isText(locale)) return false;
  try {
    return Intl.getCanonicalLocales(locale).length === 1;
  } catch {
    return false;
  }
}

/** A URL spot shows a page from the internet: never a relative, local or script URL. */
export function safeUrl(url: unknown): boolean {
  try {
    return typeof url === 'string' && new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

// ----------------------------------------------------------- template fields

/**
 * Characters as a reader sees them (grapheme clusters), for `maxMarks`: marks are counted per character, not per run, as a
 * joiner between runs of them would hide a stack in one character (review of #448). In Node, browsers and Workers alike.
 */
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const SCALAR_TYPES = ['text', 'number', 'boolean', 'color', 'select', 'url', 'date', 'datetime'] as const;

/** How a `date` and a `datetime` are written, and how a message names them. */
const CALENDAR = {
  date: { form: /^\d{4}-\d{2}-\d{2}$/, what: 'a date (YYYY-MM-DD)' },
  datetime: { form: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, what: 'a date and time (YYYY-MM-DDTHH:mm)' },
} as const;

/**
 * What a `date` or `datetime` value must be, when `v` is not one; undefined when it is. It exists
 * on the calendar (no 30 February, no 24:00) and falls in 1900 or later: typing "26" into a
 * picker's year gives 0026, which no spot means.
 */
function calendarProblem(type: keyof typeof CALENDAR, v: string): string | undefined {
  if (!CALENDAR[type].form.test(v)) return CALENDAR[type].what;
  // Read as UTC only to check the fields: a date that rolls over (31 April is 1 May) comes back different.
  const t = new Date(`${type === 'date' ? `${v}T00:00` : v}Z`);
  if (Number.isNaN(t.getTime()) || !t.toISOString().startsWith(v)) return CALENDAR[type].what;
  return v < '1900' ? 'in 1900 or later' : undefined;
}

/** Whether `v` sits on the step grid, counted from `min` (or 0), allowing for float rounding. */
function onStep(v: number, step: number, base: number): boolean {
  const q = (v - base) / step;
  return Math.abs(q - Math.round(q)) <= 1e-9 * Math.max(1, Math.abs(q));
}

/** Why a value does not fit a scalar field; undefined if it does. `def` is already known valid. */
function scalarProblem(name: string, def: ScalarFieldDef, v: unknown): string | undefined {
  switch (def.type) {
    case 'text':
      if (!isStr(v)) return `field "${name}" must be text`;
      if (def.maxLength && v.length > def.maxLength) return `field "${name}" is longer than ${def.maxLength}`;
      if (def.maxMarks && [...GRAPHEMES.segment(v)].some(({ segment }) => (segment.match(/\p{M}/gu)?.length ?? 0) > (def.maxMarks ?? 0)))
        return `field "${name}" stacks more than ${def.maxMarks} accents or marks on one character`;
      return undefined;
    case 'number':
      if (!isNum(v)) return `field "${name}" must be a number`;
      if (def.min !== undefined && v < def.min) return `field "${name}" must be at least ${def.min}`;
      if (def.max !== undefined && v > def.max) return `field "${name}" must be at most ${def.max}`;
      if (def.step !== undefined && !onStep(v, def.step, def.min ?? 0))
        return `field "${name}" must be a multiple of ${def.step}${def.min ? ` from ${def.min}` : ''}`;
      return undefined;
    case 'boolean':
      return typeof v === 'boolean' ? undefined : `field "${name}" must be true or false`;
    case 'color':
      return isStr(v) ? undefined : `field "${name}" must be a colour`;
    case 'select':
      return isStr(v) && def.options.includes(v) ? undefined : `field "${name}" must be one of ${def.options.join(', ')}`;
    case 'url': {
      if (!isStr(v)) return `field "${name}" must be an https address`;
      // A lone surrogate has no UTF-8 form: no QR code can carry it. In a `u` pattern a pair is one code point, so only lone ones match.
      if (/\p{Surrogate}/u.test(v)) return `field "${name}" must be well-formed text`;
      // The URL parser ignores space around an address, but the value is stored and drawn as typed: a QR code would carry it.
      if (v !== v.trim()) return `field "${name}" must not start or end with a space`;
      if (v !== '' && !safeUrl(v)) return `field "${name}" must be an https address`;
      const bytes = new TextEncoder().encode(v).length;
      if (bytes > MAX_URL_BYTES) return `field "${name}" is longer than ${MAX_URL_BYTES} bytes`;
      if (def.maxLength && v.length > def.maxLength) return `field "${name}" is longer than ${def.maxLength}`;
      if (def.maxBytes && bytes > def.maxBytes)
        return `field "${name}" is longer than ${def.maxBytes} bytes, the most its QR code holds. Some characters use more than one byte`;
      return undefined;
    }
    case 'date':
    case 'datetime': {
      if (!isStr(v)) return `field "${name}" must be ${CALENDAR[def.type].what}`;
      // What a picker holds until a day is picked: a draft may keep it, a screen never gets it.
      if (v === '') return `field "${name}" has no ${def.type === 'date' ? 'date' : 'date and time'} yet`;
      const e = calendarProblem(def.type, v);
      if (e) return `field "${name}" must be ${e}`;
      // Both forms are fixed-width, so text order is time order.
      const [on, shown] = def.type === 'date' ? ['on', (s: string) => s] : ['at', (s: string) => s.replace('T', ' ')];
      if (def.min !== undefined && v < def.min) return `field "${name}" must be ${on} or after ${shown(def.min)}`;
      if (def.max !== undefined && v > def.max) return `field "${name}" must be ${on} or before ${shown(def.max)}`;
      return undefined;
    }
  }
}

const isBoxSide = (v: unknown) => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= MAX_IMAGE_BOX;

/** What is wrong with one field definition. List items may hold scalars or an optional image (`NewsImage`). */
function fieldDefProblems(name: string, def: unknown, inList = false): string[] {
  const where = `field "${name}"`;
  if (!isObj(def)) return [`${where} is not a field definition`];
  const out: string[] = [];
  if (!isText(def.label)) out.push(`${where} needs a label`);
  const has = (k: string) => Object.hasOwn(def, k) && def[k] !== undefined;
  const optional = (k: string, ok: (v: unknown) => boolean, what: string) => {
    if (has(k) && !ok(def[k])) out.push(`${where}: ${k} must be ${what}`);
  };
  switch (def.type) {
    case 'text':
      optional('maxLength', (v) => Number.isSafeInteger(v) && (v as number) > 0, 'a whole number above 0');
      optional('maxMarks', (v) => Number.isSafeInteger(v) && (v as number) > 0, 'a whole number above 0');
      optional('cut', isBool, 'true or false');
      // Only a table's rows are cut: a person's typed text that is too long is refused, so they see it.
      if (def.cut === true && !inList) out.push(`${where}: cut is for a list row's text`);
      else if (def.cut === true && !has('maxLength')) out.push(`${where}: cut needs a maxLength to cut to`);
      break;
    case 'url':
      optional('maxLength', (v) => Number.isSafeInteger(v) && (v as number) > 0, 'a whole number above 0');
      optional('maxBytes', (v) => Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= MAX_URL_BYTES, `a whole number from 1 to ${MAX_URL_BYTES}`);
      break;
    case 'number':
      optional('min', isNum, 'a number');
      optional('max', isNum, 'a number');
      optional('step', (v) => isNum(v) && v > 0, 'a number above 0');
      if (isNum(def.min) && isNum(def.max) && def.min > def.max) out.push(`${where}: min must not be above max`);
      break;
    case 'boolean':
    case 'color':
      break;
    case 'date':
    case 'datetime': {
      const type = def.type;
      const problem = (v: unknown) => (isStr(v) ? calendarProblem(type, v) : CALENDAR[type].what);
      for (const k of ['min', 'max']) {
        const e = has(k) ? problem(def[k]) : undefined;
        if (e) out.push(`${where}: ${k} must be ${e}`);
      }
      if (isStr(def.min) && isStr(def.max) && !problem(def.min) && !problem(def.max) && def.min > def.max) out.push(`${where}: min must not be after max`);
      break;
    }
    case 'select':
      if (!Array.isArray(def.options) || !def.options.length || !def.options.every(isStr)) out.push(`${where}: options must be a list of text`);
      break;
    case 'image':
      if (!has('portraitBox')) return out;
      // A list row's image is a feed's photo, which has no renditions to choose from.
      if (inList) return [...out, `${where}: a list row's image cannot have a portraitBox`];
      if (!isObj(def.portraitBox) || !['w', 'h'].every((k) => isBoxSide(own(def.portraitBox, k))))
        out.push(`${where}: portraitBox must be { w, h }, each a whole number from 1 to ${MAX_IMAGE_BOX}`);
      return out;
    case 'list':
      if (inList) return [...out, `${where}: a list row cannot hold a list`];
      optional('maxItems', (v) => Number.isSafeInteger(v) && (v as number) > 0, 'a whole number above 0');
      if (!isObj(def.item)) out.push(`${where}: item must map names to fields`);
      else for (const [k, d] of Object.entries(def.item)) out.push(...fieldDefProblems(`${name}.${k}`, d, true));
      if (!out.length && has('default')) out.push(...prefix(`${where} default`, listProblems(name, def as Extract<FieldDef, { type: 'list' }>, def.default)));
      return out;
    default:
      return [`${where}: type must be one of ${[...SCALAR_TYPES, 'image', 'list'].join(', ')}`];
  }
  if (!out.length && has('default')) {
    const e = scalarProblem(name, def as ScalarFieldDef, def.default);
    if (e) out.push(`${where} default: ${e}`);
  }
  return out;
}

/**
 * A list value's problems. Rows a spot stores (its data, a template's default) hold only the item's
 * columns: another key would ride along in the manifest to every screen, unseen by the editor, so it
 * is refused (#264). A live value's rows (`open`) may carry more than the template shows, as a
 * feed's stories do: those keys are not read.
 */
function listProblems(name: string, def: Extract<FieldDef, { type: 'list' }>, v: unknown, open = false): string[] {
  if (!Array.isArray(v)) return [`field "${name}" must be a list`];
  const out: string[] = [];
  if (def.maxItems && v.length > def.maxItems) out.push(`field "${name}" has more than ${def.maxItems} rows`);
  v.forEach((row: unknown, i) => {
    if (!isObj(row)) {
      out.push(`field "${name}" row ${i + 1} must be an object`);
      return;
    }
    if (!open) for (const k of Object.keys(row)) if (!Object.hasOwn(def.item, k)) out.push(`field "${name}" row ${i + 1} has no column "${k}"`);
    for (const [k, d] of Object.entries(def.item)) {
      if (d.type === 'image') {
        const cell = own(row, k);
        if (cell !== undefined && !isNewsImage(cell)) out.push(`field "${name}[${i + 1}].${k}" must be an image hash pair ({ file, thumb })`);
        continue;
      }
      const cell = own(row, k) ?? d.default;
      if (cell === undefined) out.push(`field "${name}" row ${i + 1} is missing "${k}"`);
      else {
        const e = scalarProblem(`${name}[${i + 1}].${k}`, d, cell);
        if (e) out.push(e);
      }
    }
  });
  return out;
}

/** The rules of a template's `template.json` beyond its shape. */
function templateManifestRules(m: unknown): string[] {
  if (!isObj(m)) return ['manifest is not an object'];
  const errors: string[] = [];
  if (!isStr(m.id) || !/^[a-z0-9][a-z0-9-]*$/.test(m.id)) errors.push('id must be lowercase letters, digits and dashes');
  if (!isStr(m.version) || !/^\d+\.\d+\.\d+$/.test(m.version)) errors.push('version must be semver, e.g. 1.0.0');
  if (!isText(m.name)) errors.push('name is required');
  if (m.description !== undefined && !isStr(m.description)) errors.push('description must be text');
  if (!isObj(m.fields)) errors.push('fields is required');
  else for (const [name, def] of Object.entries(m.fields)) errors.push(...fieldDefProblems(name, def));
  const d = m.duration;
  if (!isObj(d) || !isNum(d.minMs) || !isNum(d.defaultMs) || !isNum(d.maxMs) || !(d.minMs > 0) || !(d.minMs <= d.defaultMs) || !(d.defaultMs <= d.maxMs)) {
    errors.push('duration needs 0 < minMs <= defaultMs <= maxMs');
  }
  if (!Array.isArray(m.orientations) || !m.orientations.length || m.orientations.some((o) => o !== 'landscape' && o !== 'portrait')) {
    errors.push('orientations must list landscape and/or portrait');
  } else if (new Set(m.orientations).size !== m.orientations.length) errors.push('orientations must not repeat');
  if (!Array.isArray(m.uses)) errors.push('uses must be an array (it may be empty)');
  else if (m.uses.some((u) => u !== 'canvas' && u !== 'webgl' && u !== 'audio')) errors.push('uses may list only canvas, webgl and audio');
  if (!isText(m.background)) errors.push('background is required');
  if (m.protocol !== undefined && !Number.isSafeInteger(m.protocol)) errors.push('protocol must be a whole number');
  if (m.live !== undefined) errors.push(...prefix('live', liveProblems(m.live, isObj(m.fields) ? m.fields : {})));
  return errors;
}

const label = text('label');
const scalarCases = {
  text: object(
    {
      type: literal('text', ''),
      label,
      default: optional(text('default')),
      maxLength: optional(number('maxLength')),
      maxMarks: optional(number('maxMarks')),
      cut: optional(is(isBool, 'cut must be true or false')),
    },
    '',
  ),
  number: object(
    {
      type: literal('number', ''),
      label,
      default: optional(number('default')),
      min: optional(number('min')),
      max: optional(number('max')),
      step: optional(number('step')),
    },
    '',
  ),
  boolean: object({ type: literal('boolean', ''), label, default: optional(is(isBool, 'default must be true or false')) }, ''),
  color: object({ type: literal('color', ''), label, default: optional(text('default')) }, ''),
  select: object({ type: literal('select', ''), label, options: texts('options'), default: optional(text('default')) }, ''),
  url: object(
    { type: literal('url', ''), label, default: optional(text('default')), maxLength: optional(number('maxLength')), maxBytes: optional(number('maxBytes')) },
    '',
  ),
  date: object({ type: literal('date', ''), label, default: optional(text('default')), min: optional(text('min')), max: optional(text('max')) }, ''),
  datetime: object({ type: literal('datetime', ''), label, default: optional(text('default')), min: optional(text('min')), max: optional(text('max')) }, ''),
};
const FIELD_TYPES = 'type must be text, number, boolean, color, select, url, date, datetime, image or list';
const listItemFieldShape = variant('type', { ...scalarCases, image: object({ type: literal('image', ''), label }, '') }, FIELD_TYPES);
assertSame<Same<Infer<typeof listItemFieldShape>, ListItemFieldDef>>();
const fieldDefShape = variant(
  'type',
  {
    ...scalarCases,
    image: object(
      { type: literal('image', ''), label, portraitBox: optional(object({ w: number('w'), h: number('h') }, 'portraitBox must be an object')) },
      '',
    ),
    list: object(
      {
        type: literal('list', ''),
        label,
        item: record(listItemFieldShape, (k) => `item "${k}"`, 'item must be an object'),
        maxItems: optional(number('maxItems')),
        default: optional(listOf('default row', is(isObj, 'is not an object'))),
      },
      '',
    ),
  },
  FIELD_TYPES,
);
assertSame<Same<Infer<typeof fieldDefShape>, FieldDef>>();

const liveSourceFields = {
  source: oneOf(LIVE_SOURCES, `source must be one of ${LIVE_SOURCES.join(', ')}`),
  fields: textMap('field'),
  place: optional(text('place')),
  units: optional(object({ temperature: optional(text('temperature')), wind: optional(text('wind')) }, 'units must be an object')),
};
const liveSourceShape = object(liveSourceFields, 'must be an object');
const liveSourcesShape = object(
  { sources: record(object({ ...liveSourceFields, label }, 'must be an object'), (k) => `source "${k}"`, 'sources must be an object') },
  'must be an object',
);
/** One source, or several by name: told apart by `sources`, as the rules tell them. */
const liveDataShape = custom<LiveData>((v) => (isObj(v) && Object.hasOwn(v, 'sources') ? liveSourcesShape.read(v) : liveSourceShape.read(v)));

const templateManifestFields = object(
  {
    id: text('id'),
    version: text('version'),
    name: text('name'),
    description: optional(text('description')),
    fields: record(fieldDefShape, (k) => `field "${k}"`, 'fields is required'),
    duration: object({ defaultMs: number('defaultMs'), minMs: number('minMs'), maxMs: number('maxMs') }, 'duration must be an object'),
    orientations: is(
      (v): v is Orientation[] => Array.isArray(v) && Array.from(v).every((o) => o === 'landscape' || o === 'portrait'),
      'orientations must list landscape and/or portrait',
    ),
    uses: is(
      (v): v is Capability[] => Array.isArray(v) && Array.from(v).every((u) => u === 'canvas' || u === 'webgl' || u === 'audio'),
      'uses may list only canvas, webgl and audio',
    ),
    background: text('background'),
    protocol: optional(number('protocol')),
    live: optional(liveDataShape),
  },
  'manifest is not an object',
);
assertSame<Same<Infer<typeof templateManifestFields>, TemplateManifest>>();

/** `template.json`, as a template's manifest is declared (#156). */
export const templateManifestShape = checked(templateManifestRules, templateManifestFields);
/** Check a template's manifest. Returns problems; empty means it is valid. */
export const validateTemplateManifest = (m: unknown): string[] => problemsOf(templateManifestShape, m);

/** What is wrong with a template's `live` declaration, given its fields: one source, or several by name. */
function liveProblems(live: unknown, fields: Obj): string[] {
  if (!isObj(live)) return ['must be an object'];
  const fedBy = (def: unknown) => {
    const f = own(def, 'fields');
    return isObj(f) ? Object.keys(f) : [];
  };
  if (live.sources === undefined) return sourceProblems(live, fields, new Set(fedBy(live)));
  if (live.source !== undefined) return ['takes one source or several sources, not both'];
  if (!isObj(live.sources) || !Object.keys(live.sources).length) return ['sources must name at least one source'];
  const out: string[] = [];
  const fed = new Map<string, string>();
  // Picking a source sets its place and units fields, so two sources naming one would overwrite each other.
  const set = new Map<string, string>();
  for (const [name, def] of Object.entries(live.sources)) {
    if (!isText(own(def, 'label'))) out.push(`sources.${name}: label is required`);
    for (const field of fedBy(def)) {
      const other = fed.get(field);
      if (other === undefined) fed.set(field, name);
      else out.push(`field "${field}" is fed by both "${other}" and "${name}"`);
    }
    const units = own(def, 'units');
    for (const field of new Set([own(def, 'place'), own(units, 'temperature'), own(units, 'wind')].filter(isStr))) {
      const other = set.get(field);
      if (other === undefined) set.set(field, name);
      else out.push(`field "${field}" is the place or units of both "${other}" and "${name}"`);
    }
    if (!isIdValue(name)) out.push(`source name "${name}" must be letters, digits, dashes and underscores`);
  }
  const all = new Set(fed.keys());
  for (const [name, def] of Object.entries(live.sources))
    out.push(...prefix(`sources.${name}`, isObj(def) ? sourceProblems(def, fields, all) : ['must be an object']));
  return out;
}

/** What is wrong with one live source (`LiveSourceDef`), given the template's fields and every field a source feeds. */
function sourceProblems(live: Obj, fields: Obj, fed: ReadonlySet<string>): string[] {
  const out: string[] = [];
  if (!LIVE_SOURCES.some((s) => s === live.source)) out.push(`source must be one of ${LIVE_SOURCES.join(', ')}`);
  const bound = isObj(live.fields) ? live.fields : {};
  if (!isObj(live.fields) || !Object.keys(bound).length) out.push('fields must name at least one field');
  for (const [name, path] of Object.entries(bound)) {
    const type = own(own(fields, name), 'type');
    if (type === undefined) out.push(`field "${name}" is not a field of the template`);
    else if (type === 'image') out.push(`field "${name}" is an image, which cannot take live data`);
    else if (!isStr(path) || !BINDING_PATH.test(path)) out.push(`field "${name}": "${show(path)}" is not a dot path such as current.temperature_2m`);
    else if (live.source === 'table' && (type !== 'list' || path !== TABLE_ROWS_PATH))
      out.push(`field "${name}": a table fills list fields only, at "${TABLE_ROWS_PATH}"`);
  }
  if (live.place === undefined && live.units === undefined) return out;
  if (live.source !== 'open-meteo') return [...out, 'place and units are for open-meteo sources only'];
  // A field the declaration names must be one the source leaves to people, of the kind it says.
  const free = (name: unknown) => isStr(name) && !fed.has(name);
  if (live.place !== undefined && !(free(live.place) && own(own(fields, live.place), 'type') === 'text'))
    out.push(`place "${show(live.place)}" must be a text field the source does not fill`);
  if (live.units === undefined) return out;
  if (!isObj(live.units)) return [...out, 'units must be an object'];
  for (const kind of ['temperature', 'wind'] as const) {
    const name = live.units[kind];
    if (name === undefined) continue;
    const options = own(own(fields, name), 'options');
    const allowed: readonly string[] = WEATHER_UNITS[kind];
    if (!(free(name) && own(own(fields, name), 'type') === 'select' && Array.isArray(options) && options.every((o) => allowed.includes(o))))
      out.push(`units.${kind} "${show(name)}" must be a select field with options from ${allowed.join(', ')}`);
  }
  return out;
}

/** Check one binding's shape. */
const bindingProblem = (name: string, b: unknown): string | undefined =>
  isObj(b) && isIdValue(b.source) && isText(b.path) ? undefined : `binding for "${name}" needs a data source id and a path`;

/** What is wrong with a table binding (`Binding.table`) for the field it fills. `def` is already known valid. */
function tableBindingProblems(name: string, def: FieldDef, path: unknown, t: unknown): string[] {
  const where = `binding for "${name}"`;
  if (def.type !== 'list') return [`${where} maps a table, which fills a list field only, and "${name}" is a ${def.type} field`];
  if (!isObj(t) || !isObj(t.columns)) return [`${where}: table needs columns, mapping item properties to columns`];
  const out: string[] = [];
  if (path !== TABLE_ROWS_PATH) out.push(`${where}: a table binding's path is "${TABLE_ROWS_PATH}"`);
  const props = Object.keys(def.item);
  for (const [prop, column] of Object.entries(t.columns)) {
    if (!Object.hasOwn(def.item, prop)) out.push(`${where}: "${prop}" is not a property of its items (${props.join(', ')})`);
    else if (def.item[prop]!.type === 'image') out.push(`${where}: "${prop}" is an image and cannot be mapped from a table column`);
    else if (!isText(column)) out.push(`${where}: the column for "${prop}" must be a column name`);
  }
  for (const [prop, d] of Object.entries(def.item))
    if (d.type !== 'image' && d.default === undefined && !Object.hasOwn(t.columns, prop)) out.push(`${where} needs a column for "${prop}"`);
  if (t.filter !== undefined && !(isObj(t.filter) && isText(t.filter.column) && isStr(t.filter.equals)))
    out.push(`${where}: filter needs a column and the text it equals`);
  if (t.sort !== undefined && !(isObj(t.sort) && isText(t.sort.column) && (t.sort.descending === undefined || typeof t.sort.descending === 'boolean')))
    out.push(`${where}: sort needs a column, and descending true or false`);
  return out;
}

/**
 * The look kit's toggle for a field (docs/template-spec.md, Toggles): the boolean `show<Name>` that
 * switches it off, its own (`photo`, `showPhoto`) or else its element's, the longest toggle whose
 * name starts the field's at a capital (`qrLabel` and `qrUrl`, `showQr`). Undefined for a field no
 * toggle switches.
 */
export function toggleFor(fields: Obj, name: string): string | undefined {
  const toggle = (stem: string) => {
    const t = `show${stem.charAt(0).toUpperCase()}${stem.slice(1)}`;
    return own(own(fields, t), 'type') === 'boolean' ? t : undefined;
  };
  const self = toggle(name);
  if (self) return self;
  for (let end = name.length - 1; end > 0; end--) {
    const t = /[A-Z]/.test(name.charAt(end)) ? toggle(name.slice(0, end)) : undefined;
    if (t) return t;
  }
  return undefined;
}

/**
 * Whether the spot switched the field off with its toggle (`toggleFor`), a boolean field set (or
 * defaulting) to false (#252): then the template removes the element, so an image there needs no
 * asset and its sample text reaches no screen (#850). A bound toggle may turn on with the next
 * snapshot, so it never counts as off.
 */
export function switchedOff(fields: Obj, data: Obj, bindings: Obj, name: string): boolean {
  const toggle = toggleFor(fields, name);
  if (toggle === undefined || own(bindings, toggle) !== undefined) return false;
  return (own(data, toggle) ?? own(own(fields, toggle), 'default')) === false;
}

/**
 * Check a spot's data against the template's fields. Returns problems; empty means valid. Total
 * over any input; a malformed field definition is reported rather than trusted.
 */
export function validateSpotData(fields: unknown, data: unknown, assets: unknown, bindings: unknown = {}): string[] {
  if (!isObj(fields)) return ['the template has no fields map'];
  const errors: string[] = [];
  if (!isObj(data)) errors.push('data is not an object');
  if (!isObj(assets)) errors.push('assets is not an object');
  if (!isObj(bindings)) errors.push('bindings is not an object');
  if (errors.length) return errors;
  const d = data as Obj,
    a = assets as Obj,
    b = bindings as Obj;

  for (const [name, binding] of Object.entries(b)) {
    const def = own(fields, name);
    if (!def) errors.push(`binding for unknown field "${name}"`);
    else if (own(def, 'type') === 'image') errors.push(`image field "${name}" cannot be bound to live data`);
    const e = bindingProblem(name, binding);
    if (e) errors.push(e);
    const table = own(binding, 'table');
    if (table !== undefined && def && !fieldDefProblems(name, def).length)
      errors.push(...tableBindingProblems(name, def as FieldDef, own(binding, 'path'), table));
  }
  for (const name of Object.keys(fields)) errors.push(...validateSpotField(fields, d, a, b, name));
  for (const name of Object.keys(d)) if (!own(fields, name)) errors.push(`unknown field "${name}"`);
  return errors;
}

/**
 * The problems `validateSpotData` finds with one field's value, checked against all of the spot's
 * fields, data, assets and bindings (an image with its toggle), so an editor can show each by its
 * field and agree with the publish. The bindings' own problems are not in it.
 */
export function validateSpotField(fields: Obj, data: Obj, assets: Obj, bindings: Obj, name: string): string[] {
  const raw = own(fields, name);
  if (fieldDefProblems(name, raw).length) return [`field "${name}" has no valid definition`];
  const def = raw as FieldDef;
  if (def.type === 'image') return isText(own(assets, name)) || switchedOff(fields, data, bindings, name) ? [] : [`image field "${name}" has no asset`];
  const v = own(data, name) ?? ('default' in def ? def.default : undefined);
  // A bound field still needs a static value: it is what shows before the first snapshot arrives.
  if (v === undefined) return [`field "${name}" is missing${own(bindings, name) ? ' (a bound field needs a fallback value)' : ''}`];
  if (def.type === 'list') return listProblems(name, def, v);
  const e = scalarProblem(name, def, v);
  return e ? [e] : [];
}

// ------------------------------------------------------------------ bound values

/**
 * Read a binding's dot path out of a snapshot's data. Numbers index arrays: `daily.max.0`. Only
 * own keys count, so `constructor` or an array's `length` reads as missing. Undefined when any
 * step is missing.
 */
export function readPath(data: unknown, path: string): unknown {
  let v: unknown = data;
  for (const key of path.split('.')) {
    if (Array.isArray(v)) v = /^\d+$/.test(key) ? v[Number(key)] : undefined;
    else v = own(v, key);
    if (v === undefined) return undefined;
  }
  return v;
}

/**
 * Check a live value against the field it is bound to, before it replaces the spot's static
 * value. Returns problems; empty means the value may be shown. A missing value (`undefined` or
 * `null`, as `readPath` gives for a path the snapshot does not have) is a problem: the fallback
 * stays. The player runs this on every bound field it plays; the server runs it when it stores a
 * snapshot (M3-23), so both refuse the same values.
 */
export function validateBoundValue(fields: unknown, name: unknown, value: unknown): string[] {
  const field = typeof name === 'string' ? name : show(name);
  const raw = own(fields, name);
  if (raw === undefined) return [`unknown field "${field}"`];
  if (fieldDefProblems(field, raw).length) return [`field "${field}" has no valid definition`];
  const def = raw as FieldDef;
  if (def.type === 'image') return [`image field "${field}" cannot be bound to live data`];
  if (value === undefined || value === null) return [`field "${field}" has no value at the bound path`];
  if (def.type === 'list') return listProblems(field, def, value, true);
  const e = scalarProblem(field, def, value);
  return e ? [e] : [];
}

/** Check a `TableFeed`: distinct column names, and one text or number cell per column in every row. */
export function validateTableFeed(t: unknown): string[] {
  if (!isObj(t)) return ['table is not an object'];
  if (!Array.isArray(t.columns) || !t.columns.every(isText)) return ['table columns must be a list of names'];
  const errors: string[] = [];
  if (new Set(t.columns).size !== t.columns.length) errors.push('table columns must have distinct names');
  const n = t.columns.length;
  if (!Array.isArray(t.rows)) return [...errors, 'table rows must be a list'];
  const bad = t.rows.findIndex((r: unknown) => !Array.isArray(r) || r.length !== n || !r.every((c) => isStr(c) || isNum(c)));
  if (bad >= 0) errors.push(`table row ${bad + 1} must have ${n} cells of text or numbers`);
  return errors;
}

/** The columns a mapping names (its properties', its filter's, its sort's) that `columns` lacks. */
export function missingColumns(columns: readonly string[], t: TableMapping): string[] {
  const named = [...Object.values(t.columns), ...(t.filter ? [t.filter.column] : []), ...(t.sort ? [t.sort.column] : [])];
  return [...new Set(named.filter((c) => !columns.includes(c)))];
}

/**
 * Text cut to fit `max` characters with an ellipsis, at the end of the last word that fits, and
 * the punctuation that would hang before the ellipsis dropped: "Butter croissant, laminated…".
 * Text that fits, or whose first word alone does not, comes back as it was.
 */
function cutToFit(text: string, max: number): string {
  if (text.length <= max) return text;
  let cut = '';
  // A word ends at a space. The words up to one, less the punctuation at their end, grow with each space.
  for (const { index } of text.matchAll(/\s/gu)) {
    const words = text.slice(0, index).replace(/[\s,;:.\-–—(&]+$/u, '');
    if (words.length >= max) break;
    cut = words;
  }
  return cut ? `${cut}…` : text;
}

const TRUE = new Set(['true', 'yes', 'y', '1']);
const FALSE = new Set(['false', 'no', 'n', '0', '']);

/** A cell as an item property's value, before the property's check; undefined when it does not convert. */
function cellValue(def: ScalarFieldDef, cell: string | number, locale: string): unknown {
  const text = isStr(cell) ? cell.trim() : '';
  if (text === '' && isStr(cell) && def.default !== undefined) return def.default;
  switch (def.type) {
    case 'text':
      // A price: 4.5 is "4.50", 12 is "12".
      return isStr(cell)
        ? text
        : new Intl.NumberFormat(locale, { minimumFractionDigits: Number.isInteger(cell) ? 0 : 2, maximumFractionDigits: 2 }).format(cell);
    case 'color':
    case 'url':
    case 'date':
      return isStr(cell) ? text : undefined;
    case 'datetime':
      // A spreadsheet writes the same wall time with a space, or with seconds.
      return isStr(cell) ? text.replace(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::00)?$/, '$1T$2') : undefined;
    case 'number':
      return isStr(cell) ? (text === '' ? undefined : Number(text)) : cell;
    case 'boolean': {
      const word = String(cell).trim().toLowerCase();
      return TRUE.has(word) ? true : FALSE.has(word) ? false : undefined;
    }
    case 'select':
      return def.options.find((o) => o.toLowerCase() === String(cell).trim().toLowerCase());
  }
}

/**
 * A table's rows as a list field's items, by a `TableMapping` (see it for the rules), with what
 * was wrong: a table that is not a `TableFeed`, lacks a mapped column, or whose rows all fail
 * gives no items; a row that does not fit is left out and named. `def` and the mapping are
 * already known valid.
 */
export function tableItems(
  def: Extract<FieldDef, { type: 'list' }>,
  t: TableMapping,
  feed: unknown,
  locale: string,
): { items?: Record<string, unknown>[]; problems: string[] } {
  const shape = validateTableFeed(feed);
  if (shape.length) return { problems: shape };
  const { columns, rows } = feed as TableFeed;
  const missing = missingColumns(columns, t);
  if (missing.length) return { problems: [`the table has no column ${missing.map((c) => `"${c}"`).join(', ')}`] };
  const at = (column: string) => columns.indexOf(column);
  let kept = rows.map((cells, i) => ({ cells, line: i + 1 }));
  if (t.filter) {
    const col = at(t.filter.column);
    const want = t.filter.equals.trim().toLowerCase();
    kept = kept.filter(({ cells }) => String(cells[col]).trim().toLowerCase() === want);
  }
  if (t.sort) {
    const col = at(t.sort.column);
    const sign = t.sort.descending ? -1 : 1;
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    // Numbers, and text that is one number, come first by value; other text after, by the collator.
    // A date and time compares in its ISO form, so a sheet's "2026-11-27 18:30" sorts by time among
    // "2026-11-27T09:00"s, not by its separator; the cells themselves stay as the file has them.
    const key = (cell: string | number | undefined) =>
      isNum(cell)
        ? cell
        : isStr(cell) && cell.trim() !== '' && isNum(Number(cell))
          ? Number(cell)
          : String(cell)
              .trim()
              .replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})/, '$1T$2');
    kept.sort(({ cells: a }, { cells: b }) => {
      const x = key(a[col]);
      const y = key(b[col]);
      if (isNum(x) && isNum(y)) return sign * (x - y);
      if (isNum(x) || isNum(y)) return sign * (isNum(x) ? -1 : 1);
      return sign * collator.compare(x, y);
    });
  }
  const items: Record<string, unknown>[] = [];
  const problems: string[] = [];
  for (const { cells, line } of kept) {
    if (def.maxItems && items.length === def.maxItems) break;
    const item: Record<string, unknown> = {};
    let problem: string | undefined;
    for (const [prop, d] of Object.entries(def.item)) {
      if (d.type === 'image') continue;
      const column = own(t.columns, prop);
      const cell = isStr(column) ? cells[at(column)] : undefined;
      // A cell that does not convert is checked as written, so the problem names what is wrong with it.
      const read = cell === undefined ? d.default : (cellValue(d, cell, locale) ?? (isStr(cell) ? cell.trim() : cell));
      const v = d.type === 'text' && d.cut && d.maxLength && isStr(read) ? cutToFit(read, d.maxLength) : read;
      problem ??=
        v === undefined || (d.default === undefined && v === '')
          ? `row ${line} has no ${prop}`
          : scalarProblem(prop, d, v)?.replace(`field "${prop}"`, `row ${line}: ${prop}`);
      item[prop] = v;
    }
    if (problem) problems.push(problem);
    else items.push(item);
  }
  // Rows were read and none fit: a file broken by an edit, not an empty menu. Rows filtered away
  // leave no problems, and stay an empty list.
  return items.length || !problems.length ? { items, problems } : { problems };
}

/**
 * A bound field's value in a snapshot's data, if it may replace the spot's static value, and
 * what is wrong: the value at the binding's path (`readPath`) or, for a table binding, the rows it
 * maps (`tableItems`), checked against the field (`validateBoundValue`). The player runs it on
 * every bound field it plays, and the server before it stores or sends a snapshot.
 */
export function boundValue(fields: unknown, name: string, binding: unknown, data: unknown, locale: string): { value?: unknown; problems: string[] } {
  const path = own(binding, 'path');
  const table = own(binding, 'table');
  const def = own(fields, name);
  if (table === undefined || !isObj(def) || fieldDefProblems(name, def).length || tableBindingProblems(name, def as FieldDef, path, table).length) {
    const value = isStr(path) ? readPath(data, path) : undefined;
    const problems = validateBoundValue(fields, name, value);
    return problems.length ? { problems } : { value, problems };
  }
  const { items, problems } = tableItems(def as Extract<FieldDef, { type: 'list' }>, table as TableMapping, data, locale);
  return { ...(items ? { value: items } : {}), problems: prefix(`field "${name}"`, problems) };
}

// --------------------------------------------------------------- display hours

function windowProblems(where: string, w: unknown, required: boolean): string[] {
  if (!isObj(w)) return [`${where}: a window must be an object`];
  const out: string[] = [];
  for (const k of ['from', 'to'] as const) {
    const v = w[k];
    if (v === undefined ? required : !isStr(v) || !TIME.test(v)) out.push(`${where}: ${k} must be HH:MM`);
  }
  if (w.days !== undefined && (!Array.isArray(w.days) || w.days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)))
    out.push(`${where}: days must be 0-6`);
  for (const k of ['startDate', 'endDate'] as const) if (w[k] !== undefined && !(isStr(w[k]) && DATE.test(w[k]))) out.push(`${where}: ${k} must be YYYY-MM-DD`);
  return out;
}

/**
 * What is wrong with one schedule entry, as `validateManifest` checks it, apart from its playlist,
 * which only a manifest lists. Empty if it is valid. The tools check an entry with it before it is
 * stored, so a draft never holds one a screen would refuse.
 */
export function scheduleEntryProblems(e: unknown): string[] {
  if (!isObj(e)) return ['a schedule entry is not an object'];
  const where = `schedule entry "${show(e.id)}"`;
  const out: string[] = [];
  if (!isIdValue(e.id)) out.push(`schedule entry id "${show(e.id)}" is not a valid id`);
  if (!isNum(e.priority)) out.push(`${where}: priority must be a number`);
  if (e.target !== 'org' && e.target !== 'group' && e.target !== 'screen') out.push(`${where}: target must be org, group or screen`);
  out.push(...windowProblems(where, e, false));
  for (const k of ['startsAt', 'endsAt'] as const) if (e[k] !== undefined && !isInstant(e[k])) out.push(`${where}: ${k} must be an ISO 8601 time`);
  if (isInstant(e.startsAt) && isInstant(e.endsAt) && !(Date.parse(e.endsAt) > Date.parse(e.startsAt))) out.push(`${where}: endsAt must be after startsAt`);
  return out;
}

/** The rules of a screen's display hours beyond their shape. */
function displayHoursRules(hours: unknown): string[] {
  if (!isObj(hours)) return ['display hours must be an object'];
  const errors: string[] = [];
  if (!Array.isArray(hours.weekly)) errors.push('display hours have no weekly list');
  else for (const w of hours.weekly) errors.push(...windowProblems('display hours', w, true));
  if (hours.exceptions !== undefined && !Array.isArray(hours.exceptions)) errors.push('display hours exceptions must be a list');
  for (const e of Array.isArray(hours.exceptions) ? (hours.exceptions as unknown[]) : []) {
    const date = own(e, 'date'),
      on = own(e, 'on');
    if (!isStr(date) || !DATE.test(date) || !Array.isArray(on)) {
      errors.push(`display hours exception "${show(date)}" is malformed`);
      continue;
    }
    for (const w of on) {
      const p = windowProblems(`display hours on ${date}`, w, true);
      errors.push(...p);
      const win = w as DisplayHours['weekly'][number];
      if (!p.length && toMinutes(win.to) <= toMinutes(win.from)) errors.push(`display hours on ${date}: ${win.from}-${win.to} must end after it starts`);
    }
  }
  return errors;
}

/** The least `DataSource.refreshS` a manifest may carry. */
export const MIN_REFRESH_S = 60;

// ---------------------------------------------------------------------- brand

/** Every file a brand kit refers to. The kit must already be valid. */
export const brandFiles = (b: BrandKit): string[] => [
  ...[b.fonts.display, b.fonts.body].flatMap((f) => f?.files.map((x) => x.file) ?? []),
  ...(b.logo ? [b.logo.onDark, b.logo.onLight].filter(isText) : []),
];

function fontProblems(where: string, f: unknown): string[] {
  if (!isObj(f)) return [`${where} font must be an object`];
  const errors: string[] = [];
  const [owner, id, more] = isStr(f.id) ? f.id.split('/') : [];
  if (more !== undefined || !(owner === 'base' || isIdValue(owner)) || !isStr(id) || !/^[a-z0-9][a-z0-9-]*$/.test(id))
    errors.push(`${where} font id must be <owner>/<id>`);
  if (!isText(f.family)) errors.push(`${where} font needs a family`);
  if (Array.isArray(f.files) && !f.files.length) errors.push(`${where} font has no files`);
  errors.push(
    ...list(`${where} font file`, f.files, (x) => {
      if (!isObj(x)) return ['is not an object'];
      const out: string[] = [];
      if (!(Number.isSafeInteger(x.weight) && (x.weight as number) >= 1 && (x.weight as number) <= 1000)) out.push('weight must be 1 to 1000');
      if (x.style !== 'normal' && x.style !== 'italic') out.push('style must be normal or italic');
      if (!isText(x.file)) out.push('file must name a file');
      return out;
    }),
  );
  return errors;
}

/** The rules of a brand kit, as the manifest carries it, beyond its shape. Problems are not prefixed; the manifest adds `brand: `. */
function brandKitRules(b: unknown): string[] {
  if (!isObj(b)) return ['brand must be an object'];
  const errors: string[] = [];
  if (!isIdValue(b.id)) errors.push('id is not a valid id');
  if (!isObj(b.colors)) errors.push('colors must be an object');
  else for (const c of BRAND_COLORS) if (!isText(own(b.colors, c))) errors.push(`colour "${c}" must be a CSS colour`);
  if (!(BRAND_SHAPES as readonly unknown[]).includes(b.shape)) errors.push(`shape must be ${BRAND_SHAPES.slice(0, -1).join(', ')} or ${BRAND_SHAPES.at(-1)}`);
  if (!isObj(b.fonts)) errors.push('fonts must be an object');
  else for (const k of ['display', 'body'] as const) if (b.fonts[k] !== undefined) errors.push(...fontProblems(k, b.fonts[k]));
  if (b.logo !== undefined && !(isObj(b.logo) && isText(b.logo.onDark) && (b.logo.onLight === undefined || isText(b.logo.onLight)))) {
    errors.push('logo needs an onDark file, and onLight is a file when present');
  }
  return errors;
}

const brandFontShape = (which: string) =>
  object(
    {
      id: text('id'),
      family: text('family'),
      files: listOf(
        `${which} font file`,
        object({ weight: number('weight'), style: oneOf(['normal', 'italic'], 'style must be normal or italic'), file: text('file') }, 'is not an object'),
      ),
    },
    `${which} font must be an object`,
  );
const colour = (c: string) => text(`colour "${c}"`);
const brandKitFields = object(
  {
    id: text('id'),
    colors: object(
      {
        primary: colour('primary'),
        onPrimary: colour('onPrimary'),
        accent: colour('accent'),
        onAccent: colour('onAccent'),
        background: colour('background'),
        surface: colour('surface'),
        text: colour('text'),
        muted: colour('muted'),
      },
      'colors must be an object',
    ),
    shape: oneOf(BRAND_SHAPES, 'shape must be square, soft or round'),
    fonts: object({ display: optional(brandFontShape('display')), body: optional(brandFontShape('body')) }, 'fonts must be an object'),
    logo: optional(object({ onDark: text('onDark'), onLight: optional(text('onLight')) }, 'logo must be an object')),
  },
  'brand must be an object',
);
assertSame<Same<Infer<typeof brandKitFields>, BrandKit>>();

/** One screen's brand kit, as declared (#156). */
export const brandKitShape = checked(brandKitRules, brandKitFields);
/** Check a brand kit. Returns problems; empty means it is valid. */
export const validateBrandKit = (b: unknown): string[] => problemsOf(brandKitShape, b);

// ------------------------------------------------------------- screen manifest

/**
 * Every file hash a manifest refers to, and the sample of each image a template spot shows: only a
 * template reads one. The manifest must already be valid.
 */
export function requiredFiles(manifest: ScreenManifest): Set<string> {
  const out = new Set<string>();
  if (manifest.brand) brandFiles(manifest.brand).forEach((f) => out.add(f));
  for (const t of Object.values(manifest.templates)) out.add(t.html);
  for (const s of Object.values(manifest.spots)) {
    if (s.kind === 'template') {
      for (const a of Object.values(s.assets)) {
        out.add(a);
        const sample = manifest.files[a]?.sample;
        if (sample) out.add(sample);
      }
    } else if (s.kind === 'image' || s.kind === 'video') out.add(s.file);
  }
  return out;
}

/** The rules a manifest a player plays must meet, beyond its shape: in the order and words they always had. */
function manifestRules(m: unknown): string[] {
  if (!isObj(m)) return ['manifest is not an object'];
  const errors: string[] = [];
  if (!playsSchema(THIS_PLAYER, m.schema))
    errors.push(`manifest schema ${show(m.schema)} is not one this player can play (${SUPPORTED_MANIFEST_SCHEMAS.join(', ')})`);
  if (!isText(m.id)) errors.push('id is missing');
  if (!isInstant(m.generatedAt)) errors.push('generatedAt must be an ISO 8601 time');

  const screen = m.screen;
  if (!isObj(screen)) errors.push('screen is missing');
  else {
    if (!isIdValue(screen.id)) errors.push(`screen id "${show(screen.id)}" is not a valid id`);
    if (!isStr(screen.name)) errors.push('screen.name is missing');
    if (screen.timezone === undefined || screen.timezone === '') errors.push('screen.timezone is missing');
    else if (!validTimezone(screen.timezone)) errors.push(`screen.timezone "${show(screen.timezone)}" is not a time zone`);
    if (screen.locale !== undefined && !validLocale(screen.locale)) errors.push(`screen.locale "${show(screen.locale)}" is not a locale`);
    if (screen.orientation !== 'landscape' && screen.orientation !== 'portrait') errors.push('screen.orientation must be landscape or portrait');
    if (screen.displayHours !== undefined) errors.push(...displayHoursProblems(screen.displayHours));
  }

  const { files, templates, spots, playlists, dataSources, schedule } = m;
  if (!isObj(files) || !isObj(spots) || !isObj(playlists) || !isObj(templates) || !Array.isArray(schedule) || !isObj(dataSources))
    return [...errors, 'manifest is incomplete'];
  if (!own(playlists, m.defaultPlaylist)) errors.push('defaultPlaylist does not exist');

  for (const [sha, f] of Object.entries(files)) {
    if (!isCount(own(f, 'size')) || !isText(own(f, 'type'))) errors.push(`file ${sha.slice(0, 12)} needs a size and a type`);
    const sample = own(f, 'sample');
    if (sample !== undefined && own(own(files, sample), 'type') !== 'image/png') errors.push(`file ${sha.slice(0, 12)}'s sample must be a PNG listed in files`);
  }

  const referenced = new Set<string>();
  const ref = (where: string, sha: unknown) => {
    if (isText(sha)) referenced.add(sha);
    else errors.push(`${where} must name a file`);
  };

  for (const [key, t] of Object.entries(templates)) {
    const manifest = own(t, 'manifest');
    if (!isObj(manifest)) {
      errors.push(`template "${key}" has no manifest`);
      continue;
    }
    ref(`template "${key}" html`, own(t, 'html'));
    const problems = validateTemplateManifest(manifest);
    errors.push(...prefix(`template "${key}"`, problems));
    if (isStr(manifest.id) && isStr(manifest.version)) {
      const owner = key.split('/')[0] ?? '';
      if (!(owner === 'base' || isIdValue(owner)) || key !== templateKey({ id: manifest.id, version: manifest.version }, owner)) {
        errors.push(`template key "${key}" must be <owner>/${manifest.id}@${manifest.version}`);
      }
    }
  }

  for (const [key, spot] of Object.entries(spots)) {
    const where = `spot "${key}"`;
    if (!isObj(spot)) {
      errors.push(`${where} is not an object`);
      continue;
    }
    if (spot.id !== key) errors.push(`${where} is listed under a different id ("${show(spot.id)}")`);
    if (!isIdValue(key)) errors.push(`spot id "${key}" is not a valid id`);
    if (!isStr(spot.name)) errors.push(`${where} has no name`);
    if (!isNum(spot.durationMs) || !(spot.durationMs > 0)) errors.push(`${where} has no duration`);
    switch (spot.kind) {
      case 'template': {
        const t = own(own(templates, spot.template), 'manifest');
        if (!t) {
          errors.push(`${where} uses unknown template ${show(spot.template)}`);
          break;
        }
        if (isObj(spot.assets)) for (const [field, sha] of Object.entries(spot.assets)) ref(`${where} asset "${field}"`, sha);
        const bindings = spot.bindings ?? {};
        if (isObj(bindings)) {
          for (const b of Object.values(bindings)) {
            const source = own(b, 'source');
            if (isStr(source) && !own(dataSources, source)) errors.push(`${where} binds to unknown data source "${source}"`);
          }
        }
        const fields = own(t, 'fields');
        if (isObj(fields)) errors.push(...prefix(where, validateSpotData(fields, spot.data, spot.assets, bindings)));
        const d = own(t, 'duration');
        const minMs = own(d, 'minMs'),
          maxMs = own(d, 'maxMs');
        if (isNum(spot.durationMs) && isNum(minMs) && isNum(maxMs) && (spot.durationMs < minMs || spot.durationMs > maxMs)) {
          errors.push(`${where}: duration ${spot.durationMs} ms is outside the template's range ${minMs} to ${maxMs}`);
        }
        break;
      }
      case 'image':
      case 'video':
        ref(`${where} file`, spot.file);
        if (spot.fit !== 'cover' && spot.fit !== 'contain') errors.push(`${where}: fit must be cover or contain`);
        break;
      case 'url':
        if (!safeUrl(spot.url)) errors.push(`${where} needs an absolute https URL`);
        break;
      default:
        errors.push(`${where}: kind must be template, image, video or url`);
    }
  }

  if (m.brand !== undefined) {
    errors.push(...prefix('brand', validateBrandKit(m.brand)));
    // Read leniently, so a brand file that is not listed is reported even when the kit has other problems.
    const fonts = [own(own(m.brand, 'fonts'), 'display'), own(own(m.brand, 'fonts'), 'body')].flatMap((f) => {
      const files = own(f, 'files');
      return Array.isArray(files) ? files.map((x) => own(x, 'file')) : [];
    });
    const logo = own(m.brand, 'logo');
    for (const sha of [...fonts, own(logo, 'onDark'), own(logo, 'onLight')]) if (isText(sha)) referenced.add(sha);
  }

  for (const sha of referenced) if (!own(files, sha)) errors.push(`file ${sha.slice(0, 12)} is referenced but not listed`);

  for (const e of schedule as unknown[]) {
    errors.push(...scheduleEntryProblems(e));
    if (isObj(e) && !own(playlists, e.playlist)) errors.push(`schedule entry "${show(e.id)}" plays unknown playlist "${show(e.playlist)}"`);
  }

  for (const [key, p] of Object.entries(playlists)) {
    if (!isObj(p)) {
      errors.push(`playlist "${key}" is not an object`);
      continue;
    }
    if (p.id !== key) errors.push(`playlist "${key}" is listed under a different id ("${show(p.id)}")`);
    if (!isIdValue(key)) errors.push(`playlist id "${key}" is not a valid id`);
    const tr = p.transition;
    const okMs = (ms: unknown) => isNum(ms) && ms >= 1 && ms <= 10_000;
    if (!isObj(tr) || !(tr.type === 'cut' || ((tr.type === 'fade' || tr.type === 'crossfade') && okMs(tr.ms)))) {
      errors.push(`playlist "${key}": transition must be cut, fade or crossfade with ms between 1 and 10000`);
    }
    if (!Array.isArray(p.items)) {
      errors.push(`playlist "${key}" has no items list`);
      continue;
    }
    for (const item of p.items as unknown[]) {
      const s = own(item, 'spot');
      if (!own(spots, s)) errors.push(`playlist "${key}" lists unknown spot "${show(s)}"`);
    }
  }

  for (const [key, d] of Object.entries(dataSources)) {
    if (own(d, 'id') !== key) errors.push(`data source "${key}" is listed under a different id ("${show(own(d, 'id'))}")`);
    if (!isIdValue(key)) errors.push(`data source id "${key}" is not a valid id`);
    const r = own(d, 'refreshS');
    if (!(Number.isSafeInteger(r) && (r as number) >= MIN_REFRESH_S))
      errors.push(`data source "${key}": refreshS must be whole seconds, at least ${MIN_REFRESH_S}`);
  }
  return errors;
}

const timeWindowShape = object({ from: text('from'), to: text('to') }, 'a window must be an object');
const displayHoursShape = object(
  {
    weekly: listOf('weekly window', object({ from: text('from'), to: text('to'), days: is(wholeNumbers, 'days must be 0-6') }, 'a window must be an object')),
    exceptions: optional(listOf('exception', object({ date: text('date'), on: listOf('window', timeWindowShape) }, 'an exception must be an object'))),
  },
  'display hours must be an object',
);
assertSame<Same<Infer<typeof displayHoursShape>, DisplayHours>>();

/** A screen's display hours, as declared (#156). */
export const validDisplayHoursShape = checked(displayHoursRules, displayHoursShape);
/** What is wrong with a screen's display hours, as `validateManifest` checks them. Empty if they are valid. */
export const displayHoursProblems = (hours: unknown): string[] => problemsOf(validDisplayHoursShape, hours);

const spotBase = { id: text('id'), name: text('name'), durationMs: number('durationMs') };
const fit = is((v): v is 'cover' | 'contain' => v === 'cover' || v === 'contain', 'fit must be cover or contain');
const bindingShape = object(
  {
    source: text('source'),
    path: text('path'),
    table: optional(
      object(
        {
          columns: textMap('column'),
          filter: optional(object({ column: text('column'), equals: text('equals') }, 'filter must be an object')),
          sort: optional(object({ column: text('column'), descending: optional(is(isBool, 'descending must be true or false')) }, 'sort must be an object')),
        },
        'table must be an object',
      ),
    ),
  },
  'a binding must be an object',
);
const spotShape = variant(
  'kind',
  {
    template: object(
      {
        ...spotBase,
        kind: literal('template', ''),
        template: text('template'),
        data: is(isObj, 'data must be an object'),
        assets: textMap('asset'),
        bindings: optional(record(bindingShape, (k) => `binding "${k}"`, 'bindings must be an object')),
      },
      '',
    ),
    image: object({ ...spotBase, kind: literal('image', ''), file: text('file'), fit }, ''),
    video: object({ ...spotBase, kind: literal('video', ''), file: text('file'), fit }, ''),
    url: object({ ...spotBase, kind: literal('url', ''), url: text('url') }, ''),
  },
  'kind must be template, image, video or url',
);
assertSame<Same<Infer<typeof spotShape>, Spot>>();

const ms = <T extends 'fade' | 'crossfade'>(type: T) => object({ type: literal(type, ''), ms: number('ms') }, '');
const playlistShape = object(
  {
    id: text('id'),
    name: text('name'),
    transition: variant(
      'type',
      { cut: object({ type: literal('cut', '') }, ''), fade: ms('fade'), crossfade: ms('crossfade') },
      'transition must be cut, fade or crossfade',
    ),
    items: listOf('item', object({ spot: text('spot') }, 'is not an object')),
  },
  'is not an object',
);
assertSame<Same<Infer<typeof playlistShape>, Playlist>>();

const scheduleEntryShape = object(
  {
    id: text('id'),
    playlist: text('playlist'),
    priority: number('priority'),
    target: is((v): v is TargetLevel => v === 'org' || v === 'group' || v === 'screen', 'target must be org, group or screen'),
    startDate: optional(text('startDate')),
    endDate: optional(text('endDate')),
    days: optional(is(wholeNumbers, 'days must be 0-6')),
    from: optional(text('from')),
    to: optional(text('to')),
    startsAt: optional(text('startsAt')),
    endsAt: optional(text('endsAt')),
  },
  'is not an object',
);
assertSame<Same<Infer<typeof scheduleEntryShape>, ScheduleEntry>>();

/**
 * A manifest as its type declares it, without the rules `validateManifest` adds (#156): a stored manifest is played when
 * it reads, although this release's rules may refuse it (a schema it no longer plays, a tightened rule).
 */
export const manifestShape = object(
  {
    schema: number('schema'),
    id: text('id'),
    generatedAt: text('generatedAt'),
    screen: object(
      {
        id: text('id'),
        name: text('name'),
        timezone: text('timezone'),
        locale: optional(text('locale')),
        orientation: is((v): v is Orientation => v === 'landscape' || v === 'portrait', 'orientation must be landscape or portrait'),
        displayHours: optional(displayHoursShape),
      },
      'screen is missing',
    ),
    files: record(
      object({ size: is(isCount, 'size must be a whole number'), type: text('type'), sample: optional(text('sample')) }, 'is not an object'),
      (k) => `file ${k.slice(0, 12)}`,
      'files must be an object',
    ),
    templates: record(
      object({ manifest: templateManifestFields, html: text('html') }, 'is not an object'),
      (k) => `template "${k}"`,
      'templates must be an object',
    ),
    spots: record(spotShape, (k) => `spot "${k}"`, 'spots must be an object'),
    playlists: record(playlistShape, (k) => `playlist "${k}"`, 'playlists must be an object'),
    dataSources: record(
      object({ id: text('id'), refreshS: number('refreshS') }, 'is not an object'),
      (k) => `data source "${k}"`,
      'dataSources must be an object',
    ),
    schedule: listOf('schedule entry', scheduleEntryShape),
    defaultPlaylist: text('defaultPlaylist'),
    brand: optional(brandKitFields),
  },
  'manifest is not an object',
);
assertSame<Same<Infer<typeof manifestShape>, ScreenManifest>>();

/** A manifest a player can play: every rule, and then its shape, which leaves out any key the contract does not declare. */
export const validManifestShape = checked(manifestRules, manifestShape);

/** Check a screen manifest. Returns problems; empty means a player can play it. */
export const validateManifest = (m: unknown): string[] => problemsOf(validManifestShape, m);

// ------------------------------------------------------------------ live data

/** The size `MAX_SNAPSHOT_BYTES` caps: `data` as JSON, in UTF-8. Undefined (not JSON) counts as 0. */
export function snapshotBytes(data: unknown): number {
  return new TextEncoder().encode(JSON.stringify(data) ?? '').length;
}

/** A data snapshot, as `data/<id>.json` and a sync response carry it. */
export const dataSnapshotShape = object(
  {
    id: is(isIdValue, (v) => `snapshot id "${show(v)}" is not a valid id`),
    version: is(isCount, 'snapshot version must be a whole number, 0 or more'),
    fetchedAt: is(isInstant, 'snapshot fetchedAt must be an ISO 8601 time'),
    checkedAt: is(isInstant, 'snapshot checkedAt must be an ISO 8601 time'),
    staleS: optional(is(isStaleS, `snapshot staleS must be a whole number from ${MIN_REFRESH_S} to ${SNAPSHOT_STALE_MS / 1000}`)),
    data: custom((v) =>
      v === undefined
        ? refused(['snapshot has no data'])
        : snapshotBytes(v) > MAX_SNAPSHOT_BYTES
          ? refused([`snapshot data is over ${MAX_SNAPSHOT_BYTES} bytes as JSON`])
          : accepted(v),
    ),
  },
  'snapshot is not an object',
);
assertSame<Same<Infer<typeof dataSnapshotShape>, DataSnapshot>>();
export const validateDataSnapshot = (s: unknown) => problemsOf(dataSnapshotShape, s);

// ------------------------------------------------------------------ device API

// Each message declared once (./shape.ts, #156): read in its fields' order, in the words these checks always used, it
// gives back exactly the shape. `assertSame` holds each to its interface in shapes.ts at compile time.

/** `POST /v1/device/pair/start`, as the server receives it. */
const isScreenKind = is((v): v is ScreenKind => SCREEN_KINDS.some((k) => k === v), `kind must be one of ${SCREEN_KINDS.join(', ')}`);
const isHandoffKey = is((v): v is string => typeof v === 'string' && HANDOFF_KEY.test(v), 'handoffKey must be a P-256 public key, raw, in base64url');
const vouchValue = (name: string) => is((v): v is string => typeof v === 'string' && PAIR_VOUCH_VALUE.test(v), `${name} must be 43 base64url characters`);
const isDeviceApiBase = (v: unknown): v is string => typeof v === 'string' && DEVICE_API_BASE.test(v);
const PAIRING_CODE = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);
const isReleaseKey = (v: unknown): v is string => typeof v === 'string' && RELEASE_PUBLIC_KEY.test(v);
const RELEASE_KEY_PROBLEM = 'releaseKey must be an Ed25519 public key as base64 SPKI DER, 60 characters';

export const pairStartRequestShape = object({ kind: optional(isScreenKind), handoffKey: optional(isHandoffKey) }, 'request is not an object');
assertSame<Same<Infer<typeof pairStartRequestShape>, PairStartRequest>>();
export const validatePairStartRequest = (r: unknown) => problemsOf(pairStartRequestShape, r);

/** `POST /v1/device/pair/start`, as the screen receives it. */
export const pairStartResponseShape = object(
  {
    code: is(isText, 'code is missing'),
    pollToken: is(isText, 'pollToken is missing'),
    expiresAt: is(isInstant, 'expiresAt must be an ISO 8601 time'),
    pairUrl: optional(is((v): v is string => typeof v === 'string' && safeUrl(v), 'pairUrl must be an https URL')),
  },
  'response is not an object',
);
assertSame<Same<Infer<typeof pairStartResponseShape>, PairStartResponse>>();
export const validatePairStartResponse = (r: unknown) => problemsOf(pairStartResponseShape, r);

/** `POST /v1/device/pair/poll`, as the server receives it: a poll token, or a handed-off screen's key and signature. */
export const pairPollRequestShape = custom<PairPollRequest>((r) => {
  if (!isObj(r)) return refused(['request is not an object']);
  if (own(r, 'handoffKey') === undefined)
    return isStr(r.pollToken) && /^[A-Za-z0-9_-]{43}$/.test(r.pollToken)
      ? accepted({ pollToken: r.pollToken })
      : refused(['send { pollToken } from pair/start, or { code, handoffKey, signature } once handed off']);
  if (!isStr(r.code) || !PAIRING_CODE.test(r.code)) return refused([`code must be ${PAIRING_CODE_LENGTH} of ${PAIRING_CODE_ALPHABET}`]);
  if (!isStr(r.handoffKey) || !HANDOFF_KEY.test(r.handoffKey)) return refused(['handoffKey must be a P-256 public key, raw, in base64url']);
  if (!isStr(r.signature) || !HANDOFF_SIGNATURE.test(r.signature)) return refused(['signature must be a P-256 signature in base64url, 86 characters']);
  return accepted({ code: r.code, handoffKey: r.handoffKey, signature: r.signature });
});
export const validatePairPollRequest = (r: unknown) => problemsOf(pairPollRequestShape, r);

/**
 * A screen credential, `sfd_<screenId>.<secret>` with the API's 32-byte secret in base64url: exactly what the device
 * supervisor keeps (`CREDENTIAL` in device/pi/supervisor.py), so the player never takes one the supervisor refuses.
 */
const DEVICE_CREDENTIAL = /^sfd_[A-Za-z0-9_-]{1,64}\.[A-Za-z0-9_-]{43}$/;

/** `POST /v1/device/pair/poll`, as the screen receives it. */
export const pairPollResponseShape = custom<PairPollResponse>((r) => {
  if (!isObj(r)) return refused(['response is not an object']);
  if (r.status === 'waiting' || r.status === 'expired') return accepted({ status: r.status });
  if (r.status === 'handed-off') {
    if (!isDeviceApiBase(r.api)) return refused(['api must be an https device API base']);
    return typeof r.withToken === 'boolean'
      ? accepted({ status: 'handed-off', api: r.api, withToken: r.withToken })
      : refused(['withToken must be true or false']);
  }
  if (r.status !== 'paired') return refused(['status must be waiting, expired, paired or handed-off']);
  if (!isIdValue(r.screenId)) return refused(['screenId is not a valid id']);
  if (!isStr(r.credential) || !r.credential.startsWith(`sfd_${r.screenId}.`) || !DEVICE_CREDENTIAL.test(r.credential))
    return refused(['credential must be sfd_<screenId>.<secret>']);
  const releaseKey = own(r, 'releaseKey');
  if (releaseKey === undefined) return accepted({ status: 'paired', screenId: r.screenId, credential: r.credential });
  if (!isReleaseKey(releaseKey)) return refused([RELEASE_KEY_PROBLEM]);
  return accepted({ status: 'paired', screenId: r.screenId, credential: r.credential, releaseKey });
});
export const validatePairPollResponse = (r: unknown) => problemsOf(pairPollResponseShape, r);

/** `POST /v1/device/pair/handoff`, as the default pairing server receives it. The code as the screen shows it, upper case. */
export const pairHandoffRequestShape = object(
  {
    code: is((v): v is string => typeof v === 'string' && PAIRING_CODE.test(v), `code must be ${PAIRING_CODE_LENGTH} of ${PAIRING_CODE_ALPHABET}`),
    api: is(isDeviceApiBase, 'api must be an https device API base'),
    token: optional(is((v): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{22}$/.test(v), 'token must be the 22 characters in the pairUrl')),
    proof: vouchValue('proof'),
  },
  'request is not an object',
);
assertSame<Same<Infer<typeof pairHandoffRequestShape>, PairHandoffRequest>>();
export const validatePairHandoffRequest = (r: unknown) => problemsOf(pairHandoffRequestShape, r);

/** `POST /v1/device/pair/handoff`, as the claiming server receives it. */
export const pairHandoffResponseShape = object({ kind: isScreenKind, handoffKey: isHandoffKey }, 'response is not an object');
assertSame<Same<Infer<typeof pairHandoffResponseShape>, PairHandoffResponse>>();
export const validatePairHandoffResponse = (r: unknown) => problemsOf(pairHandoffResponseShape, r);

/** `POST /v1/device/pair/vouch`, as the claiming server receives it. */
export const pairVouchRequestShape = object(
  {
    directory: is(isDeviceApiBase, 'directory must be an https device API base'),
    code: is((v): v is string => typeof v === 'string' && PAIRING_CODE.test(v), `code must be ${PAIRING_CODE_LENGTH} of ${PAIRING_CODE_ALPHABET}`),
    proof: vouchValue('proof'),
    nonce: vouchValue('nonce'),
  },
  'request is not an object',
);
assertSame<Same<Infer<typeof pairVouchRequestShape>, PairVouchRequest>>();
export const validatePairVouchRequest = (r: unknown) => problemsOf(pairVouchRequestShape, r);

/** `POST /v1/device/pair/vouch`, as the default pairing server receives it. */
export const pairVouchResponseShape = object({ answer: vouchValue('answer') }, 'response is not an object');
assertSame<Same<Infer<typeof pairVouchResponseShape>, PairVouchResponse>>();
export const validatePairVouchResponse = (r: unknown) => problemsOf(pairVouchResponseShape, r);

const isServerHost = (v: unknown): v is string => typeof v === 'string' && SERVER_HOST.test(v);
const HOST_PROBLEM = 'host must be a lower-case host name, punycode for an international one, with an optional port';

/** `GET /v1/device/identity`, as a QR code's page on another server reads it. */
export const serverIdentityShape = object(
  {
    service: is((v): v is 'signforge' => v === 'signforge', 'service must be signforge'),
    name: is(
      // Any printable text a person can read in one line: no control characters, which could reorder or hide the host beside it.
      (v): v is string => typeof v === 'string' && v.trim().length > 0 && v.length <= SERVER_NAME_LENGTH && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(v),
      `name must be 1 to ${SERVER_NAME_LENGTH} printable characters`,
    ),
    host: is(isServerHost, HOST_PROBLEM),
  },
  'response is not an object',
);
assertSame<Same<Infer<typeof serverIdentityShape>, ServerIdentity>>();
export const validateServerIdentity = (r: unknown) => problemsOf(serverIdentityShape, r);

/** `POST /v1/device/pair/status`, as the default pairing server receives it. */
export const pairStatusRequestShape = object(
  {
    code: is((v): v is string => typeof v === 'string' && PAIRING_CODE.test(v), `code must be ${PAIRING_CODE_LENGTH} of ${PAIRING_CODE_ALPHABET}`),
    token: is((v): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{22}$/.test(v), 'token must be the 22 characters in the pairUrl'),
  },
  'request is not an object',
);
assertSame<Same<Infer<typeof pairStatusRequestShape>, PairStatusRequest>>();
export const validatePairStatusRequest = (r: unknown) => problemsOf(pairStatusRequestShape, r);

/** `POST /v1/device/pair/status`, as the QR code's page reads it. */
export const pairStatusResponseShape = custom<PairStatusResponse>((r) => {
  if (!isObj(r)) return refused(['response is not an object']);
  if (r.status === 'open' || r.status === 'paired') return accepted({ status: r.status });
  if (r.status !== 'handed-off') return refused(['status must be open, paired or handed-off']);
  return isServerHost(r.host) ? accepted({ status: 'handed-off', host: r.host }) : refused([HOST_PROBLEM]);
});
export const validatePairStatusResponse = (r: unknown) => problemsOf(pairStatusResponseShape, r);

const displayOverrideShape = object(
  {
    state: is((v): v is DisplayOverride['state'] => v === 'on' || v === 'off', 'override state must be on or off'),
    until: is(isInstant, 'override until must be an ISO 8601 time'),
  },
  'override must be an object',
);
assertSame<Same<Infer<typeof displayOverrideShape>, DisplayOverride>>();

/** One command from the server, in a sync response or over the socket. */
export const deviceCommandShape = custom<DeviceCommand>((c) => {
  if (!isObj(c)) return refused(['command is not an object']);
  if (c.type === 'reload' || c.type === 'restart' || c.type === 'reboot') return accepted({ type: c.type });
  if (c.type === 'display') {
    if (c.override === null) return accepted({ type: 'display', override: null });
    const override = displayOverrideShape.read(c.override);
    return override.ok ? accepted({ type: 'display', override: override.value }) : override;
  }
  if (c.type === 'identify') {
    const errors: string[] = [];
    if (!isStr(c.name) || !c.name.trim() || c.name.length > 100) errors.push('identify needs the name to show, 1 to 100 characters');
    if (!Number.isInteger(c.seconds) || (c.seconds as number) < 1 || (c.seconds as number) > MAX_IDENTIFY_SECONDS)
      errors.push(`identify seconds must be a whole number from 1 to ${MAX_IDENTIFY_SECONDS}`);
    return errors.length ? refused(errors) : accepted({ type: 'identify', name: c.name as string, seconds: c.seconds as number });
  }
  return refused(['command type must be reload, restart, display, identify or reboot']);
});
export const validateDeviceCommand = (c: unknown) => problemsOf(deviceCommandShape, c);

/** A video mode as the supervisor writes it: `1920x1080@60`. */
const OUTPUT_MODE = /^\d{1,5}x\d{1,5}@\d{1,3}$/;

/** Whether `v` is a `DisplayOutput` a sync takes: the player checks the supervisor's reply with it, so a bad one never fails the sync. */
export function isDisplayOutput(v: unknown): v is DisplayOutput {
  return isObj(v) && isStr(v.mode) && OUTPUT_MODE.test(v.mode) && Number.isSafeInteger(v.resets) && Number(v.resets) >= 0;
}

const displayOutputShape = custom<DisplayOutput>((o) => {
  if (!isObj(o) || !isStr(o.mode) || !OUTPUT_MODE.test(o.mode)) return refused(['display output mode must be <width>x<height>@<Hz>']);
  if (!Number.isSafeInteger(o.resets) || Number(o.resets) < 0) return refused(['display output resets must be a whole number from 0']);
  return accepted({ mode: o.mode, resets: o.resets as number });
});

const displayStatusShape = object(
  {
    on: is(isBool, 'display on must be true or false'),
    methods: optional(is((v): v is Record<string, string> => isObj(v) && Object.values(v).every(isStr), 'display methods must map names to text')),
    override: optional(within('display', displayOverrideShape)),
    output: optional(displayOutputShape),
  },
  'display must be an object',
);
assertSame<Same<Infer<typeof displayStatusShape>, DisplayStatus>>();

/** The start of an hour in UTC, as play counts are keyed: `2026-11-17T13:00Z`. */
const HOUR = /^\d{4}-\d{2}-\d{2}T\d{2}:00(?::00(?:\.000)?)?Z$/;

const playCountShape = object(
  {
    hour: is((v): v is string => isStr(v) && HOUR.test(v) && !Number.isNaN(Date.parse(v)), 'hour must be the start of a UTC hour, e.g. 2026-11-17T13:00Z'),
    spot: is(isIdValue, 'spot is not a valid id'),
    plays: is(isCount, 'plays must be a whole number, 0 or more'),
    ms: is((v): v is number => isNum(v) && v >= 0, 'ms must be 0 or more'),
  },
  'is not an object',
);
assertSame<Same<Infer<typeof playCountShape>, PlayCount>>();

/**
 * A sync's map of source id to a count, checked entry by entry but reported as one problem at
 * most: a player before gh-45 sends every source it has seen, so one cause must not make a
 * problem per entry. The size of the work is bounded by `MAX_SYNC_REQUEST_BYTES`.
 */
const sourceMap = (name: string, notMap: string, what: string) =>
  custom<Record<string, number>>((map) => {
    if (!isObj(map)) return refused([notMap]);
    const bad = Object.keys(map).filter((k) => !isIdValue(k) || !isCount(own(map, k)));
    if (bad.length) return refused([`${name}: "${show(bad[0])}" must be a source id with ${what}${bad.length > 1 ? ` (and ${bad.length - 1} more)` : ''}`]);
    return accepted(Object.fromEntries(Object.keys(map).map((k) => [k, own(map, k) as number])));
  });

/** A list of feed image hashes, at most `max`. */
const blobList = (max: number) =>
  custom<Sha256[]>((v) => {
    if (!Array.isArray(v)) return refused(['blobs must be a list of sha256 hashes']);
    if (v.length > max) return refused([`blobs holds at most ${max} hashes`]);
    if (!Array.from(v).every(isSha256)) return refused(['blobs must contain sha256 hashes']);
    return accepted([...v]);
  });

// ------------------------------------------------------------ player releases (#628)

const isReleaseVersion = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 1;
const isFailedReason = (v: unknown): v is FailedPlayerRelease['reason'] => FAILED_RELEASE_REASONS.some((r) => r === v);
const isReleasePath = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_RELEASE_PATH_LENGTH && v.split('/').every((seg) => RELEASE_PATH_SEGMENT.test(seg) && seg !== '.' && seg !== '..');

const failedReleaseShape = said(
  `failedRelease needs a version (a whole number from 1) and a reason (${FAILED_RELEASE_REASONS.join(', ')})`,
  object({ version: is(isReleaseVersion, ''), reason: is(isFailedReason, '') }, ''),
);

/** A release's files: at most MAX_RELEASE_FILES, each at a path of its own that is no directory of another's. */
const releaseFiles = custom<PlayerReleaseFile[]>((v) => {
  if (!Array.isArray(v)) return refused(['files must be a list']);
  if (v.length > MAX_RELEASE_FILES) return refused([`files holds at most ${MAX_RELEASE_FILES} files`]);
  const files: PlayerReleaseFile[] = [];
  for (const f of v) {
    const path = own(f, 'path');
    const sha256 = own(f, 'sha256');
    if (!isReleasePath(path))
      return refused([`a file's path must be relative, of segments ${RELEASE_PATH_SEGMENT.source}, at most ${MAX_RELEASE_PATH_LENGTH} long`]);
    if (path.split('/')[0] === RESERVED_RELEASE_PATH)
      return refused([`file "${path}": ${RESERVED_RELEASE_PATH}/ is reserved for the content a player is sent`]);
    if (!isSha256(sha256)) return refused([`file "${path}": sha256 must be a lowercase hex sha256`]);
    files.push({ path, sha256 });
  }
  const paths = new Set(files.map((f) => f.path));
  if (paths.size !== files.length) return refused(['files lists a path twice']);
  for (const { path } of files) {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++)
      if (paths.has(parts.slice(0, i).join('/'))) return refused([`file "${parts.slice(0, i).join('/')}" is also a directory of "${path}"`]);
  }
  return accepted(files);
});

export const playerReleaseManifestShape = object(
  {
    format: is((v): v is typeof PLAYER_RELEASE_FORMAT => v === PLAYER_RELEASE_FORMAT, `format must be ${PLAYER_RELEASE_FORMAT}`),
    minSupervisor: is(isReleaseVersion, 'minSupervisor must be a whole number from 1'),
    version: is(isReleaseVersion, 'version must be a whole number from 1'),
    sha256: is(isSha256, 'sha256 must be a lowercase hex sha256'),
    size: is(
      (v): v is number => Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= MAX_RELEASE_BYTES,
      `size must be a whole number from 1 to ${MAX_RELEASE_BYTES}`,
    ),
    files: releaseFiles,
    manifestSchemas: is(versions, 'manifestSchemas must list the schemas it plays'),
    protocols: is(versions, 'protocols must list the protocols it plays'),
    createdAt: is(isInstant, 'createdAt must be an ISO 8601 time'),
  },
  'release manifest is not an object',
);
assertSame<Same<Infer<typeof playerReleaseManifestShape>, PlayerReleaseManifest>>();

export const playerReleaseOfferShape = object(
  {
    manifestSchema: is(isReleaseVersion, 'manifestSchema must be a whole number from 1'),
    channel: is((v): v is PlayerChannel => PLAYER_CHANNELS.some((c) => c === v), `channel must be one of ${PLAYER_CHANNELS.join(', ')}`),
    release: custom<PlayerReleaseOffer['release']>((r) => {
      if (r === null) return accepted(null);
      const manifest = own(r, 'manifest');
      const signature = own(r, 'signature');
      if (!isText(manifest) || new TextEncoder().encode(manifest).length > MAX_RELEASE_MANIFEST_BYTES)
        return refused([`release needs the manifest text, at most ${MAX_RELEASE_MANIFEST_BYTES} bytes, or is null`]);
      if (typeof signature !== 'string' || !RELEASE_SIGNATURE.test(signature)) return refused(['release needs an Ed25519 signature in base64, 88 characters']);
      return accepted({ manifest, signature });
    }),
  },
  'offer is not an object',
);
assertSame<Same<Infer<typeof playerReleaseOfferShape>, PlayerReleaseOffer>>();

export const supervisorAliveResponseShape = object({ failedRelease: optional(failedReleaseShape) }, 'reply is not an object');
assertSame<Same<Infer<typeof supervisorAliveResponseShape>, SupervisorAliveResponse>>();

// The supervisor's own rule for a device API base (device/pi/supervisor.py `API_BASE`): http is allowed, and the
// supervisor takes it only for a private-network address, which this check cannot see.
const isSupervisorApi = is(
  (v): v is string => typeof v === 'string' && /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/[A-Za-z0-9._~-]+)*$/.test(v),
  'api must be a device API base',
);

export const supervisorServerShape = object(
  {
    api: isSupervisorApi,
    source: is(
      (v): v is SupervisorServer['source'] => SUPERVISOR_SERVER_SOURCES.some((s) => s === v),
      `source must be one of ${SUPERVISOR_SERVER_SOURCES.join(', ')}`,
    ),
  },
  'reply is not an object',
);
assertSame<Same<Infer<typeof supervisorServerShape>, SupervisorServer>>();

const supervisorCredentialFields = object(
  {
    credential: is((v): v is string => typeof v === 'string' && DEVICE_CREDENTIAL.test(v), 'credential must be sfd_<screenId>.<secret>'),
    api: isSupervisorApi,
    releaseKey: optional(is(isReleaseKey, RELEASE_KEY_PROBLEM)),
  },
  'request is not an object',
);
assertSame<Same<Infer<typeof supervisorCredentialFields>, SupervisorCredential>>();

// A release key decides what code the screen runs, so it comes only from a server reached over https: over http,
// anyone on the path could put their own there.
export const supervisorCredentialShape = custom<SupervisorCredential>((v) => {
  const r = supervisorCredentialFields.read(v);
  if (!r.ok || r.value.releaseKey === undefined || r.value.api.startsWith('https://')) return r;
  return refused(['releaseKey needs an https api']);
});

/** `POST /v1/device/sync`, as the server receives it. */
export const syncRequestShape = object(
  {
    seq: is(isCount, 'seq must be a whole number, 0 or more'),
    epoch: is(isIdValue, 'epoch must be a valid id'),
    player: said(
      'player needs a version and the manifest schemas and protocols it supports',
      object({ version: is(isText, ''), release: optional(is(isReleaseVersion, '')), manifestSchemas: is(versions, ''), protocols: is(versions, '') }, ''),
    ),
    manifest: said(
      'manifest needs filesMissing, and active, fallbackFrom and lastGood when there are any, as sha256 ids',
      object(
        {
          active: optional(is(isManifestId, '')),
          filesMissing: is(isCount, ''),
          fallbackFrom: optional(is(isManifestId, '')),
          lastGood: optional(is(isManifestId, '')),
        },
        '',
      ),
    ),
    display: displayStatusShape,
    deviceTime: is(isInstant, 'deviceTime must be an ISO 8601 time'),
    clock: said('clock needs offsetMs and whether the screen trusts it', object({ offsetMs: is(isNum, ''), trusted: is(isBool, '') }, '')),
    // The bound first: a list over it is refused whole, without a problem per entry (bounded work, gh-45).
    playCounts: listOf('play count', playCountShape, { max: MAX_SYNC_PLAY_COUNTS, tooLong: `playCounts holds at most ${MAX_SYNC_PLAY_COUNTS} counts` }),
    snapshots: sourceMap('snapshots', 'snapshots must map source ids to versions', 'a version number'),
    dataRejected: optional(sourceMap('dataRejected', 'dataRejected must map source ids to counts', 'a count')),
    blobs: optional(blobList(MAX_SYNC_BLOBS)),
    failedRelease: optional(failedReleaseShape),
  },
  'request is not an object',
);
assertSame<Same<Infer<typeof syncRequestShape>, SyncRequest>>();
export const validateSyncRequest = (r: unknown) => problemsOf(syncRequestShape, r);

const checkedShape = custom<Record<string, { version: number; checkedAt: string; staleS?: number }>>((c) => {
  if (!isObj(c)) return refused(['checked must map source ids to a version and checkedAt']);
  const errors: string[] = [];
  const entries: [string, { version: number; checkedAt: string; staleS?: number }][] = [];
  for (const [k, v] of Object.entries(c)) {
    const version = own(v, 'version');
    const checkedAt = own(v, 'checkedAt');
    const staleS = own(v, 'staleS');
    if (!isIdValue(k) || !isCount(version) || !isInstant(checkedAt) || !(staleS === undefined || isStaleS(staleS)))
      errors.push(`checked: "${k}" must be a source id with a version, checkedAt and, at most, a staleS`);
    else entries.push([k, { version, checkedAt, ...(staleS === undefined ? {} : { staleS }) }]);
  }
  // fromEntries defines each key as its own, so a `__proto__` key could never set a prototype, whatever an id may be.
  return errors.length ? refused(errors) : accepted(Object.fromEntries(entries));
});

/** `POST /v1/device/sync`, as the screen receives it. */
export const syncResponseShape = object(
  {
    serverTime: is(isInstant, 'serverTime must be an ISO 8601 time'),
    nextSyncS: is((v): v is number => isNum(v) && v > 0, 'nextSyncS must be above 0'),
    epoch: is(isIdValue, 'epoch must be a valid id'),
    ackSeq: is(isCount, 'ackSeq must be a whole number, 0 or more'),
    desiredManifest: optional(is(isText, 'desiredManifest must be a manifest id when present')),
    snapshots: listOf('snapshot', dataSnapshotShape),
    checked: optional(checkedShape),
    blobs: optional(blobList(MAX_SYNC_RESPONSE_BLOBS)),
    socketTicket: is(isText, 'socketTicket is missing'),
    commands: listOf('command', deviceCommandShape),
  },
  'response is not an object',
);
assertSame<Same<Infer<typeof syncResponseShape>, SyncResponse>>();
export const validateSyncResponse = (r: unknown) => problemsOf(syncResponseShape, r);

/** A socket message from the server, as the screen receives it. */
export const serverSocketMessageShape = custom<ServerSocketMessage>((msg) => {
  if (!isObj(msg)) return refused(['message is not an object']);
  switch (msg.type) {
    case 'manifest':
      return isText(msg.id) ? accepted({ type: 'manifest', id: msg.id }) : refused(['manifest message needs an id']);
    case 'command': {
      const command = deviceCommandShape.read(msg.command);
      return command.ok ? accepted({ type: 'command', command: command.value }) : command;
    }
    case 'revoked':
      return accepted({ type: 'revoked' });
    default:
      return refused(['message type must be manifest, command or revoked']);
  }
});
export const validateServerSocketMessage = (msg: unknown) => problemsOf(serverSocketMessageShape, msg);

/** A socket message from a screen, as the server receives it. */
export const deviceSocketMessageShape = custom<DeviceSocketMessage>((msg) => {
  if (!isObj(msg)) return refused(['message is not an object']);
  if (msg.type !== 'applied') return refused(['message type must be applied']);
  const errors = isManifestId(msg.manifest) ? [] : ['applied message needs a sha256 manifest id'];
  if (msg.observedAt !== undefined && !isInstant(msg.observedAt)) errors.push('applied message observedAt must be an ISO 8601 time when present');
  if (errors.length) return refused(errors);
  return accepted({ type: 'applied', manifest: msg.manifest as string, ...(msg.observedAt !== undefined && { observedAt: msg.observedAt as string }) });
});
export const validateDeviceSocketMessage = (msg: unknown) => problemsOf(deviceSocketMessageShape, msg);

// ------------------------------------------------------------- preview channel

const isBlob = (v: unknown): v is Blob => typeof Blob !== 'undefined' && v instanceof Blob;

/** The rules of a message from the CMS page beyond its shape. */
function previewHostMessageRules(msg: unknown): string[] {
  if (!isObj(msg)) return ['message is not an object'];
  if (msg.sfPreview !== PREVIEW_PROTOCOL) return [`preview protocol ${show(msg.sfPreview)} is not ${PREVIEW_PROTOCOL}`];
  if (msg.type !== 'draft') return ['message type must be draft'];
  const errors = prefix('draft manifest', validateManifest(msg.manifest));
  if (msg.files !== undefined) {
    if (!isObj(msg.files)) errors.push('files must be an object of hash to Blob');
    else
      for (const [sha, blob] of Object.entries(msg.files)) {
        if (own(own(msg.manifest, 'files'), sha) === undefined) errors.push(`file "${sha.slice(0, 12)}" is not a file of the manifest`);
        else if (!isBlob(blob)) errors.push(`file "${sha.slice(0, 12)}" is not a Blob`);
      }
  }
  if (msg.data !== undefined) errors.push(...list('snapshot', msg.data, validateDataSnapshot));
  return errors;
}

/** A message from the CMS page, as the preview player receives it (after its origin check), as declared (#156). */
export const previewHostMessageShape = checked(
  previewHostMessageRules,
  object(
    {
      sfPreview: number('sfPreview'),
      type: literal('draft', 'message type must be draft'),
      manifest: manifestShape,
      files: optional(record(is(isBlob, 'is not a Blob'), (k) => `file "${k.slice(0, 12)}"`, 'files must be an object of hash to Blob')),
      data: optional(listOf('snapshot', dataSnapshotShape)),
    },
    'message is not an object',
  ),
);
assertSame<Same<Infer<typeof previewHostMessageShape>, PreviewHostMessage>>();
/** Check a message from the CMS page. Returns problems; empty means it is valid. */
export const validatePreviewHostMessage = (msg: unknown): string[] => problemsOf(previewHostMessageShape, msg);

// -------------------------------------------------------------- template fit

/** The most fields one fit report names: a template's own fields, far fewer. A frame is untrusted, so the work is bounded. */
const MAX_FIT_FIELDS = 100;
/** The longest field name a fit report may carry: the CMS shows a name it knows, but the frame's text is bounded here too. */
const MAX_FIT_FIELD_NAME = 100;

/** A template's `fit` report (#456), as the player takes it from the frame and the CMS from the preview. */
export const templateFitShape = object(
  {
    fields: is(
      (v): v is string[] =>
        Array.isArray(v) && v.length > 0 && v.length <= MAX_FIT_FIELDS && v.every((f) => isStr(f) && f !== '' && f.length <= MAX_FIT_FIELD_NAME),
      `fit fields must be a list of 1 to ${MAX_FIT_FIELDS} field names, each at most ${MAX_FIT_FIELD_NAME} characters`,
    ),
    scale: is((v): v is number => isNum(v) && v >= 0 && v <= 1, 'fit scale must be a number from 0 to 1'),
  },
  'fit is not an object',
);
assertSame<Same<Infer<typeof templateFitShape>, TemplateFit>>();
/** Check a template's fit report. Returns problems; empty means it is valid. */
export const validateTemplateFit = (fit: unknown): string[] => problemsOf(templateFitShape, fit);

// ------------------------------------------------------------- template bundle

const codePoint = (code: number) => (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '�' : String.fromCodePoint(code));

/** CSS whitespace: space, tab and the newlines (CR LF and CR are LF already). U+00A0 is not, though JS's `\s` is. */
const cssSpace = (c: string | undefined) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
/** A name code point (CSS Syntax 3): an ASCII letter, digit, `_` or `-`, or any non-ASCII. An escape is one too. */
const nameChar = (c: string) => /[\w-]/.test(c) || c.charCodeAt(0) >= 0x80;

/**
 * CSS as the browser reads it, for the checks to see what it fetches (#326): from a style's text as the HTML parser
 * gives it (`bundleScripts`), CSS comments dropped outside strings and url() tokens, a backslash-newline dropped in a
 * string, and each escape (`\2f `, `\/`) read as its character. An escaped quote is read as no quote at all, so it
 * neither starts nor ends a string here, as it does not in CSS. A string ends at a newline, as in CSS, and in a string
 * or an unquoted url() the control characters go (tab, newline and the rest of C0), as the URL parser drops them.
 *
 * A url() token is read as CSS Syntax 3 reads one: a name of exactly `url` (any case, escapes read), then `(`, then
 * CSS whitespace only, and no quote. The name is kept as it is read, four characters at most, so nothing already read
 * is read again: the whole reading is one pass (review of #438, round 3).
 */
export function readCss(text: string): string {
  let out = '';
  // In a string: its quote; in an unquoted url(): ')'.
  let inside = '';
  // The name being read, lowercased, cut at four characters: only whether it is `url` matters.
  let name = '';
  const named = (c: string) => {
    name = name.length < 4 ? name + c.toLowerCase() : 'long';
  };
  const put = (c: string) => {
    if (!(inside && c.charCodeAt(0) < 0x20)) out += c;
  };
  /** Whether, from `j` on, CSS whitespace and then a quote come: `url(` then opens a function, not a url token. */
  const quoteAfter = (j: number) => {
    while (cssSpace(text[j])) j += 1;
    return text[j] === '"' || text[j] === "'";
  };
  for (let i = 0; i < text.length; ) {
    const c = text[i]!;
    if (!inside && c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      name = '';
      continue;
    }
    if (c === '\\') {
      const next = text[i + 1];
      if (next === undefined) break;
      if (next === '\n' || next === '\r' || next === '\f') {
        // In a string, a line continuation: gone. Elsewhere, no escape: the backslash stays, and ends a name.
        const quoted = inside && inside !== ')';
        if (!quoted) {
          out += c;
          name = '';
        }
        i += quoted ? (next === '\r' && text[i + 2] === '\n' ? 3 : 2) : 1;
        continue;
      }
      const hex = /^[0-9a-f]{1,6}/i.exec(text.slice(i + 1, i + 7));
      const decoded = hex ? codePoint(Number.parseInt(hex[0], 16)) : next;
      if (!inside) named(decoded);
      put(decoded === '"' || decoded === "'" ? '�' : decoded);
      i += 1 + (hex ? hex[0].length : 1);
      // One whitespace after a hex escape is part of it.
      if (hex && text[i] === '\r' && text[i + 1] === '\n') i += 2;
      else if (hex && cssSpace(text[i])) i += 1;
      continue;
    }
    if (!inside && (c === '"' || c === "'")) inside = c;
    else if (!inside && c === '(' && name === 'url' && !quoteAfter(i + 1)) inside = ')';
    else if (inside && (c === inside || (inside !== ')' && (c === '\n' || c === '\r' || c === '\f')))) inside = '';
    if (!inside && nameChar(c)) named(c);
    else name = '';
    put(c);
    i += 1;
  }
  return out;
}

/**
 * The patterns the styles lint finds a network address with: a quoted string that starts with one, as read (`quoted`)
 * and as written (`written`, where a quote after a backslash is escaped and starts no string: `"say \"//hi\""`), and
 * a url() (`url`). `image-set("//x" 1x)` is fetched with no url() around it. A backslash counts as a slash: the URL
 * parser reads "\" as "/" in an http(s) address (#326); two backslashes or slashes at a string's start are refused even
 * where they are a path, as no template has a reason to write that. No two quantifiers in one can match the same
 * characters side by side: each is linear, whatever a bundle holds (review of #438, round 4).
 */
export const STYLE_ADDRESS = {
  quoted: /["']\s*(?:https?:)?[/\\]{2}/i,
  written: /(?<!\\)["']\s*(?:https?:)?[/\\]{2}/i,
  url: /url\(\s*(?:["']\s*)?(?:https?:)?[/\\]{2}/i,
};

const lineEnd = (c: string | undefined) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';

/**
 * An author's source with its comments taken out, so a note about `fetch` is not a call to it: `/* … *\/` closed, and
 * `//` to the line's end where no colon is before it (`//` after a colon is a URL, and is kept). An unclosed `/*` is
 * kept, with what follows. One pass, linear (review of #438, round 4): once no `*\/` is left, none is looked for again.
 */
export function withoutComments(text: string): string {
  let out = '';
  let closes = true;
  for (let i = 0; i < text.length; ) {
    if (closes && text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end >= 0) {
        i = end + 2;
        continue;
      }
      closes = false;
    }
    if (text[i] === '/' && text[i + 1] === '/' && text[i - 1] !== ':') {
      while (i < text.length && !lineEnd(text[i])) i += 1;
      continue;
    }
    out += text[i];
    i += 1;
  }
  return out;
}

/**
 * Lint a built template: the manifest, the forbidden CSS list, the size budget and network
 * references are checked on the bundle; the forbidden-code list on the author's own source files
 * (`index.html`, `style.css`, `main.ts`), because the bundle holds the SDK, which itself calls
 * `parent.postMessage`. A lint, not a boundary: string checks can be evaded, and the template
 * sandbox with its no-network policy is what keeps a screen safe.
 */
export function checkTemplateBundle(input: { manifest: unknown; html: string; sources: Record<string, string> }): TemplateCheckReport {
  try {
    return checkBundle(input);
  } catch (err) {
    // What the checks build is bounded by a few times the bundle, but a bundle far over the size budget can take that
    // past the longest string the runtime makes: refused with why, never thrown at the server (review of #438, round 3).
    const problem = `the bundle could not be checked: ${err instanceof Error ? err.message : String(err)}`;
    return { ok: false, bundleBytes: input.html.length, checks: TEMPLATE_CHECKS.map((check) => ({ check, ok: false, problems: [problem] })), warnings: [] };
  }
}

function checkBundle(input: { manifest: unknown; html: string; sources: Record<string, string> }): TemplateCheckReport {
  const { manifest, html, sources } = input;
  const bundleBytes = new TextEncoder().encode(html).byteLength;
  const matches = (rules: { pattern: RegExp; reason: string }[], text: string) => rules.filter((r) => r.pattern.test(text)).map((r) => r.reason);

  const manifestProblems = validateTemplateManifest(manifest);
  const protocol = (manifest as Partial<TemplateManifest> | null)?.protocol;
  if (protocol !== undefined && !playsProtocol(THIS_PLAYER, protocol)) manifestProblems.push(`protocol ${String(protocol)} is not supported`);

  const network: string[] = [];
  // Protocol-relative too: a stylesheet style.css imports reaches the bundle without the source lint.
  const { quoted: quotedAddress, written: writtenAddress, url: urlAddress } = STYLE_ADDRESS;
  // Read twice, from the HTML parser's tree (`bundleScripts`): as written, comments that quote an
  // address left in sight, so a reading out of step with the browser's cannot hide one; and as the
  // browser reads it (`readCss`): the parser's text of each <style> and style attribute, with CSS
  // comments, line continuations and escapes undone.
  const bundle = bundleScripts(html);
  const blocks = bundle.styles.map((style) => style.written);
  const asWritten = blocks
    .map((text) =>
      text.replace(
        // An unclosed comment runs to the end, as in CSS: one match, not a scan to the end from each /* (review of #438).
        /("(?:[^"\\\n\r\f]|\\[\s\S])*"?|'(?:[^'\\\n\r\f]|\\[\s\S])*'?)|\/\*[\s\S]*?(?:\*\/|$)/g,
        (c, string?: string) => string ?? (writtenAddress.test(c) ? c : ''),
      ),
    )
    .join('\n');
  const asRead = [...bundle.styles.map((style) => style.text), ...bundle.styleAttributes].map(readCss);
  if (
    /\b(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(html) ||
    urlAddress.test(html) ||
    writtenAddress.test(asWritten) ||
    // A comment marker at an address's own slash, where the two readings part: refused as written.
    /["']\s*(?:https?:[/\\]+|[/\\]{2,})\*/i.test(blocks.join('\n')) ||
    asRead.some((text) => quotedAddress.test(text) || urlAddress.test(text))
  )
    network.push('a template may not load anything from the network');

  // Comments are stripped first, so a note about `fetch` is not a call to it. `//` after a colon is a URL, and is kept.
  const authored = Object.values(sources).map(withoutComments).join('\n');
  const source = Object.keys(sources).length ? matches(FORBIDDEN_TEMPLATE_CODE, authored) : ['no source files were given'];

  // What the player runs (`containedFrames` in packages/player-core), read as the browser reads it.
  const scripts = bundle.scripts.flatMap((s) => (s.problem ? [s.problem] : []));

  const checks: TemplateCheckReport['checks'] = [
    { check: 'manifest', ok: !manifestProblems.length, problems: manifestProblems },
    // As written and as read, so an escaped letter (`@\69mport`) hides nothing (#326).
    { check: 'forbidden-css', ok: true, problems: matches(FORBIDDEN_CSS, [html, ...asRead].join('\n')) },
    {
      check: 'size',
      ok: true,
      problems: bundleBytes > TEMPLATE_BUDGET.maxBundleBytes ? [`bundle is ${bundleBytes} bytes; the budget is ${TEMPLATE_BUDGET.maxBundleBytes}`] : [],
    },
    { check: 'network', ok: true, problems: network },
    { check: 'source-code', ok: true, problems: source },
    { check: 'scripts', ok: true, problems: scripts },
  ];
  for (const c of checks) c.ok = !c.problems.length;
  return { ok: checks.every((c) => c.ok), bundleBytes, checks, warnings: brandColourWarnings(sources) };
}

const isMs = (v: unknown) => isNum(v) && v >= 0;

function renderProblems(r: unknown): string[] {
  if (!isObj(r)) return ['is not an object'];
  const errors: string[] = [];
  if (r.orientation !== 'landscape' && r.orientation !== 'portrait') errors.push('orientation must be landscape or portrait');
  if (!isCount(own(r.viewport, 'width')) || !isCount(own(r.viewport, 'height'))) errors.push('viewport must have a width and height in pixels');
  if (r.readyMs !== null && !isMs(r.readyMs)) errors.push('readyMs must be a time in ms or null');
  if (r.frames !== null && (!isCount(own(r.frames, 'count')) || !isMs(own(r.frames, 'longestMs'))))
    errors.push('frames must be null or a count and the longest frame in ms');
  return errors;
}

/** The rules of a runtime check's report beyond its shape. */
function templateRuntimeReportRules(r: unknown): string[] {
  if (!isObj(r)) return ['report is not an object'];
  const errors: string[] = [];
  if (typeof r.ok !== 'boolean') errors.push('ok must be true or false');
  if (!Array.isArray(r.problems) || !r.problems.every(isText)) errors.push('problems must be a list of sentences');
  else if (r.ok === r.problems.length > 0) errors.push('ok must be true exactly when there are no problems');
  if (!isText(own(r.runner, 'image')) || !isText(own(r.runner, 'browser'))) errors.push('runner must name its image and browser');
  errors.push(...list('render', r.renders, renderProblems));
  if (!isMs(own(r.cost, 'startMs')) || !isMs(own(r.cost, 'checkMs'))) errors.push('cost must have startMs and checkMs');
  return errors;
}

const time = (what: string) => is((v): v is number => isMs(v), `${what} must be a time in ms`);
const renderShape = object(
  {
    orientation: oneOf(['landscape', 'portrait'], 'orientation must be landscape or portrait'),
    viewport: object({ width: number('width'), height: number('height') }, 'viewport must be an object'),
    readyMs: is((v): v is number | null => v === null || isMs(v), 'readyMs must be a time in ms or null'),
    frames: custom<{ count: number; longestMs: number } | null>((v) =>
      v === null ? accepted(null) : object({ count: number('count'), longestMs: time('longestMs') }, 'frames must be null or an object').read(v),
    ),
  },
  'is not an object',
);

/** A runtime check's report, as the server receives it from the check Worker, as declared (#156). */
export const templateRuntimeReportShape = checked(
  templateRuntimeReportRules,
  object(
    {
      ok: is(isBool, 'ok must be true or false'),
      problems: texts('problems'),
      runner: object({ image: text('image'), browser: text('browser') }, 'runner must be an object'),
      renders: listOf('render', renderShape),
      cost: object({ startMs: time('startMs'), checkMs: time('checkMs') }, 'cost must be an object'),
    },
    'report is not an object',
  ),
);
assertSame<Same<Infer<typeof templateRuntimeReportShape>, TemplateRuntimeReport>>();
/** A build of submitted template source, as the server receives it from the check Worker (M4-14). */
export const templateBuildResultShape = checked(
  (r) => {
    if (!isObj(r)) return ['build result is not an object'];
    const clean = Array.isArray(r.problems) && !r.problems.length;
    return r.ok === clean && r.ok === (r.built !== null) ? [] : ['ok must be true exactly when there are no problems and the template was built'];
  },
  object(
    {
      ok: is(isBool, 'ok must be true or false'),
      problems: texts('problems'),
      built: custom<TemplateBuildResult['built']>((v) =>
        v === null
          ? accepted(null)
          : object(
              {
                manifest: templateManifestShape,
                html: text('html'),
                sources: record(text('source'), (name) => `sources.${name}`, 'sources must be an object of file name to text'),
              },
              'built must be null or an object',
            ).read(v),
      ),
      cost: object({ startMs: time('startMs'), buildMs: time('buildMs') }, 'cost must be an object'),
    },
    'build result is not an object',
  ),
);
assertSame<Same<Infer<typeof templateBuildResultShape>, TemplateBuildResult>>();

/** Check a runtime check's report. Returns problems; empty means it is valid. */
export const validateTemplateRuntimeReport = (r: unknown): string[] => problemsOf(templateRuntimeReportShape, r);
