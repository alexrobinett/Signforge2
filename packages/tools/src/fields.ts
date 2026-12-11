/** Input fields shared by several tools. */
import { LABEL_KEY, LABEL_VALUE, LABEL_WORDS, MAX_LABEL_VALUE, MAX_TERMS, REFUSED_LABEL_KEYS, SELECTOR_OPS, SYSTEM_KEYS } from '@signforge/compiler/selector';
import { displayHoursProblems, ID_PATTERN, validTimezone } from '@signforge/contract';
import { z } from 'zod';

/** An id of a row in this org. A tool's id fields are named for their kind: `screenId`, `groupIds`. */
export const id = (what: string) => z.string().regex(ID_PATTERN, `not a valid ${what} id`).describe(`The ${what}'s id`);

/**
 * On a creating tool: a key the caller picks for this one creation, such as a UUID. A retry with
 * the same key returns the first call's result and creates nothing more.
 */
export const idempotencyKey = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[\x21-\x7e]+$/, 'printable ASCII, no spaces')
  .optional()
  .describe('A key for this one creation, such as a UUID: a retry with it creates nothing more');

/**
 * On an update tool: the `version` of the row as the caller read it. The dispatcher refuses the
 * call with `conflict`, details `{ id, version }` (the version now), if the row has changed since,
 * and writes nothing. The check runs in the batch that writes the change.
 */
export const ifVersion = z.number().int().positive().optional().describe('The version you read; a conflict means it changed since: read it again');

/** A row's version, on the view of every row an update tool changes. */
export const version = z.number().int().describe('Moves on with every change; pass it as ifVersion to update only what you read');

/** On the view of a draft (a spot, a playlist): whether screens have it, and when it changed. */
export const draftOutput = {
  published: z.boolean().describe('Whether a version of it has been published'),
  draftChanged: z.boolean().describe('Whether the draft differs from what is published (always, before the first publish)'),
  publishedAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
};

const nameText = (what: string) => z.string().trim().min(1, `the ${what} needs a name`).max(100);

export const name = (what: string) => nameText(what).describe(`The ${what}'s name, 1 to 100 characters`);

/**
 * A screen's name, which alert emails and Slack messages carry (#839): no control character or line break. Checked only
 * where a name is given, so a screen named before the rule still reads, shows and takes other changes. A refinement, not a
 * pattern, so the tool listing stays as it was (#345).
 */
export const screenName = nameText('screen')
  .refine((v) => !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v), 'a screen name must not contain control characters or line breaks')
  .describe("The screen's name, 1 to 100 characters");

export const timezone = z.string().refine(validTimezone, 'not an IANA time zone').describe('IANA time zone, such as Europe/London');

/**
 * A screen place (#241): a place from find_places, as its name, latitude, longitude and time zone. Set by hand, never
 * detected; screens get it at the next publish.
 */
export const screenPlace = z
  .strictObject({ name: z.string().trim().min(1).max(100), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), timezone })
  .describe('A place from find_places: its name, latitude, longitude and timezone (describe(screen))');

export const locale = z
  .string()
  .refine((v) => {
    try {
      return Intl.getCanonicalLocales(v).length === 1;
    } catch {
      return false;
    }
  }, 'not a BCP 47 locale tag')
  .describe('BCP 47 locale tag, such as en-GB');

export const orientation = z.enum(['landscape', 'portrait']);

const hhmm = z.string().describe('HH:MM, 24-hour; 24:00 is end of day');
const window = z.object({ from: hhmm, to: hhmm });

/**
 * The contract's `DisplayHours`, checked by the contract's `displayHoursProblems`: the same check
 * the player and `validateManifest` run, so nothing a screen would refuse is ever stored.
 */
export const displayHours = z
  .object({
    weekly: z
      .array(window.extend({ days: z.array(z.number().int()).describe('0 is Sunday') }))
      .describe("Daily windows on the given days, in the screen's time zone; a window whose end is at or before its start crosses midnight"),
    exceptions: z
      .array(z.object({ date: z.string().describe('YYYY-MM-DD'), on: z.array(window) }))
      .optional()
      .describe('Dates whose windows replace the weekly ones; no windows means off all day'),
  })
  .superRefine((hours, ctx) => {
    for (const message of displayHoursProblems(hours)) ctx.addIssue({ code: 'custom', message });
  });

const keyRefusing = (refused: readonly string[]) =>
  z
    .string()
    .regex(LABEL_KEY, LABEL_WORDS.key)
    .refine((k) => !refused.includes(k), LABEL_WORDS.refused)
    .refine((k) => !k.startsWith('sf.'), LABEL_WORDS.reserved);
const anyKey = keyRefusing(REFUSED_LABEL_KEYS);
const SYSTEM = new Set<string>(SYSTEM_KEYS);
const notSystem = (key: z.ZodString) =>
  key
    .refine((k) => !SYSTEM.has(k), `${SYSTEM_KEYS.join(', ')} are system labels, from the screen's settings: change them with update_screen`)
    .describe('A label key, such as region or store: lowercase letters, digits, - _ and .');

/** A key a label may have: not a system label's, which the screen's settings give. */
const labelKey = notSystem(anyKey);

/**
 * A key a stored label or rule may name: `screen_id` too, a label key until #802 refused it, so a label set before then
 * can be removed and a rule naming it still reads.
 */
const storedKey = keyRefusing(REFUSED_LABEL_KEYS.filter((k) => k !== 'screen_id'));

/** A key to remove. */
export const removableKey = notSystem(storedKey);

/** Stored as typed, less the spaces around it; compared case-insensitively. */
const labelValue = z
  .string()
  .trim()
  .min(1, LABEL_WORDS.empty)
  .max(MAX_LABEL_VALUE, LABEL_WORDS.long)
  .regex(LABEL_VALUE, LABEL_WORDS.printable)
  .describe('Up to 63 characters, spaces allowed; matched case-insensitively');

/** Labels to set, by key, as `claim_screen` and `update_screen_labels` take them; the tools check the limits. */
export const labels = z.preprocess(
  (raw, ctx) => {
    // Checked before z.record, which drops `__proto__` silently and whose key refusal says only "Invalid key in record".
    if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
      for (const key of Object.keys(raw)) {
        const checked = labelKey.safeParse(key);
        if (!checked.success) ctx.addIssue({ code: 'custom', path: [key], message: checked.error.issues[0]!.message });
      }
    }
    return raw;
  },
  z.record(z.string(), labelValue),
);

/** How many values each op takes. */
const valueCount = (op: (typeof SELECTOR_OPS)[number], n: number) => (op === 'eq' || op === 'neq' ? n === 1 : op === 'in' || op === 'notin' ? n >= 1 : n === 0);

/**
 * `field`'s checks as one refinement, in its words: a listed schema shows no refinement, so a rule that `list_screens`'
 * selector already describes is listed as bare strings, and checked all the same (#186).
 */
const quietly = <T extends z.ZodType<unknown, string>>(field: T) =>
  z.string().superRefine((v, ctx) => {
    for (const issue of field.safeParse(v).error?.issues ?? []) ctx.addIssue({ code: 'custom', message: issue.message });
  });

/** A selector's term, checked: `eq` and `neq` take one value, `in` and `notin` one or more, `exists` and `missing` none. */
const term = (described: boolean, key = anyKey) =>
  z
    .object({
      key: described ? key.describe('A label key, or a system label: orientation, kind (device or browser), timezone, locale') : quietly(key),
      op: z.enum(SELECTOR_OPS),
      values: described
        ? z.array(labelValue).default([]).describe('One for eq and neq, one or more for in and notin, none for exists and missing')
        : z.array(quietly(labelValue).transform((v) => v.trim())).default([]),
    })
    .refine((t) => valueCount(t.op, t.values.length), 'eq and neq take one value, in and notin one or more, exists and missing none');

/** A smart group's rule (#186): a selector as `list_screens` describes one, so its parts are not described again. */
export const rule = z.object({
  // An empty rule would match every screen: that is the target org, not a group (review of #608). Refined, not a
  // minItems the catalogue would carry.
  all: z
    .array(term(false))
    .max(MAX_TERMS, `a selector has at most ${MAX_TERMS} terms`)
    .refine((terms) => terms.length > 0, 'a rule needs at least one term'),
});

const selectorOf = (key: z.ZodString) =>
  z
    .object({
      all: z.array(term(true, key)).max(MAX_TERMS, `a selector has at most ${MAX_TERMS} terms`),
    })
    .describe(
      'Screens whose labels match every term: { all: [{ key, op, values }] }. Values match case-insensitively; a screen without the key matches only missing, so neq and notin need it. System labels count: { key: "orientation", op: "eq", values: ["portrait"] }',
    );

/** `@signforge/compiler/selector`'s `Selector`, checked. */
export const selector = selectorOf(anyKey);

/** A smart group's rule as stored, checked as it went in but for `storedKey`: what `ruleOf` reads and a group shows. */
export const storedSelector = selectorOf(storedKey);

export const DEFAULT_PAGE_LIMIT = 50;
export const MAX_PAGE_LIMIT = 200;

/** The input fields a list tool adds to its own. */
export const pageInput = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(MAX_PAGE_LIMIT)
    .default(DEFAULT_PAGE_LIMIT)
    .describe(`How many to return, 1 to ${MAX_PAGE_LIMIT}; default ${DEFAULT_PAGE_LIMIT}`),
  cursor: z.string().max(2000).optional().describe("The previous page's next, to get the page after it"),
};
