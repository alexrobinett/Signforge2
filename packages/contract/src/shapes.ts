/** Every shape in the contract, with the constants that go with it. The checks for them are in `validate.ts`. */
import { IMAGE_SAMPLE_CELL } from './sample.ts';

/** Frame protocols this player can drive. */
export const SUPPORTED_PROTOCOLS: readonly number[] = [1, 2];
/**
 * The manifest schema this build produces.
 *   1  pre-release; never deployed beyond the test rig
 *   2  template keys carry their owner: `<owner>/<id>@<version>`
 *   3  the screen's `brand`; schedule entries bounded by instants (`startsAt`, `endsAt`)
 *   4  a template may declare a `table` live source, and a binding a `table` mapping (#84). A player
 *      that knows only 3 refuses such a template, so it must not get one: it reports [2, 3], and
 *      the server tells it to reload into a player that plays 4.
 *   5  a template may declare a `url` field (#191). A player that knows only 3 and 4 refuses such a
 *      template, so the server tells it to reload, as for 4.
 *   6  a template may declare `date` and `datetime` fields (#192). A player that knows only 4 and 5
 *      refuses such a template, so the server tells it to reload, as for 4.
 *   7  a template's `live` may name several sources (`sources`, #193). A player that knows only 5
 *      and 6 refuses such a template, so the server tells it to reload, as for 4.
 *   8  a `list` field's `item` may declare an `image` property, carrying a `NewsImage` (#196). A
 *      player that knows only 6 and 7 refuses such a template, so the server tells it to reload,
 *      as for 4.
 */
export const MANIFEST_SCHEMA = 8;
/** Manifest schemas this player can play: the current one and the one before it. */
export const SUPPORTED_MANIFEST_SCHEMAS: readonly number[] = [MANIFEST_SCHEMA - 1, MANIFEST_SCHEMA];

/**
 * Every id a screen sees (screen, spot, playlist, schedule entry, data source, group, org) goes
 * into URLs, storage keys and the screen credential, so all of them share one grammar: letters,
 * digits, `_` and `-`, no dots or slashes, at most 64 characters.
 */
export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
export const isId = (v: unknown): v is string => typeof v === 'string' && ID_PATTERN.test(v);

/**
 * JSON with object keys sorted at every level, so equal content always serialises the same.
 * A manifest's id is the lowercase hex SHA-256 of `canonicalJson` of the manifest without its
 * `id` and `generatedAt`: publishing unchanged content to a screen gives the same id, and the
 * screen is skipped.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

/** The part of a manifest its id is computed from. */
export const manifestIdInput = (m: Omit<ScreenManifest, 'id' | 'generatedAt'> & Partial<Pick<ScreenManifest, 'id' | 'generatedAt'>>): string => {
  const { id: _id, generatedAt: _at, ...body } = m;
  return canonicalJson(body);
};

export type Orientation = 'landscape' | 'portrait';
export type Capability = 'canvas' | 'webgl' | 'audio';
export type Sha256 = string;

// ---------------------------------------------------------------- templates

export type ScalarFieldDef =
  /**
   * Text. `maxMarks` bounds the combining marks (accents, vowel signs, tone marks) on any one character, a grapheme
   * cluster: Zalgo text stacks dozens, whose ink stands far past its line, over whatever is near (#230). `cut`, on a
   * list row's text with a `maxLength`, says a table row's longer text is cut to fit at a word, with an ellipsis,
   * rather than the row left out (`tableItems`, #732): for text a cut leaves meaning the same, such as a name or a
   * description, never a price, allergens, hours or a code.
   */
  | { type: 'text'; label: string; default?: string; maxLength?: number; maxMarks?: number; cut?: boolean }
  | { type: 'number'; label: string; default?: number; min?: number; max?: number /** Counted from `min`, or from 0 without one. */; step?: number }
  | { type: 'boolean'; label: string; default?: boolean }
  | { type: 'color'; label: string; default?: string }
  | { type: 'select'; label: string; options: string[]; default?: string }
  /**
   * A web address people type, such as a QR code's: `https:` only, at most `MAX_URL_BYTES`, or empty for none. `maxBytes`
   * bounds its UTF-8 bytes, which is what a QR code holds: some characters use more than one byte (#230).
   */
  | { type: 'url'; label: string; default?: string; maxLength?: number; maxBytes?: number }
  /** A calendar day, `YYYY-MM-DD`; `min` and `max` are days too. */
  | { type: 'date'; label: string; default?: string; min?: string; max?: string }
  /**
   * A wall time, `YYYY-MM-DDTHH:mm`, with no zone or offset; `min` and `max` are wall times too.
   * The template reads it in the screen's time zone (the SDK's `wallTime`), so "Friday 18:00"
   * means 18:00 where each screen is, as a person means it, whichever zone the editor is in. An
   * instant would tie the spot to one zone, and every screen elsewhere would count to another hour.
   */
  | { type: 'datetime'; label: string; default?: string; min?: string; max?: string };

/**
 * The most a `url` field holds, in bytes of UTF-8 (the form a QR code carries it in), whatever its
 * `maxLength`. A QR code at error correction M carries at most 2,331 bytes (version 40), so every
 * address a spot may hold can be drawn.
 */
export const MAX_URL_BYTES = 2048;

/** Field types a list row (`FieldDef` of type `list`) may declare: any scalar, or an optional image (`NewsImage`). */
export type ListItemFieldDef = ScalarFieldDef | { type: 'image'; label: string };

/** The most a template may say it draws an image across, in CSS px of a 1080p screen, either way. */
export const MAX_IMAGE_BOX = 4096;

/**
 * The most a rendition chosen by an image field's `portraitBox` may be drawn larger than it is: the News
 * template's rule for photos, past which they look soft (docs/template-spec.md).
 */
export const PORTRAIT_BOX_UPSCALE = 1.25;

export type FieldDef =
  | ScalarFieldDef
  | {
      type: 'image';
      label: string;
      /**
       * The largest box the template draws this image in on a portrait screen (1080x1920), at any moment of the
       * spot, transforms included, in CSS px. With it, a portrait screen gets the landscape rendition when that has
       * fewer pixels and covers this box drawn at most `PORTRAIT_BOX_UPSCALE` times its size, as a photo in a frame
       * does; without it, the portrait rendition, which covers the whole screen (#224).
       */
      portraitBox?: { w: number; h: number };
    }
  /** Repeating rows, such as menu items, calendar events or news stories. Each row holds scalar fields and optional image fields. */
  | { type: 'list'; label: string; item: Record<string, ListItemFieldDef>; maxItems?: number; default?: Record<string, unknown>[] };

/** `template.json`, written by the template author. */
export interface TemplateManifest {
  id: string;
  /** Semver. A published version never changes. */
  version: string;
  name: string;
  description?: string;
  fields: Record<string, FieldDef>;
  /** A spot may run for any length inside this range. */
  duration: { defaultMs: number; minMs: number; maxMs: number };
  orientations: Orientation[];
  /** Platform features the template needs beyond DOM and CSS. */
  uses: Capability[];
  /** CSS colour shown behind the template when it is scaled onto an orientation it does not support. */
  background: string;
  /** The frame protocol the bundle speaks. Set by the build, not the author; absent means 1. */
  protocol?: number;
  /** The fields a data source fills. Absent: every field is typed by people. */
  live?: LiveData;
}

/**
 * The kinds of feed a template's live fields come from: an Open-Meteo forecast (a JSON source),
 * a news (`rss`) or calendar (`ical`) feed, which the server converts to `NewsFeed` and
 * `CalendarFeed`, or a `table` (a CSV file or a JSON list, converted to `TableFeed`) whose rows
 * fill a list field through a `TableMapping`.
 */
export const LIVE_SOURCES = ['open-meteo', 'rss', 'ical', 'table'] as const;
export type LiveSource = (typeof LIVE_SOURCES)[number];

/** The units an Open-Meteo forecast is fetched in, as a weather template's unit fields write them. */
export const WEATHER_UNITS = { temperature: ['°F', '°C'], wind: ['mph', 'km/h'] } as const;

/** A binding's path: dot-separated keys, numbers indexing arrays. */
export const BINDING_PATH = /^[^.\s]+(?:\.[^.\s]+)*$/;

/**
 * One feed a template's live fields come from: its kind and each field's path in its snapshot.
 * The editor binds them to a source of that kind with these paths; the fields keep their values as
 * the fallback a screen shows without fresh data. Other fields are typed by people.
 */
export interface LiveSourceDef {
  source: LiveSource;
  /**
   * Field name to its path in the source's snapshot, as a `Binding` names it. A `table` source
   * fills list fields only, each at `rows` (`TABLE_ROWS_PATH`), mapped by the spot's binding.
   */
  fields: Record<string, string>;
  /** Open-Meteo: the text field naming the place, which starts as the place picked. */
  place?: string;
  /** Open-Meteo: the select fields that say which units the forecast is fetched in (`WEATHER_UNITS`). */
  units?: { temperature?: string; wind?: string };
}

/**
 * Which fields of a template are live data: one source, or from manifest schema 7 several by name
 * (#193), such as weather from Open-Meteo and headlines from a feed in one frame. Each named source
 * has a label, shown over its picker in the editor, and feeds its own fields: a field comes from
 * one source at most, and a field a source names as its place or units is one no source fills.
 * A spot binds each field to a data source of its own, so the sources go stale apart.
 */
export type LiveData = LiveSourceDef | { sources: Record<string, LiveSourceDef & { label: string }> };

/** A template's live sources by name. The one source of a template that declares one is named `source`. */
export const liveSources = (live: LiveData): Record<string, LiveSourceDef & { label?: string }> => ('sources' in live ? live.sources : { source: live });

/** Who owns a template: `base` for the platform's own, otherwise the org's id. */
export type TemplateOwner = 'base' | (string & {});

/**
 * How a manifest and its spots refer to one template version: `<owner>/<id>@<version>`. The owner
 * keeps a base template and an org's template with the same id and version apart.
 */
export const templateKey = (m: Pick<TemplateManifest, 'id' | 'version'>, owner: TemplateOwner = 'base') => `${owner}/${m.id}@${m.version}`;

/** Whether a template key (`templateKey`) names a base template, the platform's own. */
export const isBaseTemplateKey = (key: string) => key.startsWith('base/');

/**
 * The bundle hashes of a manifest's base templates. Their bytes live under the shared R2 prefix,
 * every other file under the org's (the device blob route, the `/admin` upload).
 */
export const baseTemplateHtml = (m: { templates?: ScreenManifest['templates'] }): Set<Sha256> =>
  new Set(
    Object.entries(m.templates ?? {})
      .filter(([key]) => isBaseTemplateKey(key))
      .map(([, t]) => t.html),
  );

/** Budgets a built template bundle must meet. Measured on a Raspberry Pi 4 at 1080p 60 Hz. */
export const TEMPLATE_BUDGET = {
  /** Size of the single built HTML file, fonts included. */
  maxBundleBytes: 600_000,
  /** From `init` to `ready`. */
  maxReadyMs: 500,
  maxDroppedFramePct: 1,
  maxFrameMs: 50,
  /** DOM elements animating at the same moment. Use one canvas for anything denser. */
  maxAnimatedElements: 50,
} as const;

/**
 * The one video profile screens accept. Measured on a Raspberry Pi 4: 1080p30 H.264 plays on the
 * hardware decoder with about 1% of frames dropped; 1080p60 drops about 18% of its frames.
 *
 * Written in the terms of the H.264 sequence parameter set (SPS), which an MP4 header carries, so
 * `packages/media-check` can check it without decoding. `sf build` checks the same rules from
 * ffprobe's report. A value that cannot be read fails the check.
 */
export const VIDEO_SPEC = {
  /** H.264 in an MP4 (`avc1` sample entry, the SPS in the header). */
  codec: 'h264',
  /**
   * SPS profile_idc: Baseline (66, Constrained Baseline included), Main (77), High (100). The
   * profiles for 10-bit, 4:2:2 and 4:4:4 (High 10 is 110) are left out: the Pi 4's decoder cannot play them.
   */
  profileIdcs: [66, 77, 100],
  /** SPS level_idc: 42 is level 4.2. ffprobe reports `level` the same way. */
  maxLevel: 42,
  /** SPS chroma_format_idc 1, 4:2:0. */
  chromaFormat: 1,
  /** Luma and chroma bit depth. */
  bitDepth: 8,
  /** SPS frame_mbs_only_flag 1: every picture is a whole frame, never interlaced fields. */
  progressive: true,
  /** The long side and the short side, so portrait video fits too. */
  maxWidth: 1920,
  maxHeight: 1080,
  /** Average frames per second. 29.97 counts as 30: up to half a frame over is allowed. */
  maxFps: 30,
  /** The video stream's average bits per second. */
  maxBitrate: 10_000_000,
  /**
   * The whole file. About 6.5 minutes at the full bit rate. Every screen stores the file, and the
   * browser hashes it in memory before upload.
   */
  maxBytes: 500_000_000,
} as const;

/** The largest frame a screen of each orientation draws. Images are never shipped bigger than this. */
export const SCREEN_BOX = { landscape: { w: 1920, h: 1080 }, portrait: { w: 1080, h: 1920 } } as const;
export type ScreenBox = { readonly w: number; readonly h: number };

/**
 * The cover rule for images: the smallest size that still covers the box, keeping the aspect
 * ratio, so a screen never decodes more pixels than it can show. An image that already fits
 * (one side within the box) keeps its size, and `scaled` is false. A 3840x2160 photo becomes
 * 1920x1080 for a landscape box and 3413x1920 for a portrait one.
 */
export function coverSize(width: number, height: number, box: ScreenBox): { width: number; height: number; scaled: boolean } {
  const scale = Math.min(1, Math.max(box.w / width, box.h / height));
  if (!(scale < 1)) return { width, height, scaled: false };
  return { width: Math.round(width * scale), height: Math.round(height * scale), scaled: true };
}

/**
 * The most pixels a screen will decode for one image: a 3840x2160 frame, about 33 MB as RGBA.
 * The cover rule alone lets one side run free (a 65,535x1,080 PNG has a side within the box and
 * would cost about 280 MB to decode), so this caps the area. Any photo from 16:9 to 2:1 scaled to
 * cover either box fits under it.
 */
export const MAX_IMAGE_PIXELS = 3840 * 2160;

/** Why an image of this size may not ship for the box; undefined when it may. Both the cover rule and the pixel cap. */
export function imageSizeProblem(width: number, height: number, box: ScreenBox): string | undefined {
  if (width * height > MAX_IMAGE_PIXELS) {
    const mp = (n: number) => (n / 1e6).toFixed(1);
    return `${width}x${height} is ${mp(width * height)} million pixels; a screen decodes at most ${mp(MAX_IMAGE_PIXELS)} million (3840x2160)`;
  }
  if (!(width <= box.w || height <= box.h))
    return `${width}x${height} is larger than a ${box.w >= box.h ? 'landscape' : 'portrait'} screen needs: scale it to cover ${box.w}x${box.h}`;
  return undefined;
}

/** Whether an image may ship for the box: at least one side within it (the cover rule), and no more than `MAX_IMAGE_PIXELS`. */
export const fitsScreenBox = (width: number, height: number, box: ScreenBox) => imageSizeProblem(width, height, box) === undefined;

/**
 * The size in pixels of the sample of a `width`x`height` image (`ManifestFile.sample`): a column
 * per `IMAGE_SAMPLE_CELL` of its width, a row per cell of its height for its darkest pixels, and as
 * many again for its lightest.
 */
export const imageSampleSize = (width: number, height: number) => ({
  width: Math.ceil(width / IMAGE_SAMPLE_CELL),
  height: 2 * Math.ceil(height / IMAGE_SAMPLE_CELL),
});

/**
 * Code a template author may not write. Templates run with every request blocked, but the policy
 * cannot stop a frame navigating itself, and these never belong in a template anyway. Checked
 * against the author's own files, not the bundled SDK.
 */
export const FORBIDDEN_TEMPLATE_CODE: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b/,
    reason: 'templates may not make network requests; bind to a data source instead',
  },
  { pattern: /\bimport\s*\(/, reason: 'templates may not load code at run time' },
  {
    // Bare `location.x` / `location =` and `window.location`, but not a data field such as `event.location`.
    pattern:
      /(?<![.\w$])location\s*(?:[.[]|=(?!=))|\b(?:window|document|self|globalThis)\s*\.\s*location\b|\bwindow\.open\b|(?<![.\w$])(?:top|parent|opener)\s*\./,
    reason: 'templates may not navigate or reach outside their frame',
  },
  { pattern: /["'(=]\s*(?:https?:)?\/\/[a-z0-9]/i, reason: 'a template may not refer to anything on the network' },
  // The player's policy runs only the bundle's own scripts (Template containment in docs/architecture.md).
  {
    // An `on…=` attribute in markup, in a file or in a string, or set with setAttribute; not a property such as `img.onload = f`.
    // Tried only from a `>` or the start, to the first `<letter` after it: a later `<` before the next `>` sees no more
    // of the text, so trying each one again would make a long run without `>` cost its length squared.
    pattern: /(?:^|>)[^<>]*(?:<(?![a-z])[^<>]*)*<[a-z][^>]*\son[a-z]+\s*=|\bsetAttribute\(\s*["'`]on[a-z]/i,
    reason: 'inline event handlers do not run in a template; use addEventListener',
  },
  { pattern: /\bjavascript:/i, reason: '`javascript:` URLs do not run in a template' },
];

/**
 * What every classic inline script of a built template starts with, exactly (`sf build` emits it).
 * The player puts its WebRTC guard right after these bytes and lets no other script run, so it never
 * parses a template's code (Template containment in docs/architecture.md).
 */
export const TEMPLATE_SCRIPT_START = '"use strict";';
/**
 * CSS a template may not ship, checked on the bundle. `backdrop-filter` was measured as too slow on
 * the baseline device. An `@import` in the author's `style.css` is fine (the look kit's is one):
 * the build inlines it, so one left in the bundle would be fetched at run time.
 */
export const FORBIDDEN_CSS: { pattern: RegExp; reason: string }[] = [
  { pattern: /backdrop-filter\s*:/i, reason: '`backdrop-filter` drops about a fifth of frames over moving content' },
  { pattern: /@import\b/i, reason: 'stylesheets must be bundled, not imported at run time' },
];

/** The checks a built template is put through, by `sf build` and again by the server. */
export const TEMPLATE_CHECKS = ['manifest', 'forbidden-css', 'size', 'network', 'source-code', 'scripts'] as const;
export type TemplateCheckName = (typeof TEMPLATE_CHECKS)[number];

/** The result of `checkTemplateBundle`. The server stores it on the template version. */
export interface TemplateCheckReport {
  ok: boolean;
  /** Bytes of the built HTML file. */
  bundleBytes: number;
  checks: { check: TemplateCheckName; ok: boolean; problems: string[] }[];
  /**
   * Findings that do not stop a template shipping: colour literals outside a `var(--sf-*)`
   * fallback (`brandColourWarnings`). Absent on reports stored before the lint existed.
   */
  warnings?: string[];
  /**
   * The runtime check, which the server adds to an org template's report. Absent on base
   * templates (CI checks those) and on reports stored before the check existed.
   */
  runtime?: TemplateRuntimeReport;
}

/**
 * The runtime check of a template (`apps/template-check`): its bundle rendered in headless
 * Chromium, in the player's sandbox and policy, in a container with no network, at 1920x1080 in
 * each orientation it supports, with example data. Each request or navigation it attempts, an
 * uncaught error, a failed prepare and no `ready` within the player's limit is a problem.
 */
export interface TemplateRuntimeReport {
  ok: boolean;
  /** Sentences, such as `requested https://example.com/x (blocked)`. */
  problems: string[];
  /** What rendered it: the runner image (pinned by digest when deployed) and the browser. */
  runner: { image: string; browser: string };
  /** One per orientation the template supports. */
  renders: TemplateRender[];
  /** What the check cost, in ms: starting the container (0 when it was running) and the check in it. */
  cost: { startMs: number; checkMs: number };
}

/**
 * Template source sent for the server to build (`submit_template_source`, M4-14): the starter's four files, as text,
 * at most `maxBytes` in all. It imports only `imports` (the SDK with its subpaths, and the frame contract): it is built
 * in the org's check container with no network and no install step, so there is nothing else to import.
 */
export const TEMPLATE_SOURCE = {
  files: ['template.json', 'index.html', 'style.css', 'main.ts'],
  maxBytes: 128_000,
  imports: ['@signforge/template-sdk', '@signforge/contract/frame'],
} as const;

/**
 * What the check container's build of submitted source answers (`apps/template-check`, `POST /build`): the built
 * template, or each problem that stopped it (a build error, an import outside `TEMPLATE_SOURCE.imports`, the lint).
 */
export interface TemplateBuildResult {
  ok: boolean;
  problems: string[];
  /** The manifest with the bundled SDK's protocol, the one HTML file, and the sources as sent. Null when not ok. */
  built: { manifest: TemplateManifest; html: string; sources: Record<string, string> } | null;
  /** In ms: starting the container (0 when it was running) and the build in it. */
  cost: { startMs: number; buildMs: number };
}

export interface TemplateRender {
  orientation: Orientation;
  viewport: { width: number; height: number };
  /** From `init` to `ready`, as the page around the template saw it; null when it never came. */
  readyMs: number | null;
  /**
   * The first second of play, counted in the template's own frame, so the template could skew
   * it: information, not a gate. The frame budgets are measured on the Pi. Null when it never played,
   * or played but drew no second of frames (wedged in `play`), which the check refuses.
   */
  frames: { count: number; longestMs: number } | null;
}

/** Named colours the lint knows. Not the whole CSS list: the ones a template is likely to write. */
const NAMED_COLOURS =
  /\b(?:white|black|red|green|blue|yellow|orange|purple|pink|gray|grey|silver|navy|teal|maroon|olive|lime|aqua|cyan|magenta|fuchsia|gold|brown|indigo|violet|beige|ivory|coral|salmon|tomato|crimson|khaki)\b/gi;
const COLOUR_FUNCTION = /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/gi;
/** Properties where a bare word may be a colour; anywhere else `white` could be a name. */
const COLOUR_PROPERTY = /color|background|border|outline|shadow|fill|stroke|text-decoration|column-rule|^--/i;

/** Just past the `)` that balances the `(` at `open` in `text`, or the end of `text` when none does. */
function callEnd(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++;
    else if (text[i] === ')' && --depth === 0) return i + 1;
  }
  return text.length;
}

/** `text` with every `name(...)` call (balanced) replaced by spaces, so offsets stay put. */
function blankCalls(text: string, name: RegExp): string {
  let out = '';
  for (const m of text.matchAll(name)) {
    // A call inside one already blanked closes inside it too; scanning it again would be quadratic.
    if (m.index < out.length) continue;
    out += text.slice(out.length, m.index) + ' '.repeat(callEnd(text, m.index + m[0].length - 1) - m.index);
  }
  return out + text.slice(out.length);
}

/**
 * The brand colour lint's limits: an author needs the first few warnings, and a stylesheet of nested or unclosed calls
 * would otherwise make a report its length squared (#446). Past `warnings`, one more says how many were left out.
 */
const COLOUR_LINT = { warnings: 20, quote: 80 };
const clip = (text: string) => (text.length > COLOUR_LINT.quote ? `${text.slice(0, COLOUR_LINT.quote - 1)}…` : text);

/**
 * The brand colour lint: colours in a template's CSS should come from `var(--sf-*)` or be built on
 * one (`color-mix()`, gradients), with a literal only as the fallback inside `var()`, so the
 * template follows the screen's brand kit and still renders without one. A literal elsewhere is a
 * warning, not a failure. The shipped templates have none: shades are the kit's background mixed
 * with `transparent`, and colours that are no brand role are mixes of tokens with literal fallbacks.
 * Reads `.css` sources and the `<style>` elements of `.html` sources.
 */
export function brandColourWarnings(sources: Record<string, string>): string[] {
  const warnings: string[] = [];
  let more = 0;
  for (const [name, text] of Object.entries(sources)) {
    let css: string;
    if (name.endsWith('.css')) css = text;
    else if (name.endsWith('.html')) {
      // Everything outside <style> becomes blank, newlines kept, so line numbers stay the file's.
      const blank = (t: string) => t.replace(/[^\n]/g, ' ');
      css = '';
      let at = 0;
      // An element opens at the first `>` after `<style` and closes at the next `</style>`. Once one cannot close,
      // no later one can, so the scan stops there rather than trying each `<style` to the end.
      const opening = /<style/gi;
      const closing = /<\/style>/gi;
      for (let open = opening.exec(text); open; open = opening.exec(text)) {
        const body = text.indexOf('>', opening.lastIndex) + 1;
        if (body === 0) break;
        closing.lastIndex = body;
        const close = closing.exec(text);
        if (!close) break;
        css += blank(text.slice(at, body)) + text.slice(body, close.index);
        at = close.index;
        opening.lastIndex = closing.lastIndex;
      }
      css += blank(text.slice(at));
    } else continue;
    // A comment closes by the last `*/` or not at all, so the rest is left alone rather than searched from each `/*`.
    const commentsEnd = css.lastIndexOf('*/') + 2;
    css = css.slice(0, commentsEnd).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')) + css.slice(commentsEnd);
    // A declaration ends at `;` or `}` and holds none of `;{}`, so each piece between them has at most one: the first
    // `name:` in it. Matching piece by piece keeps a piece with none from being searched again from each character.
    let line = 1;
    let counted = 0;
    let from = 0;
    for (const stop of css.matchAll(/[;{}]/g)) {
      const piece = css.slice(from, stop.index);
      const offset = from;
      from = stop.index + 1;
      if (stop[0] === '{') continue;
      const d = /(?<![-\w])([-\w]+)\s*:\s*([\s\S]+)/.exec(piece);
      if (!d) continue;
      const prop = d[1]!;
      const value = blankCalls(blankCalls(d[2]!, /\bvar\(/gi), /\burl\(/gi);
      const found: { at: number; text: string }[] = [];
      for (const m of value.matchAll(/#[0-9a-f]{3,8}\b/gi)) found.push({ at: m.index, text: m[0] });
      const calls = blankCalls(value, COLOUR_FUNCTION);
      // Each call to its own `)`; one nested in it is part of its text, not another literal.
      let end = 0;
      for (const m of value.matchAll(COLOUR_FUNCTION)) {
        if (m.index < end) continue;
        end = callEnd(value, m.index + m[0].length - 1);
        found.push({ at: m.index, text: d[2]!.slice(m.index, end).trim() });
      }
      if (COLOUR_PROPERTY.test(prop)) for (const m of calls.matchAll(NAMED_COLOURS)) found.push({ at: m.index, text: m[0] });
      line += css.slice(counted, offset + d.index).split('\n').length - 1;
      counted = offset + d.index;
      for (const f of found.sort((a, b) => a.at - b.at)) {
        if (warnings.length < COLOUR_LINT.warnings)
          warnings.push(`${name}:${line}: literal colour ${clip(f.text)} in ${clip(prop)}; use var(--sf-*) with it as the fallback`);
        else more += 1;
      }
    }
  }
  if (more) warnings.push(`and ${more} more literal colour${more === 1 ? '' : 's'}`);
  return warnings;
}

// ------------------------------------------------------------ frame protocol
// The player and a template talk only through postMessage. The template runs in a
// sandboxed frame with no network and no storage; everything it needs arrives in `init`.
//
// Lifecycle:  loaded -> init -> ready -> play -> stop
// Updating a template already on screen (the editor's preview) never re-sends `init` over the old
// state. Protocol 2: the player sends `reset`; the SDK stops the template, restores the document as
// it loaded, and sends `loaded` again, and the usual `init` follows. (An `init` that arrives without
// a `reset` is handled the same way.) Protocol 1: the player reloads the frame.

/**
 * Time as the screen knows it. A screen corrects its clock from server time (a Pi has no
 * battery-backed clock), and a template must show that time, not the device's: the SDK's `now()`.
 */
export interface FrameClock {
  /** The corrected time when `init` was sent, in ms since the epoch. */
  now: number;
  /** Add to `Date.now()` for the corrected time. */
  offsetMs: number;
}

export interface FrameFont {
  family: string;
  /** Each file as a Blob: an object URL made by the player would not resolve in the opaque-origin frame. */
  files: { weight: number; style: 'normal' | 'italic'; data: Blob }[];
}

/** The screen's brand, resolved for one spot. Absent: the template draws with its own fallbacks. */
export interface FrameTheme {
  colors: BrandColors;
  shape: BrandShape;
  /** A missing font means the template's own. */
  fonts: { display?: FrameFont; body?: FrameFont };
  logo?: { onDark: Blob; onLight?: Blob };
}

export interface InitPayload {
  data: Record<string, unknown>;
  /**
   * Image fields, by field name; under `sampleAsset(field)` the sample of a field's image when
   * its file has one (`ManifestFile.sample`); and under `rowAsset(field, index, prop)` (and
   * `rowAsset(field, index, prop, 'thumb')`) a list row's image blobs when held. The SDK turns
   * each into an object URL.
   */
  assets: Record<string, Blob>;
  /** How long this play lasts. The template fits its outro to it. */
  durationMs: number;
  orientation: Orientation;
  viewport: { width: number; height: number };
  /** The screen's IANA time zone and locale. Use these, not the device's, for anything shown. */
  timezone: string;
  locale: string;
  /** Protocol 2. */
  clock: FrameClock;
  /** Protocol 2. */
  theme?: FrameTheme;
  /**
   * Protocol 2: the bound fields playing their static fallback in `data` (#225), because their source is missing, its
   * snapshot is stale (`DataSnapshot.staleS`), or its value did not fit. A bound field not named here plays live data;
   * a field with no binding is never named. Absent from players before #225: read it as none. It holds for the whole
   * play: `data` is resolved once, at `init`, so a source that goes stale mid-play changes nothing until the next one.
   */
  fallback?: string[];
}

export type HostMessage =
  | ({ sf: number; type: 'init' } & InitPayload)
  | { sf: number; type: 'play' }
  | { sf: number; type: 'stop' }
  /** Protocol 2: stop, restore the document as loaded, and answer `loaded`. */
  | { sf: number; type: 'reset' };

/**
 * A template drew these fields' text at `scale` of its size, 0 to 1, to fit them (#456). Sent after `ready`, and again
 * whenever the fit changes; a field's latest report wins, and 1 says it fits at full size. Not an error: playback never
 * changes for it. The editor's preview relays it, and the spot editor warns on a field reported below 0.6.
 */
export interface TemplateFit {
  fields: string[];
  scale: number;
}

export type TemplateMessage =
  | { sf: number; type: 'loaded' }
  | { sf: number; type: 'ready' }
  | { sf: number; type: 'error'; message: string }
  | ({ sf: number; type: 'fit' } & TemplateFit);

// ---------------------------------------------------------------------- brand
// A brand kit is the org's look, chosen per screen and frozen into the manifest at publish.
// Template fields may default to a token (`"$brand.accent"`); the compiler resolves those into
// plain values, so a spot's data never holds a token.

export const BRAND_COLORS = ['primary', 'onPrimary', 'accent', 'onAccent', 'background', 'surface', 'text', 'muted'] as const;
export type BrandColor = (typeof BRAND_COLORS)[number];
export type BrandColors = Record<BrandColor, string>;
export const BRAND_SHAPES = ['square', 'soft', 'round'] as const;
export type BrandShape = (typeof BRAND_SHAPES)[number];

/** A field default of `$brand.<colour>` names a brand colour; the compiler replaces it. */
export const BRAND_TOKEN = /^\$brand\.([A-Za-z]+)$/;

export interface BrandFont {
  /** Catalogue key, `<owner>/<id>`: `base/inter`. Only `base` fonts exist for now. */
  id: string;
  family: string;
  /** WOFF2 files, listed in the manifest's `files`. */
  files: { weight: number; style: 'normal' | 'italic'; file: Sha256 }[];
}

/** One screen's brand kit, as the manifest carries it. */
export interface BrandKit {
  id: string;
  colors: BrandColors;
  shape: BrandShape;
  fonts: { display?: BrandFont; body?: BrandFont };
  /** SVG or PNG. */
  logo?: { onDark: Sha256; onLight?: Sha256 };
}

// ------------------------------------------------------------------ live data
// A data source is a feed the server polls. Screens never call the feed themselves: from
// the API they get snapshots on each sync (`SyncResponse.snapshots`); static content has them at
// `data/<id>.json` beside the manifest. A screen keeps the last good one on disk and reads bound
// fields from it each time a spot starts, while it is fresher than its `staleS`.

export interface DataSource {
  id: string;
  /**
   * Retired: no screen polls by it any more (snapshots come on sync, and static content checks
   * every source each minute). Kept, as the server's poll interval, because players built before
   * M3-23 require it; it goes with the next manifest schema.
   */
  refreshS: number;
}

/** A snapshot's `data`, as JSON in UTF-8, is at most this many bytes. The server refuses a larger feed. */
export const MAX_SNAPSHOT_BYTES = 65_536;

/**
 * A snapshot the server has not confirmed (`checkedAt`) for this long is stale, unless it says sooner
 * (`DataSnapshot.staleS`): a screen plays the spot's static fallback rather than old data. The poller backs off to 6
 * hours on failure, so a source gets several tries before its screens fall back. A snapshot with no `checkedAt` a
 * screen can read is stale. A screen whose clock it does not trust (its corrected time before the player's build or its
 * last sync, such as a reboot that lost the time: docs/architecture.md, Player, Clock) cannot tell a snapshot's age: one with a shorter `staleS` is stale then, and any other is judged by
 * this day as before, so a screen restarted with no network keeps its menu.
 */
export const SNAPSHOT_STALE_MS = 24 * 3_600_000;

export interface DataSnapshot {
  id: string;
  /**
   * The content's version: it increases every time the source's data changes, and only then, so a
   * screen keeps the newest snapshot whichever order they arrive in (a first-load fetch and a sync
   * can cross). The server uses the time the changed data was fetched, in ms since the epoch; it
   * tells a change by the hash of the data, which stays on the server.
   */
  version: number;
  /** When this content was first fetched. */
  fetchedAt: string;
  /** When the server last saw the feed still say this. Staleness counts from it. */
  checkedAt: string;
  data: unknown;
  /**
   * How long, in seconds, this snapshot stays current on a screen with no newer `checkedAt` (#624): past it, the screen
   * plays the spots' fallback, which they can say is not current (`InitPayload.fallback`). The server sets it from the
   * source as it is now, its kind and its poll interval, so a change to either reaches screens on their next sync with
   * no publish: a calendar's is minutes. Absent, `SNAPSHOT_STALE_MS`; at most that, at least a minute.
   */
  staleS?: number;
}

/**
 * Feeds that are not JSON are converted on the server into these shapes, so a template binds
 * to the same paths whichever calendar or news service the data came from.
 */
export interface CalendarFeed {
  /** Upcoming events, soonest first. */
  events: {
    title: string;
    /** `YYYY-MM-DD` for an all-day event, otherwise an ISO 8601 instant. */
    start: string;
    end: string;
    allDay: boolean;
    location: string;
    /**
     * Who booked it: the ORGANIZER's display name (its CN), or `''`. Never the address, which a
     * screen in a corridor would show to everyone passing: a name holding an `@` (a CN that is an
     * address, or `Name <address>`) is `''` too. A connector maps the display name by the same rule
     * (Google `organizer.displayName`, Graph `organizer.emailAddress.name`), never the address.
     */
    organizer: string;
  }[];
}
export interface NewsFeed {
  title: string;
  /**
   * The feed's language as it declares it (RSS `<language>`, Atom `xml:lang`), a BCP 47 tag such as
   * `fr-FR`, or `''` when it declares none. A template writes the feed's own words, such as an
   * age label, in it, and in the screen's locale when it is empty. Always present, so a spot can
   * bind it whatever the feed.
   */
  language: string;
  /**
   * Newest first. `summary` is the story's description (RSS `description`, Atom `summary` or else
   * `content`) as plain text, at most `NEWS_SUMMARY_MAX` characters, cut with "…" on a word, or between
   * letters when no space keeps most of the limit (unspaced Chinese or Japanese); absent when the feed
   * has none or it only repeats the title. Players and templates before it ignore it.
   */
  items: { title: string; published: string; source: string; summary?: string; image?: NewsImage }[];
}

/** The longest `NewsFeed` item `summary`, in characters: two or three lines under a lead headline. */
export const NEWS_SUMMARY_MAX = 240;

/**
 * A story's photo as a screen gets it: the server's checked copy of the image the feed names,
 * stored by hash in the org's storage, as an uploaded image is. The feed's own URL never reaches a
 * screen. Only the first stories of a feed have one, and only once the server has fetched it: a
 * story without one plays as a story with no photo. A screen that does not hold the files plays it
 * the same way. Players before this field ignore it, as they ignore any property a list's item
 * does not define.
 */
export interface NewsImage {
  /**
   * The photo for the lead slot: the fetched JPEG or WebP itself when it already fits within 1.25×
   * `SCREEN_BOX.landscape` and the server's pass-through byte cap, otherwise scaled to cover
   * `SCREEN_BOX.landscape` (never larger than the feed's; JPEG stays JPEG, any other type becomes
   * WebP). No contrast sample is stored: templates put text over feed photos behind a scrim.
   */
  file: Sha256;
  /**
   * A small copy for a list row, scaled to cover `NEWS_THUMB_BOX`, of the same type; equal to
   * `file` when the photo already fits `NEWS_THUMB_BOX`.
   */
  thumb: Sha256;
}

/** The box a story's thumbnail (`NewsImage.thumb`) covers: a list row's picture, a quarter of a landscape screen's width. */
export const NEWS_THUMB_BOX = { w: 480, h: 270 } as const;

/**
 * A CSV file or a JSON list of objects, as the server converts a `csv` or `json-table` source.
 * `columns` in the file's order (a CSV's header row; for JSON every key, in the order first
 * seen); each row has one cell per column, `''` where it had none. CSV cells are text as written,
 * so "$4.50" and "02134" keep their form; JSON numbers stay numbers.
 */
export interface TableFeed {
  columns: string[];
  rows: (string | number)[][];
}

/** A table binding's path: the rows of a `TableFeed`. */
export const TABLE_ROWS_PATH = 'rows';

/**
 * How a table's rows fill a list field (`Binding.table`). Each row becomes an item: the column
 * named for each item property fills it, converted to the property's type (a number written as
 * text in the screen's locale, as a price: 4.5 is "4.50"; a select matched to its options in any
 * case). A property with no column takes its default. A row that does not fit the item, or leaves
 * a property with no default empty, is left out; when every row the filter keeps is left out, the
 * binding has no value, so the last good snapshot or the fallback stays. The rows kept are
 * filtered, then sorted, then cut to the field's `maxItems`.
 */
export interface TableMapping {
  /** Item property to the column that fills it. Every property without a default needs one. */
  columns: Record<string, string>;
  /** Only rows whose cell in `column` is `equals`, ignoring case and surrounding spaces: `section` = `Mains`. */
  filter?: { column: string; equals: string };
  /** Rows in the order of `column`: numbers by value, text in the screen's locale with its digits as numbers. Absent: the file's order. */
  sort?: { column: string; descending?: boolean };
}

export interface Binding {
  source: string;
  /** Dot path into the snapshot's data. Numbers index arrays: `daily.temperature_2m_max.0`. With `table`, `rows`. */
  path: string;
  /** A list field filled from a `TableFeed`'s rows. From manifest schema 4. */
  table?: TableMapping;
}

/**
 * A spot draft's fields that still hold its template's sample copy, untouched (#360): what New spot
 * started it with (a text's default, a list's default rows), never worked out from values later.
 * `texts` names the text fields; `lists` gives each list field, row by row, the cells not edited yet
 * (a row is sample while any are). A saved edit of a field, or binding it to a source, takes it
 * out; a spot made any other way, or before #360, has none. It never reaches a screen: a publish
 * that would put a spot with any live is refused (`sample_text`) unless a person allows it.
 */
export interface SampleFields {
  texts: string[];
  lists: Record<string, string[][]>;
}

// ------------------------------------------------------------ screen manifest

/**
 * How one spot gives way to the next.
 *  cut        instant. Templates animate their own intro and outro, so this already looks smooth.
 *  fade       out to black, then in: one spot on screen at a time. Cheap on any device.
 *  crossfade  both spots on screen at once while one fades over the other. Costs double the GPU
 *             work for its length: about 10% dropped frames on a Raspberry Pi 4.
 */
export type Transition = { type: 'cut' } | { type: 'fade'; ms: number } | { type: 'crossfade'; ms: number };

interface SpotBase {
  id: string;
  name: string;
  /** Any length. For a template spot it must sit inside the template's range. */
  durationMs: number;
}
export type Spot =
  | (SpotBase & {
      kind: 'template';
      template: string;
      /** Static values. For a bound field this is the fallback. */
      data: Record<string, unknown>;
      assets: Record<string, Sha256>;
      /** Fields that take their value from a data source, by field name. */
      bindings?: Record<string, Binding>;
    })
  | (SpotBase & { kind: 'image'; file: Sha256; fit: 'cover' | 'contain' })
  | (SpotBase & { kind: 'video'; file: Sha256; fit: 'cover' | 'contain' })
  | (SpotBase & { kind: 'url'; url: string });

export interface Playlist {
  id: string;
  name: string;
  transition: Transition;
  items: { spot: string }[];
}

/** What a schedule entry is aimed at. More specific wins a priority tie (`ScheduleEntry`). */
export type TargetLevel = 'org' | 'group' | 'screen';

/**
 * Where entries that apply overlap, the highest `priority` plays; of equal priority the more
 * specific target; then the later `startsAt` (an entry without one counts as earliest), so the
 * newest of two takeovers wins; then the one later in the manifest's `schedule`, which lists a
 * screen's entries in the order they were added: of two tied on everything, the one added later
 * plays, and an edit keeps an entry's place (owner, 2026-12-04, #811). An entry whose
 * playlist the manifest lacks never applies: a stored manifest is played even when this release's
 * validator would refuse it (docs/architecture.md, Last known good).
 */
export interface ScheduleEntry {
  id: string;
  playlist: string;
  priority: number;
  target: TargetLevel;
  /** Inclusive local dates, `YYYY-MM-DD`, in the screen's time zone. */
  startDate?: string;
  endDate?: string;
  /** 0 = Sunday. Omitted means every day. */
  days?: number[];
  /**
   * Local `HH:MM`. `from` is inclusive, `to` exclusive; a missing `from` is 00:00 and a missing `to`
   * 24:00. A window with both, whose `to` is at or before its `from`, crosses midnight, and its part
   * after midnight belongs to the day and date it started on; so `from` equal to `to` runs
   * until the clock reads `from` again on the next date: 24 hours, or 23 or 25 across a daylight-saving change
   * (owner, 2026-12-03). Only a window with both crosses midnight: one with only
   * `to: '00:00'`, or only `from: '24:00'`, never plays. `from: '24:00'` is the end of its day, so with
   * a `to` its window is only the next morning's part, before `to`: Monday's 24:00–02:00 plays from
   * 00:00 to 02:00 on Tuesday, as Monday's.
   *
   * A window is one span per local date across a daylight-saving change (owner, 2026-12-04, #808). It starts the
   * first moment the screen's clock reads `from` or later on that date, and ends the first moment after that when the
   * clock reads `to` or later (on the next date, for a window that crosses midnight). Where the clock goes back and
   * repeats an hour, a window plays once: in New York, 01:00–01:30 plays only the first 01:00–01:30, 00:00–01:30 ends
   * at the first 01:30, and 01:30–03:00 plays on through the repeated hour until 03:00. Where it jumps forward, a
   * window starts or ends at the jump when its edge is in the time skipped, and one wholly inside it does not play that
   * day: 02:30–04:00 starts at 03:00, 00:00–02:30 ends at the jump, and 02:00–02:30 does not play.
   */
  from?: string;
  to?: string;
  /**
   * Absolute bounds, ISO 8601 instants, on top of the local dates and window: `startsAt` inclusive,
   * `endsAt` exclusive. An entry with `endsAt` is a takeover: it ends on time whatever the screen's
   * time zone and with the network down, and when the takeover that wins changes (one published,
   * starting or ending) the player ends the spot on screen at once instead of at its end. A screen
   * that does not trust its clock skips any entry with either bound rather than risk running a
   * takeover forever, except a takeover whose playlist plays only base `alert` spots (owner, #200):
   * an alert that is live is not held back. It plays while the earliest the real time can be (the
   * player's build or its last sync, plus the time the screen has run since) is at or after its
   * `startsAt` and before its `endsAt`, whatever its local window, days and dates say, since the
   * local time is unknown and an alert is safety content (owner, 2026-12-03). So one published to
   * start at once plays, one scheduled for later waits until it has surely started, and one surely
   * over stops, offline too; the first sync that makes the clock trusted again ends it on time. An
   * entry without bounds follows its window on that clock as on a trusted one.
   */
  startsAt?: string;
  endsAt?: string;
}

/** One file of a manifest. */
export interface ManifestFile {
  size: number;
  type: string;
  /**
   * An opaque raster image's sample, a file listed in the same `files`: a PNG of the image's
   * darkest and lightest pixel (WCAG relative luminance) in each cell of `IMAGE_SAMPLE_CELL` by
   * `IMAGE_SAMPLE_CELL` pixels, the last row and column of cells cut by the image's edge. Its top
   * half has each cell's darkest pixel and its bottom half each cell's lightest, at the cell's place
   * (`imageSampleSize`). A template that measures text over the image reads it in place of decoding
   * the image again, which costs a Pi 4 100 ms or more of a prepare; `init` carries it beside the
   * image (`sampleAsset`), and a manifest names it only for an image a template spot shows
   * (`requiredFiles`). Made when the image is uploaded and by `sf build`; an image uploaded
   * before has none, and an image with any transparent pixel never has one, since what shows
   * through is known only where it plays.
   */
  sample?: Sha256;
}

/** Everything one screen needs. Immutable; a change produces a new manifest with a new id. */
/**
 * A daily window in the screen's time zone. A `to` at or before `from` crosses midnight and belongs to the day it starts on,
 * so `from` equal to `to` runs until the clock reads `from` again on the next date (owner, 2026-12-03). `24:00` is end of day. A dated display-hours exception is
 * stricter: its window must end after it starts, so it refuses equal edges and never crosses midnight. Across a
 * daylight-saving change a window is one span per date, as a schedule entry's is (`ScheduleEntry`'s `from`, #808).
 */
export interface TimeWindow {
  from: string;
  to: string;
}

/**
 * When the display is powered. Outside these hours the player stops drawing and the device puts
 * the panel in standby: over HDMI-CEC on a TV, and by turning the video signal off, which sends
 * a monitor to sleep. Content keeps syncing so the screen wakes up current. Absent: always on.
 */
export interface DisplayHours {
  /** Weekly hours. */
  weekly: (TimeWindow & { days: number[] })[];
  /** Dated exceptions such as holidays, in the screen's time zone. They replace the weekly hours for that date; no windows means off all day. Their windows stay within the date. */
  exceptions?: { date: string; on: TimeWindow[] }[];
}

export interface ScreenManifest {
  schema: number;
  /** SHA-256 of the rest of the manifest; see `canonicalJson`. */
  id: string;
  generatedAt: string;
  screen: { id: string; name: string; timezone: string; locale?: string; orientation: Orientation; displayHours?: DisplayHours };
  /** Every file the manifest refers to, fetched from `blobs/<sha256>` beside the manifest. */
  files: Record<Sha256, ManifestFile>;
  templates: Record<string, { manifest: TemplateManifest; html: Sha256 }>;
  spots: Record<string, Spot>;
  playlists: Record<string, Playlist>;
  dataSources: Record<string, DataSource>;
  /** In the order the entries were added, oldest first, then by id: of two otherwise tied, the one added later wins (#811). */
  schedule: ScheduleEntry[];
  /** Plays when no schedule entry applies, so a screen is never blank. */
  defaultPlaylist: string;
  /** The screen's brand kit, frozen at publish. Its fonts and logo are in `files`. Absent: templates use their own look. */
  brand?: BrandKit;
}

// ------------------------------------------------------------------- device API
// What a screen and the server say to each other, under /v1/device. See docs/backend-plan.md.

/**
 * What runs the player: a device with a supervisor (a Raspberry Pi), or a browser tab with none
 * (a test screen, opened from the CMS). A browser screen keeps its credential in the browser and
 * has no panel to power.
 */
export const SCREEN_KINDS = ['device', 'browser'] as const;
export type ScreenKind = (typeof SCREEN_KINDS)[number];

/** Codes are 6 of these 32 letters (about a billion codes): no 0/O, 1/I, so a code read off a screen types cleanly. */
export const PAIRING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_LENGTH = 6;

/**
 * A device API base a screen can be handed to (docs/proposals/screen-server.md): https, a dotted host name, an optional
 * port, and a path of plain segments, such as `https://signage.example.com/v1/device`. No user, query or fragment. The
 * host is a name a certificate can be issued for: no IP address (its last label would be a number), no bare name such
 * as `localhost`, and nothing under `.localhost`, which browsers send to the screen itself. Local dev is http, so never
 * one of these.
 */
export const DEVICE_API_BASE =
  /^https:\/\/(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+(?!localhost(?![A-Za-z0-9-]))[A-Za-z](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(:[0-9]{1,5})?(\/[A-Za-z0-9._~-]+)*$/i;

/** An Ed25519 public key as base64 SPKI DER, the form of the API's `PLAYER_RELEASE_PUBLIC_KEY`: 60 characters. */
export const RELEASE_PUBLIC_KEY = /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/;

/**
 * A screen's handoff key: the public half of an ECDSA P-256 key pair it made and keeps, as the raw uncompressed point
 * (65 bytes, the first 0x04) in base64url without padding, 87 characters.
 */
export const HANDOFF_KEY = /^B[A-Za-z0-9_-]{86}$/;
/** An ECDSA P-256 signature with SHA-256, as WebCrypto gives it (r then s, 64 bytes), in base64url: 86 characters. */
export const HANDOFF_SIGNATURE = /^[A-Za-z0-9_-]{86}$/;
/**
 * What a handed-off screen signs to collect its credential: this, then the `api` it is polling, exactly as `handed-off`
 * named it, a newline, and its code. The signature binds the poll to that one server and that one code, so a server
 * the screen was wrongly sent to holds nothing it can collect with elsewhere.
 */
export const HANDOFF_POLL_CONTEXT = 'signforge-pair-poll.v1\n';
/** 32 random bytes, or an HMAC-SHA256, in base64url: a handoff's `proof`, a vouch's `nonce` and its `answer`. */
export const PAIR_VOUCH_VALUE = /^[A-Za-z0-9_-]{43}$/;

/** `POST /v1/device/pair/start`. The screen says what it is; the claim makes a screen of that kind. An empty body is a device. */
export interface PairStartRequest {
  kind?: ScreenKind;
  /**
   * The screen's handoff key (`HANDOFF_KEY`), whose private half it keeps. Sent to the default pairing server, so a
   * server that claims the code elsewhere can give the screen its credential: the screen collects it there with a
   * signature only it can make (`PairPollRequest`). A new key pair for every `pair/start`, never one used before: a
   * public key proves nothing about who holds it. Absent: the code pairs only here.
   */
  handoffKey?: string;
}

/** `POST /v1/device/pair/start` */
export interface PairStartResponse {
  /** Shown on screen; the user types it into the CMS. */
  code: string;
  /** Secret, kept by the screen, to collect the credential. Never shown. */
  pollToken: string;
  expiresAt: string;
  /** The https page the screen's QR code opens: this server's CMS with the code, and a token a handoff can show. */
  pairUrl?: string;
}

/**
 * `POST /v1/device/pair/poll`. On the server the screen started on, the `pollToken` from `pair/start`. On the server a
 * `handed-off` answer named, the screen's `code`, its `handoffKey`, and its `signature` (`HANDOFF_SIGNATURE`) of
 * `HANDOFF_POLL_CONTEXT`, that server's `api`, a newline and the code.
 */
export type PairPollRequest = { pollToken: string } | { code: string; handoffKey: string; signature: string };

/** `POST /v1/device/pair/poll` */
export type PairPollResponse =
  | { status: 'waiting' }
  | { status: 'expired' }
  /**
   * Returned once. The credential is `sfd_<screenId>.<secret>`, sent as a bearer token on every device request.
   * `releaseKey`: the server's player release key, when it is not the one the screen's image carries. A screen pins
   * it only from the server it started on, or from one a `handed-off` with `withToken` sent it to.
   */
  | { status: 'paired'; screenId: string; credential: string; releaseKey?: string }
  /**
   * Another server claimed the code: poll its `pair/poll` at `api` (a `DEVICE_API_BASE`), signing with the handoff
   * key. A screen follows this once, and only from the server it started pairing on. It polls `api` until its code's
   * `expiresAt`, through `expired` too: that is the answer while a claim that failed after the handoff is retried.
   * `withToken`: the claiming server showed the token from the code's QR link, so its member scanned the screen and did
   * not guess the code. Only then does the screen keep a `releaseKey` from that server.
   */
  | { status: 'handed-off'; api: string; withToken: boolean };

/**
 * `POST /v1/device/pair/handoff`, server to server: a member of another server typed a code this server gave out.
 * `api` is the claiming server's device API base, where the screen will collect its credential. `token` is the one
 * in the code's `pairUrl`, when the member came from its QR code. `proof` (`PAIR_VOUCH_VALUE`) is a value only the
 * claiming server can make for this code, which it confirms when this server asks (`PairVouchRequest`).
 */
export interface PairHandoffRequest {
  code: string;
  api: string;
  token?: string;
  proof: string;
}

/** The answer to a handoff: the kind of screen showing the code, and its `handoffKey`, for the claiming server's own pairing. */
export interface PairHandoffResponse {
  kind: ScreenKind;
  handoffKey: string;
}

/**
 * `POST /v1/device/pair/vouch` on the server a handoff names as `api`, from the default pairing server: did you send
 * this handoff? `directory` is the asking server's device API base, as the handoff reached it. `nonce` is 32 random
 * bytes it made for this question (`PAIR_VOUCH_VALUE`). The claiming server answers only for a `proof` it made for
 * `code`, asked by the default server it sent that proof to, and refuses any other with 404.
 */
export interface PairVouchRequest {
  directory: string;
  code: string;
  proof: string;
  nonce: string;
}

/**
 * The claiming server's answer to a vouch: the HMAC-SHA256 of the nonce's characters, keyed with the proof's, in
 * base64url. It changes with every nonce, so no fixed response passes, and only a server holding the proof can make it.
 */
export interface PairVouchResponse {
  answer: string;
}

/**
 * A SignForge server's host as a member types it to pair there: its CMS's host name, lower case, an international name
 * in its punycode form (`xn--`), and a port only when it is not 443. A name a certificate can be issued for, as in
 * `DEVICE_API_BASE`: dotted, no IP address, nothing under `localhost`.
 */
export const SERVER_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?!localhost(?![a-z0-9-]))[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?(?::[0-9]{1,5})?$/;

/** The longest `ServerIdentity` name. */
export const SERVER_NAME_LENGTH = 60;

/**
 * `GET /v1/device/identity`, public, with no credential and readable from any origin: what a SignForge server says it
 * is. A screen's QR code opens a page on its default pairing server, and a member of another server types that
 * server's address there. The page asks this of the address before it sends it a code or a token, so they go only to
 * a SignForge server, and shows the member its name and host to confirm. It says nothing about any screen or code.
 */
export interface ServerIdentity {
  service: 'signforge';
  /** What the server's owner calls it (`SERVER_NAME`), at most `SERVER_NAME_LENGTH` characters. Chosen by that server: shown beside its host, never alone. */
  name: string;
  /** Where its CMS is (`SERVER_HOST`), where a member pairs a screen. */
  host: string;
}

/**
 * `POST /v1/device/pair/status`, from the QR code's page on the server the screen started on: where did this code go?
 * `token` is the one in the code's `pairUrl`, which shows the asker saw the screen. In the body, never a URL.
 */
export interface PairStatusRequest {
  code: string;
  token: string;
}

/**
 * The answer, only with the code's own token: `open`, waiting for a claim; `paired`, claimed on this server;
 * `handed-off`, claimed on the server whose device API is at `host` (`SERVER_HOST`). An unknown or expired code, a
 * wrong token, or a code started without one all get the one answer a typed code gets: 404 `not_found`, "not open".
 */
export type PairStatusResponse = { status: 'open' } | { status: 'paired' } | { status: 'handed-off'; host: string };

/**
 * A temporary display state set from the CMS, for someone standing at a dark screen. The server
 * computes `until` (normally the next scheduled change), so the screen needs no schedule logic
 * of its own to expire it. Persisted on the screen.
 */
export interface DisplayOverride {
  state: 'on' | 'off';
  until: string;
}

export interface DisplayStatus {
  on: boolean;
  /** What the supervisor reported for each power method, e.g. `{ signal: 'ok', cec: 'not acknowledged' }`. */
  methods?: Record<string, string>;
  override?: DisplayOverride;
  /** The video output as the device supervisor last read it, on a screen that has one (#511). */
  output?: DisplayOutput;
}

/**
 * The panel's video mode, which the supervisor reads every minute while the panel is on and sets
 * back to 1920x1080 at 60 Hz when it is not (a Pi 4 cannot animate at 4K; a hotplug can bring it back).
 */
export interface DisplayOutput {
  /** `<width>x<height>@<Hz>`, the Hz rounded: `1920x1080@60` when right. */
  mode: string;
  /** How often the supervisor has set it back since it started. */
  resets: number;
}

/**
 * Plays of one spot in one UTC hour. Counted on the screen, persisted across reloads, and sent
 * once the hour has ended, until a sync acknowledges them. Which manifest a spot played from is
 * not counted: the screen's publish history says which manifest it had when.
 */
export interface PlayCount {
  /** Start of the hour in UTC: `2026-11-17T13:00Z`. */
  hour: string;
  spot: string;
  plays: number;
  /** Time on screen: the spots' scheduled durations, summed. */
  ms: number;
}

/** The most play counts one sync carries; a screen with more sends the rest at the next. */
export const MAX_SYNC_PLAY_COUNTS = 500;

/**
 * What the server keeps of a `PlayCount`: one for a spot of the screen's org, for an hour that began at most
 * `PLAY_COUNT_MAX_AGE_MS` ago, with at most `MAX_HOUR_PLAYS` plays and at most `MAX_PLAY_MS` a play. It drops any
 * other and still acknowledges the batch, so one stale count never holds back the rest.
 */
export const PLAY_COUNT_MAX_AGE_MS = 31 * 24 * 3_600_000;
/** A spot lasts at least a second (`save_spot`'s `durationMs`); twice that many, for plays a takeover or the display cut short. */
export const MAX_HOUR_PLAYS = 7_200;
/** A spot lasts at most a day, and a play counts its spot's whole duration. */
export const MAX_PLAY_MS = 24 * 3_600_000;

/**
 * The most sources a player reports in `snapshots` or `dataRejected`: it sends only the sources of
 * the manifests it holds. A sync with more is still taken, as players before gh-45 send every
 * source seen since they started; the server keeps at most this many of `dataRejected`, so that map
 * cannot make a huge row (the body as a whole is bounded by MAX_SYNC_REQUEST_BYTES).
 */
export const MAX_SYNC_SOURCES = 256;

/** The most held feed-image blob hashes a screen may report in `SyncRequest.blobs`. */
export const MAX_SYNC_BLOBS = 256;

/**
 * The most missing feed-image blob hashes one `SyncResponse.blobs` asks a screen to fetch (one
 * full 10-story news source's lead files and thumbnails); any more arrive on the next sync.
 */
export const MAX_SYNC_RESPONSE_BLOBS = 20;

/**
 * The largest `POST /v1/device/sync` body the server reads, in bytes; a larger one is refused (413)
 * before it is parsed. A sync holds at most MAX_SYNC_PLAY_COUNTS counts (about 50 kB). A player
 * before gh-45 also sends both source maps with every source seen since it started, about 160
 * bytes a source with 64-character ids: this leaves room for some 6000 sources in one run.
 */
export const MAX_SYNC_REQUEST_BYTES = 1_048_576;

/** `POST /v1/device/sync`, every few minutes and whenever the socket is down. */
export interface SyncRequest {
  /**
   * Increases by one per batch of play counts. A retried request repeats its number, and the
   * server ignores counts for a number it has already acknowledged in the same `epoch`.
   */
  seq: number;
  /**
   * Names this run of `seq` numbers: a random id the screen makes when it has no counter (first
   * start, re-imaged, storage cleared) and starts again at seq 1. The server keeps the highest
   * acknowledged seq per epoch; a new epoch starts from nothing, so a screen that lost its counter
   * is never ignored as a repeat. Never derived from the clock, which may be wrong.
   */
  epoch: string;
  /**
   * `release`: the player release this build is (`PlayerReleaseManifest.version`, #628), which the build's own
   * `version` string does not say. Absent from a build before #628, or one not made by the release workflow.
   */
  player: { version: string; release?: number; manifestSchemas: readonly number[]; protocols: readonly number[] };
  /**
   * `active`: the manifest playing. `filesMissing`: files not yet held, of the manifest being synced and, while
   * falling back, of the last good one.
   * `fallbackFrom`: a newer manifest that played nothing in a full pass, so the screen went back to
   * its last good one (`active`). `lastGood`: the last manifest that played a spot, which the
   * screen may go back to, so the server lets it fetch that manifest's files. Manifest ids are
   * lowercase hex sha256 (`canonicalJson`).
   */
  manifest: { active?: string; filesMissing: number; fallbackFrom?: string; lastGood?: string };
  display: DisplayStatus;
  /** The screen's own clock when it sent this, uncorrected; the server measures drift from it. */
  deviceTime: string;
  /** The correction the screen applies to its own clock, and whether it trusts the result (docs/architecture.md, Player, Clock). */
  clock: { offsetMs: number; trusted: boolean };
  playCounts: PlayCount[];
  /** `DataSnapshot.version` of each snapshot the screen holds, by source id. */
  snapshots: Record<string, number>;
  /** Live values and snapshots refused since the player started, by source id: a broken feed shows here. */
  dataRejected?: Record<string, number>;
  /** Feed image blob hashes the screen already holds (from its held snapshots), at most `MAX_SYNC_BLOBS`. */
  blobs?: Sha256[];
  /**
   * The player release the device supervisor last rolled back (#628), as its `/alive` reply says: sent on each sync
   * until a newer release passes.
   */
  failedRelease?: FailedPlayerRelease;
}

export interface SyncResponse {
  serverTime: string;
  /** When to sync next. */
  nextSyncS: number;
  /** The request's epoch: `ackSeq` counts in it. A screen ignores an ack for an epoch it is not in. */
  epoch: string;
  /** The highest `seq` whose play counts are stored. The screen drops those counts. */
  ackSeq: number;
  /**
   * The manifest the screen should be on. Fetch it if it differs from the active one. Absent until
   * something is published to the screen, which still syncs for its socket ticket.
   */
  desiredManifest?: string;
  /** Snapshots that are newer than what the screen holds. */
  snapshots: DataSnapshot[];
  /**
   * For snapshots the screen already holds, when the server last confirmed them, by source id. A
   * screen moves its copy's `checkedAt` on only if it holds that `version`, so an unchanged feed
   * does not go stale and the data is not sent again.
   */
  checked?: Record<string, { version: number; checkedAt: string; staleS?: number }>;
  /**
   * Feed image blob hashes referenced by the screen's snapshots that it did not report holding in
   * `SyncRequest.blobs`, at most `MAX_SYNC_RESPONSE_BLOBS`. Fetched from `/v1/device/blobs/:sha256`.
   */
  blobs?: Sha256[];
  /** Short-lived ticket for `GET /v1/device/ws?ticket=`. */
  socketTicket: string;
  commands: DeviceCommand[];
}

export type DeviceCommand =
  /** Reload the player, e.g. after the server stops producing a schema this build can play. A screen obeys it at most every 15 minutes. */
  | { type: 'reload' }
  /** Restart the player now, because a person asked from the CMS. Obeyed every time, unlike `reload`. */
  | { type: 'restart' }
  | { type: 'display'; override: DisplayOverride | null }
  /** Show the screen's name over its content for `seconds`, so someone in the room can tell which screen this is. */
  | { type: 'identify'; name: string; seconds: number }
  | { type: 'reboot' };

/** The longest an `identify` command shows the screen's name. */
export const MAX_IDENTIFY_SECONDS = 60;

// ------------------------------------------------------------ player releases
// A player build reaches a screen through its device supervisor (#628): CI packs `dist/player` as a
// tarball, writes a release manifest and signs it with Ed25519, and registers it on the `canary`
// channel; a person promotes it to `stable`. The supervisor asks the API for its screen's channel's
// release (`GET /v1/device/player-release`), and installs it only when the signature verifies
// against the public key it ships with, the version is above the one installed, the release plays
// the schema the server compiles, the tarball's hash matches and every file's does. It switches to
// it, and rolls back when the new player does not beat `/alive` with its release.
//
// The signature is Ed25519 over the UTF-8 bytes of `PlayerReleaseOffer.release.manifest` exactly, with no trailing
// newline, in standard base64 with padding. A fixed test vector, with a key pair for tests only, is in
// packages/contract/test/player-release/, with a real tarball the manifest describes.
//
// The tarball is a gzip-compressed tar (ustar, pax or GNU; their extended headers are not members). Its members are only
// regular files and directories, each named by a release path with at most one leading `./`, and `./` itself as a
// directory. Every regular file is listed in `files` once, with its hash, and every listed file is there; a directory is
// a parent of a listed file. The supervisor refuses the whole release for anything else: a link, a device or FIFO, an
// absolute path, a `..`, a member named twice, a file not listed, or a directory no listed file is in. A path whose
// first segment is `content` (`RESERVED_RELEASE_PATH`) is reserved: the supervisor links the content the player is sent
// there, so no release carries it.
//
// The channel is server state and is not signed: a compromised API could offer a canary release to a stable screen. The
// owner accepted that risk (#628, Security).

/** A release's channel: canary screens (the demo Pi, the N100) get it first; every other screen follows `stable`. */
export const PLAYER_CHANNELS = ['canary', 'stable'] as const;
export type PlayerChannel = (typeof PLAYER_CHANNELS)[number];

/** The release manifest's format. A supervisor refuses a format it does not know. */
export const PLAYER_RELEASE_FORMAT = 1;
/** The most bytes a release manifest's text may be, as UTF-8. */
export const MAX_RELEASE_MANIFEST_BYTES = 1_048_576;
/** The most files a release may hold. */
export const MAX_RELEASE_FILES = 1000;
/** The most bytes a release's tarball may be, and the most its files may add up to. */
export const MAX_RELEASE_BYTES = 64 * 1_048_576;
/** The longest a path inside a release may be. */
export const MAX_RELEASE_PATH_LENGTH = 1024;
/** One segment of a path inside a release: letters, digits, `.`, `_` and `-`, never `.` or `..` alone. */
export const RELEASE_PATH_SEGMENT = /^[A-Za-z0-9._-]{1,255}$/;
/** The first path segment no release may use: where the supervisor links the content the player is sent. */
export const RESERVED_RELEASE_PATH = 'content';
/** An Ed25519 signature, 64 bytes, in standard base64 with padding: 88 characters. */
export const RELEASE_SIGNATURE = /^[A-Za-z0-9+/]{86}==$/;

/**
 * One file of a release: its path inside the tarball, relative, `/`-separated `RELEASE_PATH_SEGMENT`s, at most
 * `MAX_RELEASE_PATH_LENGTH` long, not under `RESERVED_RELEASE_PATH`; and its sha256. No two files share a path, and no
 * file's path is a directory of another's (`a` beside `a/b`).
 */
export interface PlayerReleaseFile {
  path: string;
  sha256: Sha256;
}

/**
 * A player release, as CI writes and signs it. Its fields `manifestSchemas` and `protocols` are what the build plays,
 * as a player reports them (`PlayerPlays`), so `canPlay` reads a release as it reads a player.
 */
export interface PlayerReleaseManifest {
  /** `PLAYER_RELEASE_FORMAT`. */
  format: typeof PLAYER_RELEASE_FORMAT;
  /**
   * The least supervisor that may install it: each supervisor knows its own level (a whole number, from 1), and refuses
   * a release that asks for more. Supervisors update by hand, so a release that needs a newer one says so here.
   */
  minSupervisor: number;
  /** A build number that only goes up: a screen never installs one at or below the one it runs. */
  version: number;
  /** The tarball's sha256, which `GET /v1/device/player-release/:sha256` serves. */
  sha256: Sha256;
  /** The tarball's size in bytes, from 1 to `MAX_RELEASE_BYTES`. */
  size: number;
  files: PlayerReleaseFile[];
  manifestSchemas: readonly number[];
  protocols: readonly number[];
  createdAt: string;
}

/**
 * `GET /v1/device/player-release`: the release on the screen's channel, or none. `manifest` is the exact JSON text CI
 * signed, at most `MAX_RELEASE_MANIFEST_BYTES`; `signature` its Ed25519 signature (`RELEASE_SIGNATURE`): the
 * supervisor verifies those bytes before it parses them.
 */
export interface PlayerReleaseOffer {
  /** The manifest schema this server compiles (`MANIFEST_SCHEMA`): a release that does not play it is not installed. */
  manifestSchema: number;
  /** The screen's channel: a canary installs a release at once, a stable screen while its panel is off or an hour on. */
  channel: PlayerChannel;
  release: { manifest: string; signature: string } | null;
}

/**
 * `POST /alive` on the device supervisor: the player's beat, with its version and, from a build the release workflow
 * made, its release number, which the health gate after an install waits for. A build rolled back to may predate it.
 */
export interface SupervisorAliveRequest {
  version: string;
  release?: number;
}

/**
 * Why the supervisor rolled a release back: its player never beat `/alive` with its release within the gate's first
 * window (`not-alive`), stopped beating before the gate closed (`stopped`), or a reason a later supervisor gives
 * (`other`). The list is open: a player maps a reason it does not know to `other`, rather than drop the report.
 */
export const FAILED_RELEASE_REASONS = ['not-alive', 'stopped', 'other'] as const;

/** A release the supervisor rolled back and will not install again. */
export interface FailedPlayerRelease {
  version: number;
  reason: (typeof FAILED_RELEASE_REASONS)[number];
}

/**
 * The supervisor's answer to `/alive`: the last release it rolled back, on every beat until a newer one passes its gate.
 * The player sends it on each sync (`SyncRequest.failedRelease`); the server keeps one per version.
 */
export interface SupervisorAliveResponse {
  failedRelease?: FailedPlayerRelease;
}

/** Where the supervisor's answer to "which server?" came from: the paired credential, the install's setup file, or the image. */
export const SUPERVISOR_SERVER_SOURCES = ['credential', 'setup', 'default'] as const;

/** `GET /server` on the device supervisor: the device API base a player opened without `content=` uses. */
export interface SupervisorServer {
  api: string;
  source: (typeof SUPERVISOR_SERVER_SOURCES)[number];
}

/**
 * `POST /credential` on the device supervisor: a credential from pairing, the device API base it is bound to, and
 * that server's release key when the pairing named one (`PairPollResponse`'s `releaseKey`) and the screen keeps it: from
 * the server it started on, or one a `handed-off` with `withToken` sent it to. A `releaseKey` comes only with an https
 * `api`.
 */
export interface SupervisorCredential {
  credential: string;
  api: string;
  releaseKey?: string;
}

/** Server to screen, over the socket. Kept rare: the socket exists to nudge, not to carry data. */
export type ServerSocketMessage = { type: 'manifest'; id: string } | { type: 'command'; command: DeviceCommand } | { type: 'revoked' };

/**
 * Screen to server, over the socket. `observedAt`: when the screen saw `manifest` on screen, on
 * its corrected clock, so the server orders it against the manifest a sync reports (gh-44).
 * Absent from a player before it, or while the screen does not trust its clock: the server then
 * orders the report by when it arrived.
 */
export type DeviceSocketMessage = { type: 'applied'; manifest: string; observedAt?: string };

// -------------------------------------------------------------- preview channel
// The CMS editor runs the real player build in an iframe, in preview mode (`?source=preview`).
// The CMS page posts the draft to it; the player accepts messages only from the CMS origin and
// only while that origin frames it. See docs/architecture.md (Player, Content sources).

/** The preview channel's version, in every message both ways. */
export const PREVIEW_PROTOCOL = 1;

/**
 * Where the CMS and the preview fetch a saved file with the user's session, relative to the CMS
 * origin. `v2` is a new cache key: until #43 these responses were cached as immutable for a year,
 * so a browser may still hold a copy under the old `/api/blobs/<sha256>` that it would reuse
 * without asking. Nothing requests that URL any more. Change the version again if this route's
 * caching ever has to tighten.
 */
export const sessionBlobPath = (sha256: string) => `/api/blobs/v2/${sha256}`;

/** CMS page to preview player. */
export interface PreviewDraftMessage {
  sfPreview: number;
  type: 'draft';
  /** A compiled draft manifest. Its first spot plays now, and later drafts update it in place. */
  manifest: ScreenManifest;
  /**
   * Files of the manifest, by hash. A file not here is fetched from `<cms>` + `sessionBlobPath(sha256)`
   * with the user's session, so the CMS posts only what is not saved yet.
   */
  files?: Record<string, Blob>;
  /** The latest snapshot of each data source the draft binds. */
  data?: DataSnapshot[];
}
export type PreviewHostMessage = PreviewDraftMessage;

/** Preview player to CMS page. */
export type PreviewPlayerMessage =
  /** The player is listening: post the draft. */
  | { sfPreview: number; type: 'listening' }
  /** A spot of the draft is on screen. */
  | { sfPreview: number; type: 'playing'; manifest: string; spot: string }
  /** The draft was refused or a spot could not be shown. */
  | { sfPreview: number; type: 'error'; message: string }
  /** A spot's template reported how it fitted fields' text (`TemplateFit`). */
  | ({ sfPreview: number; type: 'fit'; spot: string } & TemplateFit);
