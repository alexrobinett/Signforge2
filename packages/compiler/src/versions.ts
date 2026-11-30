/**
 * Template versions in semver order, and what a new version breaks for drafts made on an earlier one (#451).
 * Registering a version refuses a breaking change on the same major, so a Version move within one major always
 * fits. The tools' `register_template_version` and the CMS's version picker both read it.
 */
import type { FieldDef, ListItemFieldDef, TemplateManifest } from '@signforge/contract';

const parts = (v: string) => v.split('.').map(Number);

/** Semver order of `x.y.z` strings (the contract's version format): negative when `a` comes first. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
}

export const majorOf = (v: string): number => parts(v)[0] ?? 0;

/** Limits whose lower value refuses what a higher one took. */
const CAPS = ['maxLength', 'maxBytes', 'maxMarks', 'maxItems'] as const;

/** A field definition's own setting by name: definitions differ by type, and a limit is on some only. */
const setting = (def: object, key: string): unknown => Object.entries(def).find(([k]) => k === key)?.[1];
const numberOf = (def: object, key: string) => {
  const v = setting(def, key);
  return typeof v === 'number' ? v : undefined;
};
/** A number's bound, or a date's or datetime's (ISO text, which sorts as it reads). */
const boundOf = (def: object, key: 'min' | 'max') => {
  const v = setting(def, key);
  return typeof v === 'number' || typeof v === 'string' ? v : undefined;
};

/** A field new in a version breaks a draft that lacks it unless the check takes it missing: a default, or a list row's image. */
function newFieldBreaks(name: string, def: FieldDef | ListItemFieldDef, inRow: boolean): string[] {
  if (def.type === 'image') return inRow ? [] : [`image field "${name}" is new: a spot has no asset for it yet`];
  return 'default' in def && def.default !== undefined ? [] : [`field "${name}" is new and has no default`];
}

/** Whether `x` is a whole number, allowing for float rounding as the contract's step check does. */
const whole = (x: number) => Math.abs(x - Math.round(x)) <= 1e-9 * Math.max(1, Math.abs(x));

/**
 * A number's step grid, counted from its `min` (or 0) as the contract checks it: breaking unless every point of the old
 * grid (or every number, with no step before) is on the new one.
 */
function stepBreaks(name: string, prev: object, next: object): string[] {
  const [a, b] = [numberOf(prev, 'step'), numberOf(next, 'step')];
  if (b === undefined) return [];
  if (a === undefined) return [`field "${name}" step is now ${b}`];
  if (!whole(a / b)) return [`field "${name}" step changed from ${a} to ${b}`];
  const [baseA, baseB] = [numberOf(prev, 'min') ?? 0, numberOf(next, 'min') ?? 0];
  return whole((baseA - baseB) / b) ? [] : [`field "${name}" step grid moved from ${baseA} to ${baseB}`];
}

function fieldBreaks(name: string, prev: FieldDef | ListItemFieldDef, next: FieldDef | ListItemFieldDef): string[] {
  if (prev.type !== next.type) return [`field "${name}" changed from ${prev.type} to ${next.type}`];
  const out: string[] = [];
  for (const key of CAPS) {
    const [a, b] = [numberOf(prev, key), numberOf(next, key)];
    if (b !== undefined && (a === undefined || b < a)) out.push(`field "${name}" ${key} ${a === undefined ? `is now ${b}` : `lowered from ${a} to ${b}`}`);
  }
  const [minA, minB, maxA, maxB] = [boundOf(prev, 'min'), boundOf(next, 'min'), boundOf(prev, 'max'), boundOf(next, 'max')];
  if (minB !== undefined && (minA === undefined || minB > minA))
    out.push(`field "${name}" min ${minA === undefined ? `is now ${minB}` : `raised from ${minA} to ${minB}`}`);
  if (maxB !== undefined && (maxA === undefined || maxB < maxA))
    out.push(`field "${name}" max ${maxA === undefined ? `is now ${maxB}` : `lowered from ${maxA} to ${maxB}`}`);
  if (prev.type === 'number') out.push(...stepBreaks(name, prev, next));
  if (prev.type === 'select' && next.type === 'select')
    for (const option of prev.options) if (!next.options.includes(option)) out.push(`field "${name}" lost option "${option}"`);
  if (prev.type === 'list' && next.type === 'list') out.push(...fieldsBreaks(prev.item, next.item, `${name}.`, true));
  return out;
}

function fieldsBreaks(
  prev: Record<string, FieldDef | ListItemFieldDef>,
  next: Record<string, FieldDef | ListItemFieldDef>,
  prefix: string,
  inRow: boolean,
): string[] {
  const out: string[] = [];
  for (const [name, def] of Object.entries(prev)) {
    const now = next[name];
    out.push(...(now ? fieldBreaks(`${prefix}${name}`, def, now) : [`field "${prefix}${name}" was dropped`]));
  }
  for (const [name, def] of Object.entries(next)) if (!Object.hasOwn(prev, name)) out.push(...newFieldBreaks(`${prefix}${name}`, def, inRow));
  return out;
}

/**
 * Each change from `prev` to `next` that could make a draft valid on `prev` fail `next` (#451): breaking unless the
 * major goes up. A field dropped or retyped, a new field the check refuses missing, a limit or range narrowed, a
 * number's step grid changed so an old value is off it, a select option removed, a narrower duration range; in list rows too. Anything else (a field with a default, a
 * limit widened, the look) is minor or patch.
 */
export function breakingChanges(prev: TemplateManifest, next: TemplateManifest): string[] {
  const out = fieldsBreaks(prev.fields, next.fields, '', false);
  if (next.duration.minMs > prev.duration.minMs) out.push(`duration minMs raised from ${prev.duration.minMs} to ${next.duration.minMs}`);
  if (next.duration.maxMs < prev.duration.maxMs) out.push(`duration maxMs lowered from ${prev.duration.maxMs} to ${next.duration.maxMs}`);
  return out;
}
