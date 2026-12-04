/**
 * Screen labels as the tools define them, for the label oracles: the grammar of a key, the characters of a value,
 * how two values compare, how names sort, and a screen as `list_screens` returns one. Written from the rules' own
 * words, not from the CMS's code: a key is 1 to 63 lowercase letters, digits, `-`, `_` or `.`, starting and ending with
 * a letter or digit, and not `name`, `id`, `status`, `screen_id` (#802), a system label's key or one starting `sf.`;
 * a value is stored trimmed, 1 to 63 characters, printable, spaces allowed (packages/tools/README.md, "Labels";
 * packages/tools/src/fields.ts, `labelKey` and `labelValue`). Values compare trimmed and case-insensitively
 * (packages/compiler/src/selector.ts, the module comment). Names sort in English, numbers by value, case ignored,
 * whatever the locale (apps/cms/README.md, "Decided rules").
 *
 * The only import from the CMS is a type, erased at runtime: the screen the CMS's functions take.
 */
import fc from 'fast-check';
import type { ScreenView } from '../src/lib/screen-types';

/** The system labels' keys: a screen's settings give them, so no label has one. */
export const SYSTEM_KEYS = ['orientation', 'kind', 'timezone', 'locale'];

/** Whether `k` is no key a label may have, whatever the system keys: its grammar, a refused word, or `sf.`. */
export const notALabelKey = (k: string) =>
  !/^[a-z0-9](?:[a-z0-9._-]{0,61}[a-z0-9])?$/.test(k) || ['name', 'id', 'status', 'screen_id'].includes(k) || k.startsWith('sf.');

/** Names as the owner decided they sort: English, numbers by value, case ignored, whatever the machine's locale. */
export const nameOrder = new Intl.Collator('en', { numeric: true, sensitivity: 'base' }).compare;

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
/** One character of a value or a name: printable ASCII, the special ones more often. */
export const unit = fc.oneof({ weight: 1, arbitrary: fc.constantFrom(...SPECIAL) }, { weight: 2, arbitrary: fc.constantFrom(...ASCII) });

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
