/**
 * Screens: the live tile wall by default (canvas board Screens A), or the dense table (board B, on
 * the light kit). Each screen says what it should be showing and what it is doing, as a fact, and
 * what it is doing stays current while the page is open (src/queries/screens.ts).
 * Needs attention lists the groups with a screen that needs a person. A retired (revoked) screen
 * is off the list and its counts unless the Retired filter asks for it. The table's rows can be
 * ticked, and the selection added to a group or removed from one.
 * Labels (#185): the search finds label values and group names too, and a typed `key=value` becomes a chip; the chips
 * are kept in the URL (`l=region:north`), so a filtered view can be shared; "Group by" shows the screens in sections by
 * a key's value; the table has a Labels column and each tile its labels (`src/lib/label-filter.ts`).
 */
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  LayoutGridIcon,
  ListFilterIcon,
  LoaderCircleIcon,
  MoreHorizontalIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  TableIcon,
  TriangleAlertIcon,
  XIcon,
} from 'lucide-react';
import { useCallback, useId, useMemo, type ReactNode } from 'react';
import { EditorFields } from '~/components/editor';
import { PageHeader } from '~/components/page';
import { EmptyFleet } from '~/components/screens/empty-fleet';
import { LatestPublish } from '~/components/publishes/latest-publish';
import { PairScreenForm } from '~/components/screens/pair-screen-form';
import { NotCurrent } from '~/components/screens/not-current';
import { ScreenThumb } from '~/components/screens/screen-thumb';
import { Badge } from '~/components/ui/badge';
import { KIND_WORD, ScreenStatus } from '~/components/screens/status';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '~/components/ui/dialog';
import { Label } from '~/components/ui/label';
import { LabelChips } from '~/components/screens/labels';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '~/components/ui/sheet';
import { Input } from '~/components/ui/input';
import { Select } from '~/components/ui/select';
import { Segment, SegmentedControl } from '~/components/ui/toggle-group';
import { describeHours } from '~/components/screens/display-hours-editor';
import { needingAttention } from '~/lib/groups';
import { foldValue } from '@signforge/compiler/selector';
import {
  matchesTerms,
  searchFinds,
  sectionsBy,
  termsOf,
  termsParam,
  tickTerm,
  typedTerm,
  withTerm,
  type LabelSection,
  type LabelTerm,
} from '~/lib/label-filter';
import { acrossWords, labelsAcross, lonelyValue, MAX_BULK_SCREENS, type LabelKey } from '~/lib/labels';
import { normaliseCode } from '~/lib/pair-link';
import { ago, describeScreen, isRetired, summarise } from '~/lib/screen-status';
import { isStateKind, listedGroups, STATE_KINDS, type GroupView, type ScreenView, type StateKind } from '~/lib/screen-types';
import { useCanManage, useCanPublish, useNow, useOrgId } from '~/lib/live';
import { cn } from '~/lib/utils';
import { withStatus } from '~/lib/fleet-status';
import { byName, finds, isScreenSort, sortScreens, type ScreenSort } from '~/lib/targets';
import { labelKeysQuery, screensQuery, screenStatusQuery } from '~/queries/screens';
import { getOrgSettings } from '~/server/settings.functions';
import { toast } from 'sonner';
import { useAppStore } from '~/state/provider';
import { NEXT_PUBLISH } from '~/state/labels';
import { ID_COLUMN, importPlan, labelsCsv, NAME_COLUMN } from '~/lib/label-csv';
import { tooManyFilters } from '~/state/save-as-group';
import { searchText, selectedIn, valueSearchOf } from '~/state/screens';

type View = 'tiles' | 'table';
/** A state, or `retired`: the revoked screens, which no other filter shows. */
type StatusFilter = StateKind | 'retired';
interface Search {
  view?: View;
  q?: string;
  group?: string;
  status?: StatusFilter;
  /** Absent: by name. */
  sort?: ScreenSort;
  /** Label chips (#185), `key:value,value` with `;` between: a screen has every key at one of its values. */
  l?: string;
  /** A label key to show the screens in sections by. */
  by?: string;
  /** The Pair a screen dialog is open: ⌘K's Pair a screen comes here (#358). */
  pair?: true;
  /** The code from a screen's QR code: the dialog opens with it typed (src/lib/pair-link.ts). */
  code?: string;
}

const isStatusFilter = (v: unknown): v is StatusFilter => v === 'retired' || isStateKind(v);
/** The router keeps `code` the string the address holds (`parseSearch` in src/lib/pair-link.ts). */
const linkCode = (v: unknown) => (typeof v === 'string' ? normaliseCode(v) : '');

export const Route = createFileRoute('/_app/screens/')({
  validateSearch: (s: Record<string, unknown>): Search => ({
    ...(s.view === 'table' ? { view: 'table' as const } : {}),
    ...(typeof s.q === 'string' && s.q ? { q: s.q } : {}),
    ...(typeof s.group === 'string' && s.group ? { group: s.group } : {}),
    ...(isStatusFilter(s.status) ? { status: s.status } : {}),
    ...(isScreenSort(s.sort) && s.sort !== 'name' ? { sort: s.sort } : {}),
    ...(termsOf(s.l).length ? { l: termsParam(termsOf(s.l)) } : {}),
    ...(typeof s.by === 'string' && s.by ? { by: s.by } : {}),
    ...(s.pair === true ? { pair: true as const } : {}),
    ...(linkCode(s.code) ? { code: linkCode(s.code) } : {}),
  }),
  // The org's settings give the pairing form its defaults for new screens. The list is read again
  // on every load, as after a change (`router.invalidate()` in the store's actions), never from the cache.
  loader: async ({ context: { queryClient }, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    const [settings] = await Promise.all([getOrgSettings(), orgId && queryClient.query({ ...screensQuery(orgId), staleTime: 0 })]);
    return { settings };
  },
  head: () => ({ meta: [{ title: 'Screens · SignForge' }] }),
  component: ScreensPage,
});

function ScreensPage() {
  const orgId = useOrgId();
  const { data } = useSuspenseQuery(screensQuery(orgId));
  const { data: live, errorUpdatedAt, dataUpdatedAt } = useQuery(screenStatusQuery(orgId));
  // Not `isError`: a query with no data yet goes back to pending on each retry, so the notice would blink.
  const pollFailing = errorUpdatedAt > dataUpdatedAt;
  const { groups } = data;
  const screens = withStatus(data.screens, data.at, live);
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const canManage = useCanManage();
  const heardAt = Math.max(data.at, live?.at ?? 0);
  const now = useNow(heardAt);

  const view: View = search.view ?? 'tiles';
  const groupsOf = useMemo(() => {
    const m = new Map<string, GroupView[]>();
    for (const g of groups) for (const id of g.screenIds) m.set(id, [...(m.get(id) ?? []), g]);
    return m;
  }, [groups]);

  const active = screens.filter((s) => !isRetired(s));
  const activeIds = new Set(active.map((s) => s.id));
  const retired = search.status === 'retired';
  const terms = termsOf(search.l);
  const keys = useQuery(labelKeysQuery(orgId)).data?.keys ?? [];
  // The box's value is the store's as typed, so the caret stays where it is while the URL catches up (review of #601).
  const searchBox = useAppStore((s) => searchText(s.screens, search.q));
  const searchScreens = useAppStore((s) => s.searchScreens);
  const sort = search.sort ?? 'name';
  const matching = (retired ? screens.filter(isRetired) : active).filter((s) => {
    if (search.group && !groupsOf.get(s.id)?.some((g) => g.id === search.group)) return false;
    if (search.status && !retired && s.state.kind !== search.status) return false;
    if (terms.length && !matchesTerms(s, terms)) return false;
    if (search.q && !searchFinds(s, search.q, groupsOf.get(s.id)?.map((g) => g.name) ?? [])) return false;
    return true;
  });
  const shown = sortScreens(matching, sort);
  const sections = search.by ? sectionsBy(shown, search.by) : undefined;
  const set = (next: Partial<Search>) => void navigate({ search: (prev) => ({ ...prev, ...next }), replace: true });
  // With no screen yet the page is its own pairing form: ⌘K's Pair a screen focuses its code instead of a dialog (#358).
  const takePair = useCallback(
    (form: HTMLDivElement | null) => {
      if (!form || !search.pair) return;
      form.querySelector('input')?.focus();
      void navigate({ search: (prev) => ({ ...prev, pair: undefined }), replace: true });
    },
    [search.pair, navigate],
  );

  // Drawn twice: in the toolbar, and in the phone's sheet, where a label key's values open in place (#702).
  const controls = (inSheet: boolean) => (
    <>
      <Select
        label="Status"
        value={search.status ?? ''}
        onValueChange={(chosen) => set({ status: isStatusFilter(chosen) ? chosen : undefined })}
        options={[{ value: '', label: 'Any' }, ...STATE_KINDS.map((k) => ({ value: k, label: KIND_WORD[k] })), { value: 'retired', label: 'Retired' }]}
      />
      <FilterMenu
        groups={groups}
        activeIds={activeIds}
        group={search.group}
        keys={keys}
        terms={terms}
        inPlace={inSheet}
        onGroup={(group) => set({ group })}
        onTerms={(next) => set({ l: termsParam(next) })}
      />
      <SegmentedControl aria-label="View" value={view} onValueChange={(v) => set({ view: v === 'table' ? 'table' : undefined })} className="sm:ml-auto">
        <Segment value="tiles">
          <LayoutGridIcon aria-hidden /> Tiles
        </Segment>
        <Segment value="table">
          <TableIcon aria-hidden /> Table
        </Segment>
      </SegmentedControl>
      <MoreMenu screens={active} keys={keys} by={search.by} canManage={canManage} onBy={(by) => set({ by })} />
    </>
  );

  if (!screens.length) {
    return (
      <div className="space-y-6">
        <PageHeader title="Screens" description="No screens here yet." />
        {/* The player build on this site (vite.config.ts), with the device API on this origin too. */}
        <div ref={takePair}>
          <EmptyFleet groups={groups} canManage={canManage} testScreenHref="/test-screen/?kind=browser&content=/v1/device" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Screens">{canManage && <PairDialog groups={groups} />}</PageHeader>
      <Summary screens={active} />
      <NotCurrent failing={pollFailing} heardAt={heardAt} now={now} />
      <LatestPublish orgId={orgId} now={now} />

      <NeedsAttention groups={groups} screens={screens} onPick={(group) => set({ group })} />

      {/* The search and filters navigate, so they wait for the page to hydrate (#140). One row: the search, Status, the
          Filter menu, the view and More. On a phone, the search and a Filters button whose sheet holds the rest, so the
          first screen is in the first view (#672). */}
      <div className="flex items-center gap-3">
        <EditorFields>
          <div className="relative min-w-0 flex-1 sm:max-w-md">
            <label htmlFor="screen-search" className="sr-only">
              Search screens
            </label>
            <SearchIcon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <Input
              id="screen-search"
              type="search"
              placeholder="Search names, labels, groups"
              title="Search by name, spot, label or group"
              value={searchBox}
              onChange={(e) => void searchScreens(e.target.value)}
              onKeyDown={(e) => {
                // A typed key=value becomes a chip: "region=north", then Enter.
                const term = e.key === 'Enter' ? typedTerm(e.currentTarget.value) : undefined;
                if (!term) return;
                e.preventDefault();
                void searchScreens('');
                set({ l: termsParam(withTerm(terms, term)) });
              }}
              aria-describedby="screen-search-help"
              className="pl-9"
            />
            <p id="screen-search-help" className="sr-only">
              Type key=value and press Enter to filter by a label.
            </p>
          </div>
          <div className="hidden flex-1 items-center gap-3 sm:flex">{controls(false)}</div>
          <Sheet>
            <SheetTrigger asChild>
              <Button variant="outline" className="sm:hidden">
                <SlidersHorizontalIcon aria-hidden /> Filters
              </Button>
            </SheetTrigger>
            <SheetContent side="bottom" closeLabel="Close filters" aria-describedby={undefined}>
              <SheetTitle className="text-base font-semibold">Filters</SheetTitle>
              <div className="flex flex-wrap items-center gap-3">{controls(true)}</div>
            </SheetContent>
          </Sheet>
        </EditorFields>
      </div>
      <LabelImportDialog screens={active} />

      <LabelFilterRow terms={terms} group={groups.find((g) => g.id === search.group)} keys={keys} canManage={canManage} set={set} />
      <SaveAsGroupDialog screens={active} others={Boolean(search.q || search.group || search.status)} />

      {shown.length === 0 ? (
        <p className="rounded-xl border bg-card p-8 text-center text-muted-foreground">No screens match. Clear the search or filters to see them all.</p>
      ) : view === 'tiles' ? (
        sections ? (
          sections.map((sec) => (
            <Section key={sec.value ?? ''} by={search.by!} section={sec}>
              <Tiles screens={sec.screens} groupsOf={groupsOf} now={now} />
            </Section>
          ))
        ) : (
          <Tiles screens={shown} groupsOf={groupsOf} now={now} />
        )
      ) : (
        <ScreenTable
          sections={sections ?? [{ value: null, screens: shown }]}
          by={sections ? search.by : undefined}
          groups={groups}
          groupsOf={groupsOf}
          now={now}
          canManage={canManage}
          sort={sort}
        />
      )}
    </div>
  );
}

/** The facts under the heading; the screens that need a person in the one red. */
function Summary({ screens }: { screens: ScreenView[] }) {
  const parts = summarise(screens).split(' · ');
  const needs = parts.at(-1)?.endsWith(' you') ? parts.pop() : undefined;
  return (
    <p role="status" className="-mt-4 text-md text-muted-foreground tabular-nums">
      {parts.join(' · ')}
      {needs && (
        <>
          {' · '}
          <strong className="font-semibold text-status-needs-you-foreground">{needs}</strong>
        </>
      )}
    </p>
  );
}

/** Pair a screen: open while the URL says `pair`, so ⌘K can open it from any page (#358). */
function PairDialog({ groups }: { groups: GroupView[] }) {
  const { pair, code } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Dialog
      open={pair === true || code !== undefined}
      onOpenChange={(open) => void navigate({ search: (s) => ({ ...s, pair: open ? true : undefined, code: undefined }), replace: true })}
    >
      <DialogTrigger asChild>
        <Button size="lg">
          <PlusIcon aria-hidden /> Pair a screen
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Pair a screen</DialogTitle>
          <DialogDescription>Turn the screen on: it shows a 6-character code. Type it here.</DialogDescription>
        </DialogHeader>
        <PairScreenForm groups={groups} />
      </DialogContent>
    </Dialog>
  );
}

/**
 * The groups with a screen that needs you, each naming those screens; groups that are fine take no
 * room. On a phone each is one line, side by side, so the screens stay in the first view.
 */
function NeedsAttention({ groups, screens, onPick }: { groups: GroupView[]; screens: ScreenView[]; onPick: (id: string) => void }) {
  const needing = needingAttention(groups, screens);
  if (!needing.length) return null;
  return (
    <section aria-labelledby="needs-attention" className="space-y-2">
      <h2 id="needs-attention" className="flex items-center gap-1.5 text-sm font-semibold">
        <TriangleAlertIcon className="size-4 text-status-needs-you-foreground" aria-hidden /> Needs attention
      </h2>
      <ul className="flex gap-2 overflow-x-auto sm:flex-wrap sm:gap-3 sm:overflow-visible">
        {needing.map(({ group: g, needs }) => (
          <li key={g.id} className="shrink-0 sm:min-w-0 sm:flex-[1_1_16rem]">
            {/* A filter, like the toolbar's: it waits for the page to hydrate (#140). */}
            <EditorFields>
              <button
                type="button"
                onClick={() => onPick(g.id)}
                className="flex min-h-10 w-full flex-col gap-1 rounded-xl border bg-card px-3.5 py-2 text-left focus-visible:outline-hidden hover:border-border-strong focus-visible:ring-3 focus-visible:ring-ring sm:px-4 sm:py-3"
              >
                <span className="flex items-baseline gap-2 text-md whitespace-nowrap">
                  <strong className="font-semibold">{g.name}</strong>
                  <span className="font-medium text-status-needs-you-foreground">
                    {needs.length} {needs.length === 1 ? 'needs' : 'need'} you
                  </span>
                </span>
                <span className="hidden truncate text-meta text-muted-foreground sm:block">{needs.map((s) => s.name).join(', ')}</span>
              </button>
            </EditorFields>
          </li>
        ))}
      </ul>
    </section>
  );
}

const shortId = (id: string | null) => (id ? id.slice(0, 7) : 'none');

function versionText(s: ScreenView) {
  const playing = s.reportedManifestId ?? s.heartbeat?.activeManifestId ?? null;
  if (!s.desiredManifestId) return { text: 'none', behind: false };
  if (playing && playing !== s.desiredManifestId) return { text: `${shortId(playing)} → ${shortId(s.desiredManifestId)}`, behind: true };
  return { text: shortId(s.desiredManifestId), behind: false };
}

function Tiles({ screens, groupsOf, now }: { screens: ScreenView[]; groupsOf: Map<string, GroupView[]>; now: number }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(18rem,100%),1fr))] gap-4">
      {screens.map((s) => {
        const d = describeScreen(s, now);
        const where = groupsOf
          .get(s.id)
          ?.map((g) => g.name)
          .join(', ');
        return (
          <li key={s.id} className="relative flex flex-col overflow-hidden rounded-xl border bg-card focus-within:ring-3 focus-within:ring-ring">
            <div className="relative">
              {/* At the card's top, inside its edge: a rule under it alone, in the dark theme. */}
              <ScreenThumb screen={s} className="dark:border-b dark:border-border-strong dark:after:ring-0" />
              <ScreenStatus screen={s} now={now} className="absolute top-2.5 left-2.5" />
              {/* Only a portrait screen says its ratio: landscape is every other tile's (#374). */}
              {s.orientation === 'portrait' && (
                <Badge variant="stage" className="absolute top-2.5 right-2.5 text-2xs tabular-nums">
                  9:16
                </Badge>
              )}
            </div>
            <div className="flex flex-col gap-1.5 px-4 pt-3.5 pb-4">
              <div className="flex items-baseline justify-between gap-2">
                <Link
                  to="/screens/$screenId"
                  params={{ screenId: s.id }}
                  className="truncate text-base font-semibold focus-visible:outline-hidden after:absolute after:inset-0 hover:underline"
                >
                  {s.name}
                </Link>
                {s.showing?.spot?.templateName && <span className="truncate text-xs text-muted-foreground">{s.showing.spot.templateName}</span>}
              </div>
              {Object.keys(s.labels).length > 0 && <LabelChips labels={s.labels} max={3} />}
              <p className="text-meta text-muted-foreground tabular-nums">
                {/* Nothing published is said once, by the thumbnail (#374). */}
                {[s.kind === 'browser' && 'Test screen', where, s.state.reason !== 'nothing_published' && d.line].filter(Boolean).join(' · ')}
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** A section's heading: "store: 0142 · 3 screens", or "No store · 1 screen". */
const sectionTitle = (by: string, sec: LabelSection<ScreenView>) =>
  `${sec.value === null ? `No ${by}` : `${by}: ${sec.value}`} · ${sec.screens.length} ${sec.screens.length === 1 ? 'screen' : 'screens'}`;

/** One value's screens, when the page is grouped by a label key. */
function Section({ by, section, children }: { by: string; section: LabelSection<ScreenView>; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="text-base font-semibold">
        {sectionTitle(by, section)}
      </h2>
      {children}
    </section>
  );
}

/**
 * The filters in the URL as chips, each removable: the group's, then the labels'. A label's chip opens its key's values
 * to tick, as the Filter menu does.
 */
function LabelFilterRow({
  terms,
  group,
  keys,
  canManage,
  set,
}: {
  terms: LabelTerm[];
  group: GroupView | undefined;
  keys: LabelKey[];
  canManage: boolean;
  set: (next: Partial<Search>) => void;
}) {
  const orgId = useOrgId();
  const openSaveAsGroup = useAppStore((s) => s.openSaveAsGroup);
  const setTerms = (next: LabelTerm[]) => set({ l: termsParam(next) });
  const searchValues = useAppStore((s) => s.searchLabelValues);
  // Focus goes on to the next chip, else the one before, else the search box: never lost to the page. `at` is the
  // chip's place in the row, the group's first.
  const remove = (at: number, then: () => void) => {
    const all = [...document.querySelectorAll<HTMLElement>('[data-chip-remove]')];
    (all[at + 1] ?? all[at - 1] ?? document.getElementById('screen-search'))?.focus();
    then();
  };
  const chip = 'inline-flex items-center gap-1 rounded-full border border-border-strong bg-card py-0.5 pr-1 pl-3 text-sm';
  return (
    <>
      {/* A box of its own, only with chips in it: EditorFields draws none, so the page's spacing would fall on nothing. */}
      {(terms.length > 0 || group) && (
        <div>
          <EditorFields>
            <div className="flex flex-wrap items-center gap-2">
              <ul aria-label="Filters" className="flex flex-wrap gap-2">
                {group && (
                  <li>
                    <span className={chip}>
                      <span>
                        <span className="text-muted-foreground">Group:</span> {group.name}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="size-7 rounded-full"
                        aria-label="Remove filter group"
                        data-chip-remove
                        onClick={() => remove(0, () => set({ group: undefined }))}
                      >
                        <XIcon aria-hidden />
                      </Button>
                    </span>
                  </li>
                )}
                {terms.map((t, i) => {
                  const known = keys.find((k) => k.key === t.key);
                  const at = group ? i + 1 : i;
                  const words = (
                    <>
                      <span className="text-muted-foreground">{t.key}:</span> {t.values.join(', ')}
                    </>
                  );
                  return (
                    <li key={t.key}>
                      <span className={chip}>
                        {/* A key no screen has now (a stale link) has no values to tick: its chip is only removed. */}
                        {known ? (
                          // Not modal: its last value unticked takes the chip, its menu and its trigger away, and focus moves
                          // on as the chip's × moves it, which a modal menu would hold inside itself and lose to the page.
                          <DropdownMenu modal={false} onOpenChange={(open) => open && searchValues(t.key, '')}>
                            <DropdownMenuTrigger asChild>
                              <button
                                type="button"
                                className="rounded focus-visible:outline-hidden hover:underline focus-visible:ring-3 focus-visible:ring-ring"
                              >
                                {words}
                              </button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                              <LabelValueItems
                                labelKey={known}
                                terms={terms}
                                onTerms={(next) => (next.some((x) => x.key === t.key) ? setTerms(next) : remove(at, () => setTerms(next)))}
                              />
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : (
                          <span>{words}</span>
                        )}
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-7 rounded-full"
                          aria-label={`Remove filter ${t.key}`}
                          data-chip-remove
                          onClick={() => remove(at, () => setTerms(terms.filter((x) => x.key !== t.key)))}
                        >
                          <XIcon aria-hidden />
                        </Button>
                      </span>
                    </li>
                  );
                })}
              </ul>
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  document.getElementById('screen-search')?.focus();
                  set({ l: undefined, group: undefined });
                }}
              >
                Clear filters
              </Button>
              {canManage && terms.length > 0 && (
                <>
                  <Button variant="outline" size="sm" onClick={() => openSaveAsGroup(orgId, terms, 'done')}>
                    Save as group…
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => openSaveAsGroup(orgId, terms, 'schedule')}>
                    Schedule a playlist for these…
                  </Button>
                </>
              )}
            </div>
          </EditorFields>
        </div>
      )}
    </>
  );
}

/**
 * What to do with the rows ticked: add them to a group or take them out of one, one call each.
 * Only the ticked rows the table shows count, so a filter changed since never acts on hidden ones.
 * The actions wrap, so more fit beside them.
 */
function SelectionBar({ orgId, selected, groups, screens }: { orgId: string; selected: string[]; groups: GroupView[]; screens: ScreenView[] }) {
  const openBulkLabels = useAppStore((s) => s.openBulkLabels);
  const busy = useAppStore((s) => s.screens.bulkPending);
  const add = useAppStore((s) => s.addScreensToGroup);
  const remove = useAppStore((s) => s.removeScreensFromGroup);
  const clear = useAppStore((s) => s.clearScreenSelection);
  const byNameGroups = listedGroups(groups).toSorted(byName);
  const holding = byNameGroups.filter((g) => g.screenIds.some((id) => selected.includes(id)));
  const menu = (label: string, choices: GroupView[], act: (g: GroupView) => void) => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" disabled={!choices.length} aria-disabled={busy || undefined} className={cn(busy && 'opacity-60')}>
          {label} <ChevronDownIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {choices.map((g) => (
          <DropdownMenuItem key={g.id} onSelect={() => act(g)}>
            {g.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
  return (
    <section aria-label="Selected screens" className="flex flex-wrap items-center gap-2 rounded-xl border border-border-strong bg-card px-4 py-2.5">
      <p role="status" className="mr-2 text-sm font-medium tabular-nums">
        {selected.length} selected
      </p>
      <div className="flex flex-wrap gap-2">
        {menu('Add to group', byNameGroups, (g) => void add(orgId, g, selected))}
        {menu(
          'Remove from group',
          holding,
          (g) =>
            void remove(
              orgId,
              g,
              selected.filter((id) => g.screenIds.includes(id)),
            ),
        )}
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-disabled={busy || undefined}
        className={cn(busy && 'opacity-60')}
        onClick={() => !busy && openBulkLabels(orgId, selected)}
      >
        Labels…
      </Button>
      <BulkLabelsDialog screens={screens} />
      <Button variant="ghost" size="sm" onClick={clear} className="ml-auto">
        <XIcon aria-hidden /> Clear selection
      </Button>
    </section>
  );
}

/**
 * Bulk "Labels…" (#185): one key set to one value on every selected screen, or removed from each, in one
 * `update_screen_labels`. Each key the selection has is listed with its values across it, so a fix is made from what
 * is there ("region: north (6), south (2), none (4)").
 */
function BulkLabelsDialog({ screens }: { screens: ScreenView[] }) {
  const id = useId();
  const bulk = useAppStore((s) => s.labels.bulk);
  const chooseBulkKey = useAppStore((s) => s.chooseBulkKey);
  const chooseBulkMode = useAppStore((s) => s.chooseBulkMode);
  const typeBulkValue = useAppStore((s) => s.typeBulkValue);
  const close = useAppStore((s) => s.closeBulkLabels);
  const apply = useAppStore((s) => s.applyBulkLabels);
  const keys = useQuery(labelKeysQuery(useOrgId())).data?.keys ?? [];
  if (!bulk) return null;
  const across = labelsAcross(screens.filter((s) => bulk.screenIds.includes(s.id)));
  const key = bulk.key.trim().toLowerCase();
  const values = keys.find((k) => k.key === key && !k.system)?.values ?? [];
  // The typo guard, worded for a selection: a new store's value is often new to every screen.
  const warning = bulk.mode === 'set' && lonelyValue(keys, { key, value: bulk.value }) ? `${bulk.value.trim()}: no screen has this value yet` : undefined;
  const n = `${bulk.screenIds.length} ${bulk.screenIds.length === 1 ? 'screen' : 'screens'}`;
  const tooMany = bulk.screenIds.length > MAX_BULK_SCREENS;
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Labels on {n}</DialogTitle>
          <DialogDescription>{NEXT_PUBLISH}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void apply();
          }}
        >
          {tooMany && (
            <p
              role="alert"
              className="flex gap-2 rounded-lg border border-status-needs-you/50 bg-status-needs-you-muted px-3 py-2 text-sm text-status-needs-you-foreground"
            >
              <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span>
                One change labels at most {MAX_BULK_SCREENS.toLocaleString('en-US')} screens, and this selection has{' '}
                {bulk.screenIds.length.toLocaleString('en-US')}. Select fewer, by a filter for example, and label them in parts.
              </span>
            </p>
          )}
          {across.length > 0 ? (
            <dl aria-label="Their labels now" className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              {across.map((k) => (
                <div key={k.key} className="contents">
                  <dt className="font-medium">
                    <button
                      type="button"
                      className="rounded underline-offset-4 focus-visible:outline-hidden hover:underline focus-visible:ring-3 focus-visible:ring-ring"
                      onClick={() => chooseBulkKey(k.key)}
                    >
                      {k.key}
                    </button>
                  </dt>
                  <dd className="text-muted-foreground tabular-nums">{acrossWords(k)}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className="text-sm text-muted-foreground">None of them has a label yet.</p>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-key`}>Label</Label>
            <Input
              id={`${id}-key`}
              list={`${id}-keys`}
              value={bulk.key}
              onChange={(e) => chooseBulkKey(e.target.value)}
              placeholder="region"
              maxLength={63}
              autoComplete="off"
            />
            <datalist id={`${id}-keys`}>
              {keys
                .filter((k) => !k.system)
                .map((k) => (
                  <option key={k.key} value={k.key} />
                ))}
            </datalist>
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-medium">On all {n}</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name={`${id}-mode`} className="size-4 accent-primary" checked={bulk.mode === 'set'} onChange={() => chooseBulkMode('set')} />
              Set it to
            </label>
            {bulk.mode === 'set' && (
              <div className="grid gap-1 pl-6">
                <Input
                  aria-label="Value"
                  list={`${id}-values`}
                  value={bulk.value}
                  onChange={(e) => typeBulkValue(e.target.value)}
                  placeholder="north"
                  maxLength={63}
                  autoComplete="off"
                  aria-describedby={warning ? `${id}-warn` : undefined}
                />
                <datalist id={`${id}-values`}>
                  {values.map((v) => (
                    <option key={v.value} value={v.value} />
                  ))}
                </datalist>
                {warning && (
                  <p id={`${id}-warn`} className="text-xs text-status-needs-you-foreground">
                    {warning}
                  </p>
                )}
              </div>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${id}-mode`}
                className="size-4 accent-primary"
                checked={bulk.mode === 'remove'}
                onChange={() => chooseBulkMode('remove')}
              />
              Remove it
            </label>
          </fieldset>
          <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
            {bulk.error}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={bulk.pending || tooMany}>
              {bulk.pending && <LoaderCircleIcon className="animate-spin" aria-hidden />}
              {bulk.mode === 'set' ? `Set on ${n}` : `Remove from ${n}`}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The toolbar's Filter menu (#672): a group to show the screens of, and labels, each key's values ticked in a menu of its
 * own, applied as they are ticked (UX audit B4). Either then shows as a chip. Group is a filter, so it is here and not
 * beside Group by. In the phone's sheet (`inPlace`) a key's values open under it: a menu beside it ran off the screen (#702).
 */
function FilterMenu({
  groups,
  activeIds,
  group,
  keys,
  terms,
  inPlace,
  onGroup,
  onTerms,
}: {
  groups: GroupView[];
  activeIds: Set<string>;
  group: string | undefined;
  keys: LabelKey[];
  terms: LabelTerm[];
  inPlace: boolean;
  onGroup: (group: string | undefined) => void;
  onTerms: (next: LabelTerm[]) => void;
}) {
  const open = useAppStore((s) => s.screens.filterMenu.open);
  const openKey = useAppStore((s) => s.openFilterKey);
  const searchValues = useAppStore((s) => s.searchLabelValues);
  const keyWords = (k: LabelKey) => (
    <>
      {k.key}
      {k.system && <span className="text-muted-foreground">from settings</span>}
    </>
  );
  return (
    <DropdownMenu onOpenChange={(opened) => opened && openKey(null)}>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">
          <ListFilterIcon aria-hidden /> Filter
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuLabel>Group</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={group ?? ''} onValueChange={(v) => onGroup(v || undefined)}>
          <DropdownMenuRadioItem value="">All groups</DropdownMenuRadioItem>
          {groups.toSorted(byName).map((g) => (
            <DropdownMenuRadioItem key={g.id} value={g.id}>
              {g.name} ({g.screenIds.filter((id) => activeIds.has(id)).length})
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Label</DropdownMenuLabel>
        {keys.length ? (
          keys.map((k) =>
            inPlace ? (
              <DropdownMenuGroup key={k.key}>
                <DropdownMenuItem
                  aria-expanded={open === k.key}
                  onSelect={(e) => {
                    e.preventDefault();
                    openKey(open === k.key ? null : k.key);
                  }}
                >
                  {keyWords(k)}
                  <ChevronDownIcon className={cn('ml-auto transition-transform', open === k.key && 'rotate-180')} aria-hidden />
                </DropdownMenuItem>
                {open === k.key && (
                  <div className="ml-3 border-l pl-1">
                    <LabelValueItems labelKey={k} terms={terms} onTerms={onTerms} />
                  </div>
                )}
              </DropdownMenuGroup>
            ) : (
              <DropdownMenuSub key={k.key} onOpenChange={(opened) => opened && searchValues(k.key, '')}>
                <DropdownMenuSubTrigger>{keyWords(k)}</DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-(--radix-dropdown-menu-content-available-height) overflow-y-auto">
                  <LabelValueItems labelKey={k} terms={terms} onTerms={onTerms} />
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ),
          )
        ) : (
          <DropdownMenuItem disabled>No labels yet</DropdownMenuItem>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link to="/settings/screens" hash="groups">
            Manage groups
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A key with this many values or more has a search over them: about what a phone's menu shows without scrolling (#702). */
const SEARCH_VALUES_FROM = 10;

/**
 * A key's values to tick, each applied as it is ticked, the menu kept open for the next; with many, a search over them,
 * which a letter typed on a value goes to.
 */
function LabelValueItems({ labelKey, terms, onTerms }: { labelKey: LabelKey; terms: LabelTerm[]; onTerms: (next: LabelTerm[]) => void }) {
  const searchId = useId();
  const text = useAppStore((s) => valueSearchOf(s.screens, labelKey.key));
  const search = useAppStore((s) => s.searchLabelValues);
  const chosen = terms.find((t) => t.key === labelKey.key)?.values ?? [];
  const searchable = labelKey.values.length >= SEARCH_VALUES_FROM;
  const shown = labelKey.values.filter((v) => finds(text, [v.value]));
  const items = shown.map((v) => (
    <DropdownMenuCheckboxItem
      key={v.value}
      checked={chosen.some((x) => foldValue(x) === foldValue(v.value))}
      onSelect={(e) => e.preventDefault()}
      onCheckedChange={(on) => onTerms(tickTerm(terms, labelKey.key, v.value, on))}
    >
      {v.value} <span className="text-muted-foreground tabular-nums">({v.screens})</span>
    </DropdownMenuCheckboxItem>
  ));
  if (!searchable) return items;
  return (
    // The menu reads a letter as a jump to the value it starts and ← as closing a submenu: here a letter is a search.
    <div
      role="none"
      onKeyDown={(e) => {
        const box = document.getElementById(searchId);
        if (e.target === box) {
          if (e.key === 'Escape') return;
          e.stopPropagation();
          if (e.key !== 'ArrowDown') return;
          e.preventDefault();
          e.currentTarget.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus();
        } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== ' ') {
          e.preventDefault();
          e.stopPropagation();
          box?.focus();
          search(labelKey.key, text + e.key);
        }
      }}
    >
      <div className="p-1">
        <Input
          id={searchId}
          type="search"
          aria-label={`Search ${labelKey.key} values`}
          placeholder="Search values"
          value={text}
          onChange={(e) => search(labelKey.key, e.target.value)}
          className="h-9"
        />
      </div>
      {items.length ? items : <p className="px-2 py-2 text-sm text-muted-foreground">No value matches.</p>}
    </div>
  );
}

/**
 * The toolbar's More menu: Group by, a layout and rarely changed, and labels as a CSV file (#188), every screen's
 * labels downloaded, edited anywhere, and read back with a preview first.
 */
function MoreMenu({
  screens,
  keys,
  by,
  canManage,
  onBy,
}: {
  screens: ScreenView[];
  keys: LabelKey[];
  by: string | undefined;
  canManage: boolean;
  onBy: (by: string | undefined) => void;
}) {
  const orgId = useOrgId();
  const openLabelImport = useAppStore((s) => s.openLabelImport);
  const download = () => {
    const { text, leftOut } = labelsCsv(screens);
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: 'screen-labels.csv' });
    a.click();
    URL.revokeObjectURL(url);
    if (leftOut)
      toast.message(`Left out the ${ID_COLUMN} label on ${leftOut === 1 ? '1 screen' : `${leftOut} screens`}`, {
        description: `The file's ${ID_COLUMN} column names each row's screen, so no label can use it. Remove that label from the screen.`,
      });
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" aria-label="More">
          <MoreHorizontalIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Group by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={by ?? ''} onValueChange={(v) => onBy(v || undefined)}>
          <DropdownMenuRadioItem value="">Nothing</DropdownMenuRadioItem>
          {keys.map((k) => (
            <DropdownMenuRadioItem key={k.key} value={k.key}>
              {k.key}
            </DropdownMenuRadioItem>
          ))}
          {by && !keys.some((k) => k.key === by) && <DropdownMenuRadioItem value={by}>{by}</DropdownMenuRadioItem>}
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={download}>Download labels (CSV)</DropdownMenuItem>
        {canManage && <DropdownMenuItem onSelect={() => openLabelImport(orgId)}>Import labels…</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * "Import labels…" (#188): a CSV file read once and shown as what it would change, screen by screen, before anything
 * is written; then one `import_screen_labels`, all of it or none. A refused column or value stops it; a row with no
 * screen, or a name two screens have, is listed and skipped.
 */
function LabelImportDialog({ screens }: { screens: ScreenView[] }) {
  const id = useId();
  const imp = useAppStore((s) => s.labels.import);
  const readLabelFile = useAppStore((s) => s.readLabelFile);
  const chooseImportMode = useAppStore((s) => s.chooseImportMode);
  const close = useAppStore((s) => s.closeLabelImport);
  const apply = useAppStore((s) => s.applyLabelImport);
  if (!imp) return null;
  const plan = imp.file ? importPlan(imp.file, screens, imp.mode) : null;
  const n = plan ? `${plan.changes.length} ${plan.changes.length === 1 ? 'screen' : 'screens'}` : '';
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Import labels</DialogTitle>
          <DialogDescription>
            A CSV file with a {ID_COLUMN} or {NAME_COLUMN} column and a column per label, as Download labels writes it. You see what it changes before anything
            is saved. {NEXT_PUBLISH}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void apply(screens);
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-file`}>File</Label>
            <Input
              id={`${id}-file`}
              type="file"
              accept=".csv,text/csv"
              onChange={(e) => {
                const file = e.target.files?.[0];
                // Emptied once read, so the same file chosen again after it is fixed is read again (review of #612).
                e.target.value = '';
                if (file) void readLabelFile(file);
              }}
            />
          </div>
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-medium">An empty cell</legend>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${id}-mode`}
                className="size-4 accent-primary"
                checked={imp.mode === 'merge'}
                onChange={() => chooseImportMode('merge')}
              />
              Leaves the label as it is (merge)
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="radio"
                name={`${id}-mode`}
                className="size-4 accent-primary"
                checked={imp.mode === 'replace'}
                onChange={() => chooseImportMode('replace')}
              />
              Removes the label (replace)
            </label>
          </fieldset>
          {plan && (
            <section aria-label="What it changes" className="grid gap-3">
              {/* One short line read out as the preview comes or changes; the lists are read when someone moves to them (review of #612). */}
              <p role="status" className="sr-only">
                {[
                  plan.problems.length ? `${plan.problems.length} ${plan.problems.length === 1 ? 'problem' : 'problems'} to fix before saving.` : '',
                  plan.changes.length ? `Changes ${n}.` : 'Changes no screen.',
                  plan.skipped.length ? `${plan.skipped.length} ${plan.skipped.length === 1 ? 'row' : 'rows'} skipped.` : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
              </p>
              {plan.problems.length > 0 && (
                <div className="grid gap-1 rounded-lg border border-destructive/40 p-3 text-sm">
                  <p className="font-medium text-destructive">Nothing can be saved until the file is fixed:</p>
                  <ul className="list-disc pl-5">
                    {plan.problems.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </div>
              )}
              <p className="text-sm font-medium">{plan.changes.length ? `Changes ${n}` : 'Changes no screen.'}</p>
              {plan.changes.length > 0 && (
                <ul className="grid max-h-72 gap-2 overflow-y-auto text-sm">
                  {plan.changes.map((c) => (
                    <li key={c.screenId} className="rounded-lg border px-3 py-2">
                      <p className="font-semibold">{c.name}</p>
                      <p className="wrap-anywhere text-muted-foreground">
                        {[
                          ...c.added.map(([k, v]) => `+ ${k}: ${v}`),
                          ...c.changed.map(([k, from, to]) => `${k}: ${from} → ${to}`),
                          ...c.removed.map(([k, was]) => `− ${k} (was ${was})`),
                        ].join(' · ')}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
              {plan.skipped.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer">
                    {plan.skipped.length} {plan.skipped.length === 1 ? 'row' : 'rows'} skipped
                  </summary>
                  <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                    {plan.skipped.map((p) => (
                      <li key={p}>{p}</li>
                    ))}
                  </ul>
                </details>
              )}
            </section>
          )}
          <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
            {imp.error}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={imp.pending || !plan || plan.problems.length > 0 || plan.changes.length === 0}>
              {plan?.changes.length ? `Save on ${n}` : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A column the table sorts by: a link to the sort, the other way when it is the sort already. */
function SortHeader({
  column,
  sort,
  align = 'left',
  className,
  children,
}: {
  column: 'name' | 'status' | 'heard';
  sort: ScreenSort;
  align?: 'left' | 'right';
  className?: string;
  children: string;
}) {
  const desc: ScreenSort = `-${column}`;
  const on = sort === column ? 'ascending' : sort === desc ? 'descending' : undefined;
  const Arrow = on === 'descending' ? ArrowDownIcon : ArrowUpIcon;
  const next = on === 'ascending' ? desc : column;
  return (
    <th scope="col" aria-sort={on} className={cn('px-2 py-2.5 font-medium', align === 'right' ? 'text-right' : 'text-left', className)}>
      <Link
        to="/screens"
        search={(prev) => ({ ...prev, sort: next === 'name' ? undefined : next })}
        replace
        className={cn(
          'inline-flex items-center gap-1 rounded focus-visible:outline-hidden hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring',
          on && 'text-foreground',
        )}
      >
        {children}
        <Arrow className={cn('size-3.5', !on && 'invisible')} aria-hidden />
      </Link>
    </th>
  );
}

/** A name's start and its last word, kept whole beside the start's cut; a long last word stays in the start, and can wrap. */
function nameEnds(name: string): [string, string | null] {
  const at = name.trimEnd().lastIndexOf(' ');
  const end = name.slice(at + 1).trim();
  return at > 0 && end.length <= 10 ? [name.slice(0, at), end] : [name, null];
}

/** A row's actions (#181): the schedule's dialogs, aimed at the screen. */
function RowMenu({ orgId, screen }: { orgId: string; screen: ScreenView }) {
  const canPublish = useCanPublish();
  const openNewEntry = useAppStore((s) => s.openNewEntry);
  const openTakeover = useAppStore((s) => s.openTakeover);
  const preset = { target: 'screen', screenId: screen.id } as const;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" className="ml-1 size-8" aria-label={`Actions for ${screen.name}`}>
          <MoreHorizontalIcon aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => openNewEntry(orgId, preset)}>Play on this screen…</DropdownMenuItem>
        {canPublish && <DropdownMenuItem onSelect={() => openTakeover(orgId, preset)}>Take over this screen…</DropdownMenuItem>}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ScreenTable({
  sections,
  by,
  groups,
  groupsOf,
  now,
  canManage,
  sort,
}: {
  /** The screens shown, in sections by a label key's value when `by` names one; one section otherwise. */
  sections: LabelSection<ScreenView>[];
  by: string | undefined;
  groups: GroupView[];
  groupsOf: Map<string, GroupView[]>;
  now: number;
  canManage: boolean;
  sort: ScreenSort;
}) {
  const orgId = useOrgId();
  const ticked = useAppStore((s) => selectedIn(s.screens, orgId));
  const select = useAppStore((s) => s.selectScreens);
  const screens = sections.flatMap((sec) => sec.screens);
  const columns = (canManage ? 1 : 0) + 9;
  const ids = screens.map((s) => s.id);
  const selected = ids.filter((id) => ticked.includes(id));
  const all = selected.length === ids.length;
  return (
    // The checkboxes change the store, so they wait for the page to hydrate (#140).
    <EditorFields>
      <div className="space-y-3">
        {canManage && selected.length > 0 && (
          <SelectionBar orgId={orgId} selected={selected} groups={groups} screens={screens.filter((s) => selected.includes(s.id))} />
        )}
        <div className="relative overflow-x-auto rounded-xl border bg-card">
          <table className="w-full min-w-[56rem] border-collapse text-sm">
            {/* Headers in sentence case (UX audit B7); one over a column narrower than its words wraps, so long names fit. */}
            <thead className="bg-muted text-xs text-muted-foreground">
              <tr>
                {canManage && (
                  <th scope="col" className="w-10 py-2.5 pl-4">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      aria-label="Select every screen shown"
                      checked={all}
                      ref={(el) => {
                        if (el) el.indeterminate = selected.length > 0 && !all;
                      }}
                      onChange={(e) => select(orgId, ids, e.target.checked)}
                    />
                  </th>
                )}
                <th scope="col" className="px-2 py-2.5 pl-4 text-left font-medium">
                  Should be showing
                </th>
                <SortHeader column="name" sort={sort} className="sticky left-0 z-10 bg-muted">
                  Screen
                </SortHeader>
                <th scope="col" className="px-2 py-2.5 text-left font-medium">
                  Labels
                </th>
                <SortHeader column="status" sort={sort}>
                  Status
                </SortHeader>
                <th scope="col" className="px-2 py-2.5 text-left font-medium">
                  What it is doing
                </th>
                <th scope="col" className="px-2 py-2.5 text-left font-medium">
                  Display hours
                </th>
                <th scope="col" className="px-2 py-2.5 text-right font-medium">
                  Version
                </th>
                <SortHeader column="heard" sort={sort} align="right">
                  Last heard
                </SortHeader>
                <th scope="col" className="px-2 py-2.5 pr-4">
                  <span className="sr-only">Action</span>
                </th>
              </tr>
            </thead>
            {sections.map((sec) => (
              <tbody key={sec.value ?? ''}>
                {by && (
                  <tr className="border-t bg-muted/40">
                    <th scope="rowgroup" colSpan={columns} className="px-4 py-2 text-left text-sm font-semibold">
                      {sectionTitle(by, sec)}
                    </th>
                  </tr>
                )}
                {sec.screens.map((s) => {
                  const d = describeScreen(s, now);
                  const v = versionText(s);
                  const [start, end] = nameEnds(s.name);
                  return (
                    <tr key={s.id} className="group h-9 border-t hover:bg-muted">
                      {canManage && (
                        <td className="py-1.5 pl-4">
                          <input
                            type="checkbox"
                            className="size-4 accent-primary"
                            aria-label={`Select ${s.name}`}
                            checked={selected.includes(s.id)}
                            onChange={(e) => select(orgId, [s.id], e.target.checked)}
                          />
                        </td>
                      )}
                      <td className="py-1.5 pr-2 pl-4">
                        <ScreenThumb screen={s} size="row" className="w-16 rounded" />
                      </td>
                      {/* A long name wraps to two lines in a column of its own width, then is cut, whole in its title: on
                          one line it pushed the table past 1440 px (#674, review of #687). Its last word stays after the
                          cut, so names that start alike still differ (#702). */}
                      <th scope="row" className="sticky left-0 z-10 w-52 min-w-40 bg-card px-2 py-1.5 text-left font-semibold group-hover:bg-muted">
                        <Link to="/screens/$screenId" params={{ screenId: s.id }} title={s.name} className="flex gap-1 hover:underline">
                          <span className="line-clamp-2 min-w-0 wrap-anywhere">{start}</span>
                          {end && <span className="shrink-0 self-end">{end}</span>}
                        </Link>
                        <div className="text-meta font-normal text-muted-foreground">
                          {s.kind === 'browser' && 'Test screen · '}
                          {groupsOf
                            .get(s.id)
                            ?.map((g) => g.name)
                            .join(', ') || 'No group'}
                        </div>
                      </th>
                      <td className="px-2 py-1.5">
                        <LabelChips labels={s.labels} max={3} />
                      </td>
                      <td className="px-2 py-1.5">
                        <ScreenStatus screen={s} now={now} />
                      </td>
                      <td className="max-w-[28rem] min-w-28 px-2 py-1.5 leading-snug text-foreground/85 tabular-nums">{d.line}</td>
                      <td className="min-w-20 px-2 py-1.5 leading-snug text-muted-foreground">{describeHours(s.displayHours)}</td>
                      <td
                        className={cn(
                          'px-2 py-1.5 text-right font-mono text-meta whitespace-nowrap tabular-nums',
                          v.behind ? 'text-status-updating-foreground' : 'text-muted-foreground',
                        )}
                      >
                        {v.text}
                      </td>
                      <td
                        className="px-2 py-1.5 text-right text-meta whitespace-nowrap text-muted-foreground tabular-nums"
                        title={s.lastSeenAt ? new Date(s.lastSeenAt).toLocaleString() : undefined}
                      >
                        {s.lastSeenAt ? `${ago(now - s.lastSeenAt)} ago` : 'never'}
                      </td>
                      <td className="px-2 py-1.5 pr-4 text-right whitespace-nowrap">
                        {s.state.kind === 'needs_you' && (
                          <Button asChild variant="outline" size="sm">
                            <Link to="/screens/$screenId" params={{ screenId: s.id }} aria-label={`Troubleshoot ${s.name}`}>
                              Troubleshoot
                            </Link>
                          </Button>
                        )}
                        {canManage && !isRetired(s) && <RowMenu orgId={orgId} screen={s} />}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            ))}
          </table>
        </div>
      </div>
    </EditorFields>
  );
}

/**
 * "Save as group…" (#186): the label chips as a smart group's rule, named here, with how many screens it matches now;
 * the search and the group and status filters are not part of a rule, and it says so when one is on.
 */
function SaveAsGroupDialog({ screens, others }: { screens: ScreenView[]; others: boolean }) {
  const id = useId();
  const d = useAppStore((s) => s.saveAsGroup);
  const name = useAppStore((s) => s.nameGroupFromFilters);
  const close = useAppStore((s) => s.cancelSaveAsGroup);
  const save = useAppStore((s) => s.saveFiltersAsGroup);
  if (!d) return null;
  const tooMany = tooManyFilters(d.terms);
  const n = screens.filter((s) => matchesTerms(s, d.terms)).length;
  return (
    <Dialog open onOpenChange={(o) => !o && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{d.then === 'schedule' ? 'Schedule a playlist for these screens' : 'Save as group'}</DialogTitle>
          <DialogDescription>
            A smart group: the screens whose labels match these filters, now and at each publish.
            {d.then === 'schedule' && ' Saved first, then aimed at by a new schedule entry.'}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <ul aria-label="Its rule" className="flex flex-wrap gap-1.5 text-sm">
            {d.terms.map((t) => (
              <li key={t.key} className="rounded-full border px-2.5 py-0.5">
                <span className="text-muted-foreground">{t.key}:</span> {t.values.join(', ')}
              </li>
            ))}
          </ul>
          <p className="text-sm">
            Matches {n} {n === 1 ? 'screen' : 'screens'} now.
            {others && <span className="text-muted-foreground"> The search and the group and status filters are not part of it.</span>}
          </p>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-name`}>Name</Label>
            <Input
              id={`${id}-name`}
              value={d.name}
              onChange={(e) => name(e.target.value)}
              maxLength={100}
              placeholder="North drive-thru"
              disabled={Boolean(tooMany)}
            />
          </div>
          <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
            {tooMany ?? d.error}
          </p>
          <DialogFooter>
            {/* While the save runs, Cancel waits for it (the store ignores it), and says so. */}
            <Button type="button" variant="outline" onClick={close} aria-disabled={d.pending || undefined} className={cn(d.pending && 'opacity-60')}>
              Cancel
            </Button>
            <Button type="submit" disabled={Boolean(tooMany)} aria-disabled={d.pending || undefined}>
              {d.pending && <LoaderCircleIcon className="animate-spin" aria-hidden />}
              {d.then === 'schedule' ? 'Save and schedule…' : 'Save group'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
