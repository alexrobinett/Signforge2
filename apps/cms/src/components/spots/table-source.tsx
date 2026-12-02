/**
 * The Source section for a template whose list fields can come from a table (issue #84; menu-board's
 * items): a CSV or JSON link, read at once to show its columns and first rows, then added as a
 * source; once bound, which column fills each item property, which rows (a filter) and in what
 * order, with the items a screen would show. Until then, and while the link is down, the items
 * are typed. State and actions: src/state/spot-source.ts.
 */
import { readPath, type FieldDef, type TableFeed, type TableMapping } from '@signforge/contract';
import { useSuspenseQuery } from '@tanstack/react-query';
import { KeepSource, LiveCard, SourceChoice } from '~/components/spots/source-parts';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { Select } from '~/components/ui/select';
import { useNow } from '~/lib/live';
import { type BindingInput, type DataSourceView, freshness, isFresh, isTableFormat, tableRows } from '~/lib/live-data';
import type { SpotDraft } from '~/lib/spots';
import { dataSourceQuery } from '~/queries/spots';
import { useAppStore } from '~/state/provider';
import { sourceStateOf, type SourceTarget } from '~/state/spot-source';

type Edit = (change: (d: SpotDraft) => SpotDraft) => void;
type ListDef = Extract<FieldDef, { type: 'list' }>;

/** Rows the preview of a link shows. */
const FIRST_ROWS = 5;
/** The browser's locale: the stage plays in it too; a screen writes numbers in its own. */
const LOCALE = Intl.DateTimeFormat().resolvedOptions().locale;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The first rows of a table, as read. */
function TablePreview({ table }: { table: TableFeed }) {
  return (
    <div className="flex flex-col gap-1.5">
      <p className="text-sm text-muted-foreground">
        {plural(table.rows.length, 'row')}, {plural(table.columns.length, 'column')}.{table.rows.length > FIRST_ROWS && ` The first ${FIRST_ROWS}:`}
      </p>
      <div className="max-w-full overflow-x-auto rounded-lg border">
        <table aria-label="First rows of the file" className="w-full text-left text-sm">
          <thead className="bg-muted/60">
            <tr>
              {table.columns.map((c) => (
                <th key={c} scope="col" className="px-2.5 py-1.5 font-medium whitespace-nowrap">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.slice(0, FIRST_ROWS).map((row, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a read-only preview, in the file's order.
              <tr key={i} className="border-t">
                {row.map((cell, j) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: cells by column, which can repeat a value.
                  <td key={j} className="max-w-48 truncate px-2.5 py-1.5 tabular-nums">
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Which column fills each item property, which rows and in what order. Edits the draft's binding. */
function Mapping({ field, def, binding, columns, onChange }: { field: string; def: ListDef; binding: BindingInput; columns: string[]; onChange: Edit }) {
  const table = binding.table ?? { columns: {} };
  const set = (next: TableMapping) => onChange((d) => ({ ...d, bindings: { ...d.bindings, [field]: { ...binding, table: next } } }));
  // A column the file no longer has stays in the list, marked, until another is picked.
  const options = (current: string | undefined) => (current && !columns.includes(current) ? [...columns, current] : columns);
  const columnWord = (c: string) => (columns.includes(c) ? c : `${c} (not in the file)`);
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="mb-1 text-sm font-medium">Columns for each item</legend>
      <div className="grid grid-cols-[minmax(0,auto)_minmax(0,1fr)] items-center gap-x-3 gap-y-2">
        {Object.entries(def.item).map(([prop, d]) => {
          if (d.type === 'image') return null;
          const current = table.columns[prop];
          const id = `map-${field}-${prop}`;
          return (
            <div key={prop} className="contents">
              <label htmlFor={id} className="text-sm">
                {d.label}
              </label>
              <Select
                id={id}
                value={current ?? ''}
                aria-invalid={(current !== undefined && !columns.includes(current)) || (current === undefined && d.default === undefined) || undefined}
                onValueChange={(chosen) => {
                  const { [prop]: _, ...rest } = table.columns;
                  set({ ...table, columns: chosen ? { ...rest, [prop]: chosen } : rest });
                }}
                options={[
                  { value: '', label: d.default === undefined ? 'Choose a column' : 'Not used', disabled: d.default === undefined },
                  ...options(current).map((c) => ({ value: c, label: columnWord(c) })),
                ]}
              />
            </div>
          );
        })}
        <label htmlFor={`filter-${field}`} className="text-sm">
          Only rows where
        </label>
        <Select
          id={`filter-${field}`}
          value={table.filter?.column ?? ''}
          onValueChange={(chosen) => {
            const { filter: _, ...rest } = table;
            set(chosen ? { ...rest, filter: { column: chosen, equals: table.filter?.equals ?? '' } } : rest);
          }}
          options={[{ value: '', label: 'Every row' }, ...options(table.filter?.column).map((c) => ({ value: c, label: columnWord(c) }))]}
        />
        {table.filter && (
          <>
            <label htmlFor={`filter-${field}-equals`} className="text-sm">
              is
            </label>
            <Input
              id={`filter-${field}-equals`}
              value={table.filter.equals}
              maxLength={200}
              onChange={(e) => set({ ...table, filter: { column: table.filter?.column ?? '', equals: e.target.value } })}
            />
          </>
        )}
        <label htmlFor={`sort-${field}`} className="text-sm">
          Order
        </label>
        <Select
          id={`sort-${field}`}
          value={table.sort?.column ?? ''}
          onValueChange={(chosen) => {
            const { sort: _, ...rest } = table;
            set(chosen ? { ...rest, sort: { column: chosen, ...(table.sort?.descending ? { descending: true } : {}) } } : rest);
          }}
          options={[{ value: '', label: 'As in the file' }, ...options(table.sort?.column).map((c) => ({ value: c, label: `By ${columnWord(c)}` }))]}
        />
      </div>
      {table.sort && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            className="size-4 accent-primary"
            checked={table.sort.descending === true}
            onChange={(e) => set({ ...table, sort: { column: table.sort?.column ?? '', ...(e.target.checked ? { descending: true } : {}) } })}
          />
          Highest or last first
        </label>
      )}
    </fieldset>
  );
}

/** A bound table: the items a screen shows from it, how fresh they are, and the mapping. */
function TableValues({
  target,
  draft,
  boundId,
  canManage,
  onChange,
}: {
  target: SourceTarget;
  draft: SpotDraft;
  boundId: string;
  canManage: boolean;
  onChange: Edit;
}) {
  const { orgId, manifest, live } = target;
  const { data: read, dataUpdatedAt } = useSuspenseQuery(dataSourceQuery(orgId, boundId));
  const justRead = useAppStore((s) => s.readTables[boundId]);
  const changeSource = useAppStore((s) => s.changeSource);
  const now = useNow(dataUpdatedAt);
  if (!read)
    return (
      <p className="text-sm font-medium text-destructive">
        This spot's table is gone. Choose another, or type the items: until then screens show the typed items.
        {canManage && (
          <Button type="button" variant="outline" size="sm" className="ml-2" onClick={() => changeSource(target, true)}>
            Choose a table
          </Button>
        )}
      </p>
    );
  const { dataSource, snapshot } = read;
  // Before the first poll, what the editor read when it added the link.
  const data = snapshot?.data ?? justRead;
  const known = readPath(data, 'columns');
  const columns: string[] = Array.isArray(known) ? known.filter((c) => typeof c === 'string') : [];
  const rows = readPath(data, 'rows');
  // Read when it was added, not yet polled: what screens get after the first check.
  const firstRead = !snapshot && justRead !== undefined;
  const fresh = firstRead || isFresh(dataSource, snapshot, now);
  const unbind = () => onChange((d) => ({ ...d, bindings: Object.fromEntries(Object.entries(d.bindings).filter(([f]) => !(f in live.fields))) }));
  return (
    <LiveCard fresh={fresh} instead="typed items" className="gap-3">
      <span className="font-medium break-words">{dataSource.name}</span>
      {Object.keys(live.fields).map((field) => {
        const def = manifest.fields[field];
        const binding = draft.bindings[field];
        if (def?.type !== 'list' || !binding) return null;
        const { items, problems } = data === undefined ? { items: undefined, problems: [] } : tableRows(manifest, field, binding, data, LOCALE);
        const first = (items ?? []).slice(0, 3).flatMap((item: unknown) => {
          const name = readPath(item, Object.keys(def.item)[0] ?? '');
          return typeof name === 'string' && name ? [name] : [];
        });
        return (
          <div key={field} className="flex flex-col gap-3">
            {items && (
              <div className="flex flex-col gap-1">
                <p className="text-sm">
                  {Array.isArray(rows) ? `${plural(rows.length, 'row')} in the file; ` : ''}
                  screens show {plural(items.length, 'item')}
                  {def.maxItems ? `, at most ${def.maxItems}` : ''}.
                </p>
                {first.length > 0 && (
                  <ul aria-label="First items" className="flex flex-col gap-0.5 border-l-2 border-primary/25 pl-2 text-sm">
                    {first.map((n, i) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: the items in the order a screen shows them.
                      <li key={i} className="truncate">
                        {n}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {problems.length > 0 && (
              <p className="text-sm text-status-updating-foreground">
                {items ? `${plural(problems.length, 'row')} left out: ` : 'No items: '}
                {problems.slice(0, 2).join('; ').replace(`field "${field}": `, '')}
                {problems.length > 2 ? '…' : ''}
              </p>
            )}
            {canManage && <Mapping field={field} def={def} binding={binding} columns={columns} onChange={onChange} />}
          </div>
        );
      })}
      <p className="text-meta leading-snug text-foreground">
        {firstRead && !dataSource.lastError
          ? 'Read just now. Screens get it after the first check, within a minute.'
          : freshness(dataSource, snapshot, now).replaceAll('fallback values', 'typed items')}
      </p>
      {canManage && (
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" className="border-primary/30 text-primary" onClick={() => changeSource(target, true)}>
            Change source
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={unbind}>
            Type the items instead
          </Button>
        </div>
      )}
    </LiveCard>
  );
}

/** Picks one of the org's tables, or reads a CSV or JSON link and adds it. */
function TablePicker({ target, ids, sources, boundId }: { target: SourceTarget; ids: string; sources: DataSourceView[]; boundId: string | undefined }) {
  const st = useAppStore((s) => sourceStateOf(s.spotSource, target));
  const openForm = useAppStore((s) => s.openFeedForm);
  const editTable = useAppStore((s) => s.editTable);
  const readTable = useAppStore((s) => s.readTable);
  const addTable = useAppStore((s) => s.addTable);
  // A push-table (#86) is a table a system pushes, and a Square location (#89) one read through an account: chosen here,
  // added on the Integrations page. Square's is the only provider here, and its sources are tables.
  const tables = sources.filter((d) => isTableFormat(d.format) || d.format === 'push-table' || d.format === 'provider');
  return (
    <div className="flex flex-col gap-3">
      {tables.length > 0 && <SourceChoice target={target} sources={tables} boundId={boundId} id={`${ids}.table`} label="Table" word="table" />}
      {st.adding ? (
        // Grouped by its heading and space, not a box inside the editor's form (#377).
        <fieldset>
          <legend className="mb-3 font-medium">From a CSV or JSON link</legend>
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${ids}.table-url`} className="text-sm font-medium">
                Address
              </label>
              <Input
                id={`${ids}.table-url`}
                type="url"
                inputMode="url"
                value={st.tableUrl}
                onChange={(e) => editTable(target, { tableUrl: e.target.value })}
                aria-describedby={`${ids}.table-url-help`}
              />
              <p id={`${ids}.table-url-help`} className="text-sm text-muted-foreground">
                An https link to a CSV file with a header row, to JSON, or to a Google Sheet. A sheet must be published to the web (File &gt; Share &gt; Publish
                to web, with the tab you want): anyone with that link can read the tab. The link is stored encrypted and never shown again.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <div className="flex flex-col gap-1.5">
                <label htmlFor={`${ids}.table-format`} className="text-sm font-medium">
                  The file is
                </label>
                <Select
                  id={`${ids}.table-format`}
                  value={st.tableFormat}
                  onValueChange={(chosen) => editTable(target, { tableFormat: chosen === 'json-table' ? 'json-table' : 'csv' })}
                  options={[
                    { value: 'csv', label: 'CSV' },
                    { value: 'json-table', label: 'JSON' },
                  ]}
                />
              </div>
              {st.tableFormat === 'json-table' && (
                <div className="flex min-w-40 flex-1 flex-col gap-1.5">
                  <label htmlFor={`${ids}.table-rows`} className="text-sm font-medium">
                    Where the list is
                  </label>
                  <Input
                    id={`${ids}.table-rows`}
                    value={st.rowsPath}
                    placeholder="data.items"
                    maxLength={200}
                    onChange={(e) => editTable(target, { rowsPath: e.target.value })}
                    aria-describedby={`${ids}.table-rows-help`}
                  />
                  <p id={`${ids}.table-rows-help`} className="text-sm text-muted-foreground">
                    Empty when the file is the list.
                  </p>
                </div>
              )}
            </div>
            <Button type="button" variant="outline" className="self-start" disabled={st.reading || !st.tableUrl.trim()} onClick={() => void readTable(target)}>
              {st.reading ? 'Reading…' : 'Read the file'}
            </Button>
            {/* Kept in the accessibility tree while empty, so the read's result is announced. */}
            <div role="status" className="empty:sr-only">
              {st.table && <TablePreview table={st.table} />}
            </div>
            {st.table && (
              <>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor={`${ids}.table-name`} className="text-sm font-medium">
                    Name
                  </label>
                  <Input id={`${ids}.table-name`} value={st.tableName} maxLength={100} onChange={(e) => editTable(target, { tableName: e.target.value })} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={st.pending || !st.table.columns.length} onClick={() => void addTable(target)}>
                    {st.pending ? 'Adding…' : 'Use this file'}
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => openForm(target, false)}>
                    Cancel
                  </Button>
                </div>
              </>
            )}
          </div>
        </fieldset>
      ) : (
        <Button type="button" variant="outline" className="self-start" onClick={() => openForm(target, true)}>
          From a CSV or JSON link
        </Button>
      )}
      {boundId && <KeepSource at={target} />}
    </div>
  );
}

export function TableSource({
  target,
  ids,
  draft,
  sources,
  boundId,
  canManage,
  onChange,
}: {
  target: SourceTarget;
  ids: string;
  draft: SpotDraft;
  sources: DataSourceView[];
  boundId: string | undefined;
  canManage: boolean;
  onChange: Edit;
}) {
  const changing = useAppStore((s) => sourceStateOf(s.spotSource, target).changing);
  return (
    <>
      {boundId && <TableValues target={target} draft={draft} boundId={boundId} canManage={canManage} onChange={onChange} />}
      {canManage && (!boundId || changing) && <TablePicker target={target} ids={ids} sources={sources} boundId={boundId} />}
    </>
  );
}
