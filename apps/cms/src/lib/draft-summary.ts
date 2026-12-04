/**
 * What a change the drawer drafts would do (#268), in words for its summary card: a line per change,
 * before → after, a link field's new value in full and marked to check (people scan a QR code's
 * link; SignForge never fetches it), and how many screens it reaches at the next publish. Reach comes
 * from the schedule's own targeting (`howItReaches`, `entryPreview`), never from the model.
 *
 * It shows all a draft writes or says why it cannot: a spot's data on a template version not read,
 * so its fields are unknown. A data key no field of the template names is shown too, to check. A Version move (#451)
 * is read as `save_spot` makes it (`planMove`): what it drops, list-row fields too, and the content it changes, sample
 * copy carried and new fields started, from the version before to the version moved to (#667).
 */
import type { ProposedCall } from '@signforge/api/agent-chat';
import { planMove } from '@signforge/compiler/draft';
import type { TemplateManifest } from '@signforge/contract';
import { fillChanges } from './fill-changes';
import { fieldLabel } from './spots';
import { aimedAt, describeWhen, entryPreview, howItReaches, type ScheduleEntryView } from './schedule';

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const rowsOf = (v: unknown): Row[] => (Array.isArray(v) ? v.filter(isRow) : []);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
const rowOf = (v: unknown): Row => (isRow(v) ? v : {});

interface DraftLine {
  label: string;
  before: string;
  after: string;
  /** A link people will scan: shown in full, to check. */
  check: boolean;
}

export interface DraftSummary {
  title: string;
  lines: DraftLine[];
  reach: string;
}

/** What reach and the lines are read from: the org's screens, groups, schedule, playlists and spots, as the pages read them. */
export interface DraftContext {
  screens: readonly { id: string; name: string; timezone: string }[];
  groups: readonly { id: string; name: string; screenIds: readonly string[] }[];
  entries: readonly ScheduleEntryView[];
  playlists: readonly { id: string; name: string; spotIds: readonly string[]; isDefault: boolean }[];
  spots: readonly { id: string; name: string }[];
  /** A template version's number and fields, by its id. */
  versionOf: (templateVersionId: string) => { version: string; manifest: Pick<TemplateManifest, 'fields' | 'live'> } | undefined;
  at: Date;
}

const shown = (v: unknown) => (v === undefined || v === null || v === '' ? '(empty)' : typeof v === 'string' ? v : JSON.stringify(v));
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Whom an entry is aimed at, from a tool's input or a read entry. */
const aimOf = (e: Row): { target: 'org' | 'group' | 'screen'; groupId: string | null; screenId: string | null } => ({
  target: e.target === 'group' ? 'group' : e.target === 'screen' ? 'screen' : 'org',
  groupId: str(e.groupId) || null,
  screenId: str(e.screenId) || null,
});

const screensWord = (n: number) => `${n} ${n === 1 ? 'screen' : 'screens'}`;

/** The screens that play `playlistId` as drafted: as the default playlist, or through an entry that reaches them. */
function playing(playlistId: string, d: DraftContext): number {
  const isDefault = d.playlists.some((p) => p.id === playlistId && p.isDefault);
  if (isDefault) return d.screens.length;
  const entries = d.entries.filter((e) => !e.deleted && e.playlistId === playlistId);
  return d.screens.filter((s) => entries.some((e) => howItReaches(e, s.id, d.groups) !== undefined)).length;
}

/** "Wins on N of M screens": where an entry as drafted would play, by the entry preview each screen's schedule gives. */
function wins(entry: Row, replaces: ScheduleEntryView | null, d: DraftContext): string {
  const reached = d.screens.filter((s) => howItReaches(aimOf(entry), s.id, d.groups) !== undefined);
  const names = (id: string) => d.playlists.find((p) => p.id === id)?.name ?? 'a playlist';
  const defaultPlaylistId = d.playlists.find((p) => p.isDefault)?.id ?? '';
  const list = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === 'number') ? v : null);
  const won = reached.filter((screen) => {
    const { text } = entryPreview({
      screen,
      groups: d.groups,
      entries: d.entries,
      draft: {
        playlistId: str(entry.playlistId),
        priority: typeof entry.priority === 'number' ? entry.priority : 0,
        days: list(entry.days),
        from: str(entry.from) || null,
        to: str(entry.to) || null,
        startDate: str(entry.startDate) || null,
        endDate: str(entry.endDate) || null,
        replaces,
      },
      defaultPlaylistId,
      names,
      at: d.at,
    });
    return !text.includes('would not play') && !text.includes('does not play');
  });
  return reached.length ? `Wins on ${won.length} of ${screensWord(reached.length)} at the next publish` : 'Reaches no screen';
}

export function summarize(call: ProposedCall, d: DraftContext): DraftSummary | { problem: string } {
  const before = call.before ?? {};
  const input = call.input;
  const line = (label: string, a: unknown, b: unknown, check = false): DraftLine[] => (same(a, b) ? [] : [{ label, before: shown(a), after: shown(b), check }]);
  // A schedule entry's one save tool makes a new entry without its id, and changes one with it (#345).
  const drafted = call.tool === 'save_schedule_entry' && input.scheduleEntryId === undefined ? 'new_schedule_entry' : call.tool;
  switch (drafted) {
    case 'save_spot': {
      const data = isRow(input.data) ? input.data : undefined;
      const from = d.versionOf(str(before.templateVersionId));
      const moved = typeof input.templateVersionId === 'string' && input.templateVersionId !== before.templateVersionId;
      const to = moved ? d.versionOf(str(input.templateVersionId)) : from;
      if ((data || moved) && (!from || !to))
        return { problem: `The fields of spot ${str(before.name)}'s template could not be read, so its change cannot be shown.` };
      const fields = to?.manifest.fields;
      const was = isRow(before.data) ? before.data : {};
      const plan =
        moved && from && to
          ? planMove(
              {
                data: was,
                assets: Object.fromEntries(Object.entries(rowOf(before.assets)).filter((e): e is [string, string] => typeof e[1] === 'string')),
                bindings: rowOf(before.bindings),
                sample: isRow(before.sampleFields)
                  ? {
                      texts: strings(before.sampleFields.texts),
                      lists: Object.fromEntries(
                        Object.entries(rowOf(before.sampleFields.lists)).map(([f, rows]) => [f, (Array.isArray(rows) ? rows : []).map(strings)]),
                      ),
                    }
                  : null,
              },
              from.manifest,
              to.manifest,
            )
          : null;
      // The data replaces the draft's whole; a move alone writes the content it planned.
      const after = data ?? plan?.data;
      const changes = after && fields ? fillChanges(fields, was, after, from?.manifest.fields) : [];
      // The fields the version moved to has not, `list.item` too: their values go.
      const dropped = plan?.dropped ?? [];
      const droppedValue = (f: string) => {
        const [top = f, cell] = f.split('.');
        if (!cell) return was[f] ?? (rowOf(before.assets)[f] ? 'an image' : rowOf(before.bindings)[f] ? 'live data' : undefined);
        return rowsOf(was[top])
          .map((r) => r[cell])
          .filter((v) => v !== undefined && v !== null && v !== '')
          .map(shown)
          .join(', ');
      };
      // A key no field names, added, changed or dropped, is shown as it is.
      const unexplained = data
        ? [...new Set([...Object.keys(was), ...Object.keys(data)])].filter((k) => !Object.hasOwn(fields ?? {}, k) && !dropped.includes(k))
        : [];
      const lines = [
        ...line('Name', before.name, input.name ?? before.name),
        ...line('Template version', from?.version, to?.version),
        ...dropped.flatMap((f) => line(`${fieldLabel(from?.manifest.fields ?? {}, f)}, which ${to?.version} does not have`, droppedValue(f), undefined)),
        ...line(
          'Seconds on screen',
          Number(before.durationMs) / 1000,
          input.durationMs === undefined ? Number(before.durationMs) / 1000 : Number(input.durationMs) / 1000,
        ),
        ...changes.map(
          (c): DraftLine =>
            c.kind === 'value'
              ? { label: c.label, before: c.before, after: c.after, check: fields?.[c.field]?.type === 'url' }
              : {
                  label: c.label,
                  before: [...c.changed.map((r) => r.name), ...c.removed].join(', ') || '(none)',
                  after: [
                    `${c.changed.length} changed`,
                    `${c.added.length} added`,
                    `${c.removed.length} removed`,
                    ...(c.reordered ? ['in a new order'] : []),
                  ].join(', '),
                  check: false,
                },
        ),
        ...unexplained.flatMap((k) => line(`"${k}", which no field of the template names`, was[k], data?.[k], true)),
      ];
      const reach = d.playlists.filter((p) => p.spotIds.includes(call.target?.id ?? '')).reduce((n, p) => Math.max(n, playing(p.id, d)), 0);
      return { title: `Spot ${str(before.name)}`, lines, reach: `Reaches ${screensWord(reach)} at the next publish` };
    }
    case 'save_playlist': {
      const spotNames = (v: unknown) => (Array.isArray(v) ? v.map((id) => d.spots.find((s) => s.id === id)?.name ?? 'a spot').join(', ') : undefined);
      const lines = [
        ...line('Name', before.name, input.name ?? before.name),
        ...line('Spots', spotNames(before.spotIds), input.spotIds === undefined ? spotNames(before.spotIds) : spotNames(input.spotIds)),
        ...line('Transition', before.transition, input.transition ?? before.transition),
      ];
      return { title: `Playlist ${str(before.name)}`, lines, reach: `Reaches ${screensWord(playing(str(before.id), d))} at the next publish` };
    }
    case 'new_schedule_entry': {
      const name = d.playlists.find((p) => p.id === input.playlistId)?.name ?? 'a playlist';
      const when = describeWhen({
        days: Array.isArray(input.days) ? input.days.filter((x): x is number => typeof x === 'number') : null,
        from: str(input.from) || null,
        to: str(input.to) || null,
        startDate: str(input.startDate) || null,
        endDate: str(input.endDate) || null,
      });
      const lines = [
        { label: 'Plays', before: '(new)', after: name, check: false },
        { label: 'On', before: '(new)', after: aimedAt(aimOf(input), d.screens, d.groups), check: false },
        { label: 'When', before: '(new)', after: when, check: false },
        { label: 'Priority', before: '(new)', after: String(typeof input.priority === 'number' ? input.priority : 0), check: false },
      ];
      return { title: 'New schedule entry', lines, reach: wins(input, null, d) };
    }
    case 'save_schedule_entry': {
      const merged: Row = { ...before, ...input };
      const whenOf = (e: Row) =>
        describeWhen({
          days: Array.isArray(e.days) ? e.days.filter((x): x is number => typeof x === 'number') : null,
          from: str(e.from) || null,
          to: str(e.to) || null,
          startDate: str(e.startDate) || null,
          endDate: str(e.endDate) || null,
        });
      const name = (id: unknown) => d.playlists.find((p) => p.id === id)?.name ?? 'a playlist';
      const lines = [
        ...line('Plays', name(before.playlistId), name(merged.playlistId)),
        ...line('On', aimedAt(aimOf(before), d.screens, d.groups), aimedAt(aimOf(merged), d.screens, d.groups)),
        ...line('When', whenOf(before), whenOf(merged)),
        ...line('Priority', before.priority, merged.priority),
      ];
      return { title: `Schedule entry ${name(before.playlistId)}`, lines, reach: wins(merged, d.entries.find((e) => e.id === before.id) ?? null, d) };
    }
    case 'update_screen':
      return { title: `Screen ${str(before.name)}`, lines: line('Name', before.name, input.name), reach: 'This screen' };
    default:
      return { title: call.tool.replaceAll('_', ' '), lines: [], reach: '' };
  }
}
