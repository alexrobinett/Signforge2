/**
 * Screen labels as the tools define them, for the label oracles: the grammar of a key and a value, how two values
 * compare, and a screen as `list_screens` returns one. Written from the rules' own words, not from the CMS's code:
 * a key is 1 to 63 lowercase letters, digits, `-`, `_` or `.`, starting and ending with a letter or digit, and not
 * `name`, `id`, `status`, a system label's key or one starting `sf.`; a value is stored trimmed, 1 to 63 characters,
 * printable, spaces allowed (packages/tools/src/fields.ts, `labelKey` and `labelValue`). Values compare trimmed and
 * case-insensitively (packages/compiler/src/selector.ts, the module comment).
 *
 * The only import from the CMS is a type, erased at runtime: the screen the CMS's functions take.
 */
import fc from 'fast-check';
import type { ScreenView } from '../src/lib/screen-types';

const SYSTEM_KEYS = ['orientation', 'kind', 'timezone', 'locale'];
const REFUSED = ['name', 'id', 'status', ...SYSTEM_KEYS];
/** The key grammar, as fields.ts words it. */
const KEY = /^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/;

/**
 * A label key: the words the tests and docs use, a few that sit at the grammar's edges (one character, `.` and `-`
 * inside, digits only), and short generated ones. `screen_id` is the download's own first column (#188).
 */
export const keyArb = fc
  .oneof(
    fc.constantFrom('region', 'store', 'type', 'note', 'floor_2', 'a', 'x.y', 'drive-thru', '0142', 'screen_id'),
    fc.string({ unit: fc.constantFrom(...'abxyz019._-'), minLength: 1, maxLength: 6 }).filter((k) => KEY.test(k)),
  )
  .filter((k) => !REFUSED.includes(k) && !k.startsWith('sf.'));

/** Printable ASCII, space to tilde. */
const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(0x20 + i));

/**
 * Characters drawn more often than the rest: what a CSV must quote (`"`, `,`), what a spreadsheet runs as a formula
 * when it comes first (`=`, `+`, `-`, `@`) and the `'` that guards one, the URL filter's separators (`;`, `:`, `%`),
 * and outside ASCII: letters whose lowercase differs in length or kind (`İ`, the Kelvin sign), another script, an
 * emoji (two UTF-16 code units), a no-break space (which `trim` removes at an edge) and a zero-width space (which it
 * does not).
 */
const SPECIAL = [
  ...['"', ',', "'", '=', '+', '-', '@', ';', ':', '%', ' '],
  ...[0xe9, 0x130, 0x212a, 0x5317, 0x1f600, 0xa0, 0x200b].map((c) => String.fromCodePoint(c)),
];
const unit = fc.oneof({ weight: 1, arbitrary: fc.constantFrom(...SPECIAL) }, { weight: 2, arbitrary: fc.constantFrom(...ASCII) });

/** A label value as the tools store it: trimmed, 1 to 63 UTF-16 code units (at most 24 here), printable. */
export const valueArb = fc.string({ unit, minLength: 1, maxLength: 12 }).filter((v) => v.length > 0 && v === v.trim());

/** A screen's name: anything a person types, line breaks, tabs and edge spaces included. */
export const nameArb = fc.string({ unit: fc.oneof(unit, fc.constantFrom('\n', '\r', '\t')), maxLength: 12 });

/** How the selectors compare two values: trimmed, lowercased. */
export const fold = (v: string) => v.trim().toLowerCase();

/** A screen as `list_screens` returns it, with the parts the label pages read; the rest fixed. */
export function screenView(s: { id: string; name: string; labels: Record<string, string>; systemLabels?: Record<string, string> }): ScreenView {
  return {
    id: s.id,
    name: s.name,
    timezone: 'UTC',
    locale: null,
    place: null,
    orientation: 'landscape',
    kind: 'device',
    displayHours: null,
    labels: s.labels,
    systemLabels: s.systemLabels ?? { orientation: 'landscape', kind: 'device', timezone: 'UTC' },
    status: 'active',
    desiredManifestId: null,
    previousManifestId: null,
    reportedManifestId: null,
    lastSeenAt: null,
    playerVersion: null,
    playerChannel: 'stable',
    displayOverride: null,
    state: { kind: 'online', reason: null, wakesAt: null, filesMissing: null },
    heartbeat: null,
    showing: null,
    version: 1,
    createdAt: 0,
    updatedAt: 0,
  };
}
