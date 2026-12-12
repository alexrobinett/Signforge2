/**
 * One screen (canvas board "Screen detail"): what it should be showing, what it is doing, its
 * cache, display hours with exceptions, versions and recent events; Identify, Restart, wake or
 * sleep now; settings, and revoke behind a confirmation (the one thing here that cannot be undone).
 * Play on this screen and Take over this screen open the schedule's dialogs aimed at it, and
 * Scheduled here lists the entries that reach it (#181).
 */
import { Badge } from '~/components/ui/badge';
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, getRouteApi, Link, notFound } from '@tanstack/react-router';
import { ChevronDownIcon, LoaderCircleIcon, MoonIcon, RotateCwIcon, ScanEyeIcon, SunIcon, UndoIcon, ZapIcon } from 'lucide-react';
import { useId, type SubmitEvent, type ReactNode } from 'react';
import { EditorFields } from '~/components/editor';
import { describeHours, DisplayHoursEditor, WeekBars } from '~/components/screens/display-hours-editor';
import { hoursProblems } from '~/lib/screen-types';
import { LabelChips, LabelEditor } from '~/components/screens/labels';
import { PlaceField } from '~/components/screens/place-field';
import { ScreenThumb } from '~/components/screens/screen-thumb';
import { ScreenStatus } from '~/components/screens/status';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '~/components/ui/dropdown-menu';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { Select } from '~/components/ui/select';
import { useHydrated } from '~/lib/hydrated';
import { useCanManage, useCanPublish, useNow, useOrgId, useRole } from '~/lib/live';
import { versionName } from '~/lib/publishes';
import { eventText } from '~/lib/audit';
import { ago, describeScreen, localClock, reachable } from '~/lib/screen-status';
import type { PlaylistView } from '~/lib/playlists';
import { describeWhen, howItReaches, runsAfter, stateWord, timeWord, type ScheduleEntryView } from '~/lib/schedule';
import { isOrientation, listedGroups, type GroupView, type ScreenView } from '~/lib/screen-types';
import { byName } from '~/lib/targets';
import { playlistsQuery } from '~/queries/playlists';
import { scheduleQuery } from '~/queries/schedule';
import { getScreen } from '~/server/screens.functions';
import { useAppStore } from '~/state/provider';
import { NEXT_PUBLISH } from '~/state/labels';
import { editorDraft, hoursDraftOf, settingsDraftOf, type ScreenAction } from '~/state/screens';
import { draftError } from '~/state/versioned-draft';

/**
 * Why the screen needs you, and the one thing that fixes it, beside its state (#367): the page's one filled button,
 * off until the page has hydrated, as the editors' are. Nothing published: play something on it, or, with no playlist
 * to play, make one. Its latest version played nothing: that publish, by its version. Revoked: pair it again.
 * Unreachable and behind: nothing here reaches it, so only why, to check its power and network.
 */
function NeedsYouFix({
  reason,
  line,
  canFix,
  fellBackFrom,
  hasPlaylists,
  onPlay,
  onMakePlaylist,
}: {
  reason: ScreenView['state']['reason'];
  line: string;
  canFix: boolean;
  fellBackFrom: { id: string; revision: number } | null;
  hasPlaylists: boolean;
  onPlay: () => void;
  onMakePlaylist: () => void;
}) {
  // Its links, like its buttons, wait for the page to hydrate: one followed before would leave the page half taken
  // over. `disabled` is the router's own: it marks the link and does not follow it.
  const hydrated = useHydrated();
  const linkLook = hydrated ? undefined : 'pointer-events-none opacity-60';
  const fix =
    reason === 'nothing_published'
      ? canFix && (hasPlaylists ? <Button onClick={onPlay}>Play on this screen…</Button> : <Button onClick={onMakePlaylist}>Make a playlist…</Button>)
      : reason === 'fallback'
        ? fellBackFrom && (
            <Button asChild className={linkLook}>
              <Link to="/publishes" search={{ id: fellBackFrom.id }} disabled={!hydrated}>
                See {versionName(fellBackFrom)}, which played nothing
              </Link>
            </Button>
          )
        : reason === 'revoked'
          ? canFix && (
              <Button asChild className={linkLook}>
                <Link to="/screens" search={{ pair: true }} disabled={!hydrated}>
                  Pair it again…
                </Link>
              </Button>
            )
          : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-status-needs-you-foreground">
      <span className="min-w-0 wrap-anywhere">{line}.</span>
      {fix && <EditorFields>{fix}</EditorFields>}
    </div>
  );
}

export const Route = createFileRoute('/_app/screens/$screenId')({
  loader: async ({ params, context: { queryClient }, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    const [detail] = await Promise.all([
      getScreen({ data: params.screenId }),
      orgId && queryClient.query(scheduleQuery(orgId)),
      orgId && queryClient.query(playlistsQuery(orgId)),
    ]);
    if (!detail) throw notFound();
    return detail;
  },
  head: ({ loaderData }) => ({ meta: [{ title: `${loaderData?.screen.name ?? 'Screen'} · SignForge` }] }),
  component: ScreenPage,
  notFoundComponent: () => (
    <div className="space-y-3">
      <h1 className="text-2xl font-semibold">Screen not found</h1>
      <p className="text-muted-foreground">
        It may have been removed, or it belongs to another organization.{' '}
        <Link to="/screens" className="font-medium text-primary underline-offset-4 hover:underline">
          Back to Screens
        </Link>
      </p>
    </div>
  ),
});

const app = getRouteApi('/_app');

function ScreenPage() {
  const { screen, fallbackPublish, groupIds, credentials, events, groups, at } = Route.useLoaderData();
  const me = app.useLoaderData().user.id;
  const orgId = useOrgId();
  const canManage = useCanManage();
  const owner = useRole() === 'owner';
  const canPublish = useCanPublish();
  const now = useNow(at);
  const openNewEntry = useAppStore((s) => s.openNewEntry);
  const startNewPlaylist = useAppStore((s) => s.startNewPlaylist);
  const openTakeover = useAppStore((s) => s.openTakeover);
  const { entries } = useSuspenseQuery(scheduleQuery(orgId)).data;
  const { playlists } = useSuspenseQuery(playlistsQuery(orgId)).data;
  const chooseWeekScreen = useAppStore((s) => s.chooseWeekScreen);
  // What it plays now (M3-19), from its published manifest: what was published, not what is drafted.
  const plays = screen.showing;
  const pageState = useAppStore((s) => s.screens.page);
  const actOnScreen = useAppStore((s) => s.actOnScreen);
  const openScreenSettings = useAppStore((s) => s.openScreenSettings);
  const openDisplayHours = useAppStore((s) => s.openDisplayHours);
  const askToRevoke = useAppStore((s) => s.askToRevoke);
  const editScreenLabels = useAppStore((s) => s.editScreenLabels);
  const labelsOpen = useAppStore((s) => s.labels.editor?.screenId === screen.id);
  const revokeScreen = useAppStore((s) => s.revokeScreen);
  // Page state belongs to one screen: another screen's notice or editor is not shown here.
  const ours = pageState.screenId === screen.id;
  const busy = ours ? pageState.busy : null;
  const notice = ours ? pageState.notice : null;
  const editing = ours ? pageState.editing : null;
  const revoking = pageState.revoking;
  const d = describeScreen(screen, now);
  const inGroups = groups.filter((g) => groupIds.includes(g.id)).toSorted(byName);
  const revoked = screen.status === 'revoked';
  const inTouch = reachable(screen);
  const run = (label: string, tool: ScreenAction['tool'], input: Record<string, unknown>, done: string) =>
    void actOnScreen(screen.id, { label, tool, input, done });

  const override = screen.displayOverride;
  const playIsTheFix = screen.state.kind === 'needs_you' && screen.state.reason === 'nothing_published' && playlists.length > 0;

  return (
    <div className="space-y-5">
      {/* The title with its state and facts, then why it needs you, then one row of actions: what it plays first, and
          what is done to the screen now in one menu, as those are rare (UX audit B3). */}
      <div className="space-y-3">
        <div className="space-y-1.5">
          <nav aria-label="Breadcrumb" className="flex gap-1.5 text-sm">
            <Link to="/screens" className="text-primary underline-offset-4 hover:underline">
              Screens
            </Link>
            <span aria-hidden className="text-muted-foreground">
              /
            </span>
            <span aria-current="page" className="min-w-0 text-muted-foreground wrap-anywhere">
              {screen.name}
            </span>
          </nav>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
            <h1 className="min-w-0 text-3xl leading-tight font-semibold tracking-tight wrap-anywhere">{screen.name}</h1>
            {/* Its own row on a phone, so the seconds since it was heard cannot push it onto another line (#375). */}
            <span className="flex items-center gap-2 tabular-nums max-sm:basis-full">
              <ScreenStatus screen={screen} now={now} />
              {screen.kind === 'browser' && <Badge title="The player in a browser tab">Test screen</Badge>}
              {screen.lastSeenAt && <span className="text-meta text-muted-foreground">last heard {ago(now - screen.lastSeenAt)} ago</span>}
            </span>
          </div>
          <p className="text-md text-muted-foreground">
            {/* No pixel size: templates fit any resolution (#463). */}
            {screen.orientation === 'portrait' ? 'Portrait' : 'Landscape'} · {inGroups.length ? `group ${inGroups.map((g) => g.name).join(', ')}` : 'No group'}{' '}
            · {screen.timezone.replaceAll('_', ' ')}
            {screen.place && ` · in ${screen.place.name}`}
            {plays?.playlist && (
              <>
                {' · '}
                <Link to="/schedule" onClick={() => chooseWeekScreen(screen.id)} className="underline underline-offset-4">
                  {plays.takeover ? 'takeover: ' : 'plays '}
                  {plays.playlist.name} now{plays.byDefault && ', the default playlist'}
                </Link>
              </>
            )}
          </p>
        </div>
        {screen.state.kind === 'needs_you' && (
          <NeedsYouFix
            reason={screen.state.reason}
            line={d.line}
            canFix={canManage}
            fellBackFrom={fallbackPublish}
            hasPlaylists={playlists.length > 0}
            onPlay={() => openNewEntry(orgId, { target: 'screen', screenId: screen.id })}
            onMakePlaylist={() => void startNewPlaylist(orgId)}
          />
        )}
        {canManage && !revoked && (
          <div className="flex flex-wrap items-center gap-2">
            <EditorFields>
              {/* When it is the fix, beside why, it is not drawn twice; the one filled button, unless a fix beside why is. */}
              {!playIsTheFix && (
                <Button
                  variant={screen.state.kind === 'needs_you' ? 'outline' : 'default'}
                  onClick={() => openNewEntry(orgId, { target: 'screen', screenId: screen.id })}
                >
                  Play on this screen…
                </Button>
              )}
              {canPublish && (
                <>
                  {/* Disruptive, and marked so: it cuts in at once over whatever the screen plays. In the menu on a phone. */}
                  <Button
                    variant="outline"
                    className="border-status-updating text-status-updating-foreground hover:bg-status-updating-muted max-sm:hidden"
                    aria-describedby="takeover-hint"
                    onClick={() => openTakeover(orgId, { target: 'screen', screenId: screen.id })}
                  >
                    <ZapIcon aria-hidden /> Take over this screen…
                  </Button>
                  <span id="takeover-hint" className="sr-only">
                    Cuts in at once over whatever the screen plays.
                  </span>
                </>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    {busy ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : null}
                    Screen
                    <ChevronDownIcon aria-hidden />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  {canPublish && (
                    <DropdownMenuItem
                      className="sm:hidden"
                      aria-describedby="takeover-hint"
                      onSelect={() => openTakeover(orgId, { target: 'screen', screenId: screen.id })}
                    >
                      <ZapIcon aria-hidden className="text-status-updating-foreground" /> Take over this screen…
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={!!busy}
                    onSelect={() =>
                      run('identify', 'screen_command', { command: 'identify' }, 'Sent. The screen shows its name for 10 seconds, if it is connected.')
                    }
                  >
                    <ScanEyeIcon aria-hidden /> Identify (10 s)
                  </DropdownMenuItem>
                  {/* A restart goes only to a screen in touch (#253): off, with the reason under the actions. */}
                  <DropdownMenuItem
                    disabled={!!busy || !inTouch}
                    aria-describedby={inTouch ? undefined : 'restart-off'}
                    onSelect={() => run('restart', 'screen_command', { command: 'restart' }, 'Sent. The player restarts and plays from its cache at once.')}
                  >
                    <RotateCwIcon aria-hidden /> Restart player
                  </DropdownMenuItem>
                  {/* A browser tab has no panel to power: it ignores wake and sleep. */}
                  {screen.kind === 'browser' ? null : override ? (
                    <DropdownMenuItem
                      disabled={!!busy}
                      onSelect={() => run('display', 'screen_command', { command: 'display_auto' }, 'Back to its display hours.')}
                    >
                      <UndoIcon aria-hidden /> Back to display hours
                    </DropdownMenuItem>
                  ) : screen.heartbeat?.displayOn === false || screen.state.kind === 'asleep' ? (
                    <DropdownMenuItem
                      disabled={!!busy}
                      onSelect={() => run('display', 'screen_command', { command: 'display_on' }, 'Waking it until its next scheduled change.')}
                    >
                      <SunIcon aria-hidden /> Wake now
                    </DropdownMenuItem>
                  ) : (
                    <DropdownMenuItem
                      disabled={!!busy}
                      onSelect={() => run('display', 'screen_command', { command: 'display_off' }, 'Sleeping it until its next scheduled change.')}
                    >
                      <MoonIcon aria-hidden /> Sleep now
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => openScreenSettings(orgId, screen, groupIds)}>Settings and groups…</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => openDisplayHours(orgId, screen)}>Display hours…</DropdownMenuItem>
                  {owner && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => askToRevoke(true)}>
                        Revoke…
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </EditorFields>
            {!inTouch && (
              <p id="restart-off" className="basis-full text-meta text-muted-foreground">
                Restart is off: the screen cannot be reached now, and a restart only reaches a screen in touch.
              </p>
            )}
          </div>
        )}
        <p role="status" className={notice?.ok === false ? 'text-sm font-medium text-destructive' : 'text-sm text-muted-foreground'}>
          {notice?.text}
        </p>
      </div>

      <div className="flex flex-wrap items-start gap-4">
        <div className="flex min-w-0 flex-[2_1_34rem] flex-col gap-4">
          <figure className="m-0 flex flex-col gap-3 rounded-xl border bg-card p-3.5">
            {/* The edge is the stage's, around the thumbnail, in the dark theme (UX audit B9). */}
            <div className="overflow-hidden rounded-lg bg-stage p-2 dark:ring-1 dark:ring-border-strong dark:ring-inset">
              {/* Its corner inside the stage's (#383): the stage's radius less its padding. */}
              <ScreenThumb screen={screen} className="rounded-[calc(var(--radius-lg)-(--spacing(2)))] dark:after:ring-0" />
            </div>
            {/* Only with something to say: nothing published is said by the thumbnail (#374). A screen showing something always has a playlist or is asleep. */}
            {screen.showing && (
              <figcaption className="flex flex-wrap justify-between gap-2 text-md">
                <span>
                  {screen.showing.spot ? (
                    <>
                      Should be showing <strong className="font-semibold">{screen.showing.spot.name}</strong>
                      {screen.showing.spot.templateName && <span className="text-meta text-muted-foreground"> · {screen.showing.spot.templateName}</span>}
                    </>
                  ) : screen.showing.asleep ? (
                    <>Should be asleep{screen.showing.wakesAt && ` until ${localClock(screen.showing.wakesAt, screen.timezone, now)}`}</>
                  ) : null}
                </span>
                {screen.showing.playlist && (
                  <span className="text-muted-foreground">
                    First of {screen.showing.spots} in {screen.showing.playlist.name}
                  </span>
                )}
              </figcaption>
            )}
            {/* Why it needs you is said once, by its state at the top (#367). */}
            {screen.showing ? (
              <p className="text-meta text-muted-foreground">
                {screen.state.kind === 'needs_you' ? '' : `${d.line}. `}Worked out from its published manifest, schedule and display hours, as the screen does;
                not a screenshot.
              </p>
            ) : (
              screen.state.kind !== 'needs_you' && <p className="text-meta text-muted-foreground">{d.line}.</p>
            )}
          </figure>

          <ScheduledHere screen={screen} entries={entries} playlists={playlists} groups={groups} now={now} />

          <Section title="Recent events">
            {events.length ? (
              <ol className="text-md">
                {events.map((e) => (
                  <li key={`${e.at}-${e.action}-${e.actor.id}`} className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-3 border-t py-2 first:border-t-0">
                    <span className="text-meta text-muted-foreground tabular-nums" title={new Date(e.at).toLocaleString()}>
                      {ago(now - e.at)} ago
                    </span>
                    <span className="wrap-anywhere">
                      {eventText(e)}{' '}
                      <span className="text-muted-foreground">{e.actor.id === me ? 'by you' : e.actor.kind === 'agent' ? 'by an agent' : 'by a member'}</span>
                    </span>
                  </li>
                ))}
              </ol>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing has been done to this screen yet.</p>
            )}
          </Section>
        </div>

        <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-4">
          <Section
            title="Labels"
            action={
              canManage && !revoked ? (
                <Button variant="link" size="sm" className="h-auto px-0 underline" aria-label="Edit labels" onClick={() => editScreenLabels(screen)}>
                  Edit
                </Button>
              ) : undefined
            }
          >
            {/* The person's labels, then those the screen's settings set, apart: "none yet" is about the first alone (UX audit B2). */}
            {Object.keys(screen.labels).length === 0 ? (
              <p className="text-sm text-muted-foreground">No labels of your own yet.</p>
            ) : (
              <LabelChips labels={screen.labels} />
            )}
            {Object.keys(screen.systemLabels).length > 0 && (
              <div className="space-y-1.5 border-t pt-2.5">
                <h3 className="text-sm font-medium text-muted-foreground">Automatic</h3>
                <LabelChips labels={{}} system={screen.systemLabels} name="Automatic labels" />
              </div>
            )}
          </Section>

          <Section title="Offline cache">
            <CacheState screen={screen} />
          </Section>

          <Section
            title="Display hours"
            action={
              canManage && !revoked ? (
                <Button variant="link" size="sm" className="h-auto px-0 underline" onClick={() => openDisplayHours(orgId, screen)}>
                  Edit
                </Button>
              ) : undefined
            }
          >
            <p className="text-md">
              <strong className="font-semibold">{describeHours(screen.displayHours)}</strong>
            </p>
            <WeekBars hours={screen.displayHours} />
            {screen.displayHours?.exceptions?.length ? (
              <ul className="text-sm text-muted-foreground">
                {screen.displayHours.exceptions.map((e) => (
                  <li key={e.date}>
                    <span className="tabular-nums">{e.date}</span>: {e.on.length ? e.on.map((w) => `${w.from}–${w.to}`).join(', ') : 'off all day'}
                  </li>
                ))}
              </ul>
            ) : null}
            {override && (
              <p className="text-sm">
                {override.state === 'on' ? 'Woken' : 'Put to sleep'} from the CMS until {localClock(override.until, screen.timezone, now)}.
              </p>
            )}
            <p className="text-meta text-muted-foreground">The panel powers off outside these hours. A change reaches the screen with the next publish.</p>
          </Section>

          <Section title="Versions">
            {/* One size and baseline for every value; mono only for an id or a version, words in sans (UX audit C4, #375). */}
            <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-1.5 text-md">
              <dt className="text-muted-foreground">Published</dt>
              <dd>{short(screen.desiredManifestId)}</dd>
              <dt className="text-muted-foreground">Playing</dt>
              <dd>{short(screen.reportedManifestId ?? screen.heartbeat?.activeManifestId ?? null)}</dd>
              <dt className="text-muted-foreground">Kept</dt>
              <dd>{short(screen.previousManifestId)}</dd>
              <dt className="text-muted-foreground">Player</dt>
              <dd>
                {(screen.heartbeat?.playerVersion ?? screen.playerVersion) ? (
                  <>
                    <span className="font-mono">{screen.heartbeat?.playerVersion ?? screen.playerVersion}</span>
                    {/* The release number its updates go by (#628), for a build the release workflow made. */}
                    {screen.heartbeat?.playerRelease != null && (
                      <>
                        {' '}
                        · release <span className="font-mono">{screen.heartbeat.playerRelease}</span>
                      </>
                    )}
                  </>
                ) : (
                  'none'
                )}
              </dd>
              {/* Which player releases its device installs (#628), and those its supervisor rolled back: a device's only, as
                  a browser screen has no supervisor to install one. */}
              {screen.kind === 'device' && (
                <>
                  <dt className="text-muted-foreground">Updates</dt>
                  <dd>{screen.playerChannel === 'canary' ? 'Canary: each player release first' : 'Stable: player releases once promoted'}</dd>
                </>
              )}
              {!!screen.heartbeat?.failedReleases.length && (
                <>
                  <dt className="text-muted-foreground">Rolled back</dt>
                  <dd>
                    {screen.heartbeat.failedReleases.map((f, i) => (
                      <span key={f.version} className="block">
                        Release <span className="font-mono">{f.version}</span>:{' '}
                        {f.reason === 'not-alive' ? 'it never came up' : f.reason === 'stopped' ? 'it stopped running' : 'it failed'}
                        {i === 0 && ', so the screen kept the one before'}
                      </span>
                    ))}
                  </dd>
                </>
              )}
              <dt className="text-muted-foreground">Clock</dt>
              <dd>
                {screen.heartbeat
                  ? screen.heartbeat.clockTrusted
                    ? `trusted, ${Math.round(Math.abs(screen.heartbeat.driftMs) / 1000)} s from server`
                    : 'not trusted'
                  : 'none'}
              </dd>
            </dl>
          </Section>
        </div>
      </div>

      {editing === 'settings' && <SettingsDialog screen={screen} groups={groups} />}
      {editing === 'hours' && <HoursDialog screen={screen} />}
      {labelsOpen && <LabelsDialog orgId={orgId} screen={screen} />}
      <AlertDialog open={revoking} onOpenChange={askToRevoke}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke {screen.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The screen loses its credential at once: it wipes its content, stops playing and shows a new pairing code. It leaves the Screens list, its counts
              and the group pickers; the Retired filter still shows it. This cannot be undone; to use the screen again, pair it again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() =>
                void revokeScreen(
                  screen.id,
                  credentials.filter((c) => c.revokedAt == null).map((c) => c.id),
                )
              }
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** An identifier, in mono and cut to 7 characters; none is a word, not mono (#375). */
const short = (id: string | null) =>
  id ? (
    <span title={id} className="font-mono">
      {id.slice(0, 7)}
    </span>
  ) : (
    'none'
  );

/** The entries that reach this screen, each with how it gets there, as drafted, and the Schedule page to change them on. */
function ScheduledHere({
  screen,
  entries,
  playlists,
  groups,
  now,
}: {
  screen: ScreenView;
  entries: ScheduleEntryView[];
  playlists: PlaylistView[];
  groups: GroupView[];
  now: number;
}) {
  const chooseWeekScreen = useAppStore((s) => s.chooseWeekScreen);
  const names = new Map(playlists.map((p) => [p.id, p.name]));
  // A takeover over by now, as drafted and on screens, plays nowhere again.
  const here = entries.flatMap((e) => {
    const how = howItReaches(e, screen.id, groups);
    return how && (!e.takeover || runsAfter(e, now) || runsAfter(e.live, now)) ? [{ e, how }] : [];
  });
  return (
    <Section
      title="Scheduled here"
      action={
        <Link to="/schedule" onClick={() => chooseWeekScreen(screen.id)} className="text-sm text-primary underline-offset-4 hover:underline">
          Schedule
        </Link>
      }
    >
      {here.length ? (
        <ul className="divide-y text-md">
          {here.map(({ e, how }) => (
            <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 py-2 first:pt-0 last:pb-0">
              <span>
                <strong className="font-semibold">{names.get(e.playlistId) ?? 'A removed playlist'}</strong>{' '}
                <span className="text-muted-foreground">
                  · {how} · {e.takeover ? `takeover until ${timeWord((e.live ?? e).endsAt ?? '')}` : describeWhen(e)}
                </span>
              </span>
              <span className="text-meta text-muted-foreground">{stateWord(e)}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No entry reaches it: it plays the default playlist.</p>
      )}
    </Section>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-2.5 rounded-xl border bg-card px-4 py-3.5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id={id} className="text-base font-semibold">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function CacheState({ screen }: { screen: ScreenView }) {
  const hb = screen.heartbeat;
  if (!hb) return <p className="text-sm text-muted-foreground">Not heard from yet.</p>;
  if (!screen.desiredManifestId) return <p className="text-sm text-muted-foreground">Nothing to cache yet: nothing is published to it.</p>;
  const missing = hb.filesMissing;
  const onLatest = (screen.reportedManifestId ?? hb.activeManifestId) === screen.desiredManifestId;
  return (
    <div className="flex items-baseline gap-2.5">
      <strong className="text-lg font-semibold">
        {missing ? `${missing} ${missing === 1 ? 'file' : 'files'} to fetch` : onLatest ? 'Complete' : 'Switching'}
      </strong>
      <span className="text-sm text-muted-foreground">{missing ? 'plays the last version meanwhile' : 'can play offline'}</span>
    </div>
  );
}

function SettingsDialog({ screen, groups: all }: { screen: ScreenView; groups: GroupView[] }) {
  const id = useId();
  const groups = listedGroups(all);
  const draft = useAppStore((s) => settingsDraftOf(s.screens, screen.id));
  const saving = useAppStore((s) => editorDraft(s.screens)?.state.kind === 'saving');
  const renameDraft = useAppStore((s) => s.renameDraft);
  const chooseDraftZone = useAppStore((s) => s.chooseDraftZone);
  const chooseDraftOrientation = useAppStore((s) => s.chooseDraftOrientation);
  const toggleDraftGroup = useAppStore((s) => s.toggleDraftGroup);
  const nameNewGroup = useAppStore((s) => s.nameNewGroup);
  const saveScreenSettings = useAppStore((s) => s.saveScreenSettings);
  const close = useAppStore((s) => s.closeScreenEditor);
  const zones = Intl.supportedValuesOf('timeZone');
  if (!draft) return null;

  function save(e: SubmitEvent) {
    e.preventDefault();
    void saveScreenSettings(screen, groups);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Settings</DialogTitle>
          <DialogDescription>Time zone, orientation and place reach the screen with the next publish.</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-n`}>Name</Label>
            <Input id={`${id}-n`} value={draft.name} onChange={(e) => renameDraft(e.target.value)} maxLength={100} required />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-tz`}>Time zone</Label>
            <Select
              id={`${id}-tz`}
              value={draft.timezone}
              onValueChange={chooseDraftZone}
              native
              options={zones.map((z) => ({ value: z, label: z.replaceAll('_', ' ') }))}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-o`}>Orientation</Label>
            <Select
              id={`${id}-o`}
              value={draft.orientation}
              onValueChange={(chosen) => {
                if (isOrientation(chosen)) chooseDraftOrientation(chosen);
              }}
              options={[
                { value: 'landscape', label: 'Landscape (16:9)' },
                { value: 'portrait', label: 'Portrait (9:16)' },
              ]}
            />
          </div>
          <PlaceField form="settings" id={id} place={draft.place} timezone={draft.timezone} onUseZone={chooseDraftZone} />
          <fieldset className="grid gap-2">
            <legend className="mb-1.5 text-sm font-medium">Groups</legend>
            {groups.length > 0 && (
              <div className="flex flex-wrap gap-x-4 gap-y-2">
                {groups.toSorted(byName).map((g) => (
                  <label key={g.id} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={draft.groupIds.includes(g.id)}
                      onChange={(e) => toggleDraftGroup(g.id, e.target.checked)}
                    />
                    {g.name}
                  </label>
                ))}
              </div>
            )}
            <div className="grid gap-1.5">
              <Label htmlFor={`${id}-g`}>New group</Label>
              <Input
                id={`${id}-g`}
                value={draft.newGroup}
                onChange={(e) => nameNewGroup(e.target.value)}
                maxLength={100}
                placeholder="Front of house"
                aria-describedby={`${id}-g-help`}
              />
              <p id={`${id}-g-help`} className="text-xs text-muted-foreground">
                Made with this screen in it. Schedule a playlist for a group on the Schedule page.
              </p>
            </div>
          </fieldset>
          <SaveError />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !draft.name.trim()}>
              {saving && <LoaderCircleIcon className="animate-spin" aria-hidden />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The screen's labels, as rows to type; saved as one merge, so it refuses no one else's edit. */
function LabelsDialog({ orgId, screen }: { orgId: string; screen: ScreenView }) {
  const editor = useAppStore((s) => s.labels.editor);
  const close = useAppStore((s) => s.closeLabelEditor);
  const saveScreenLabels = useAppStore((s) => s.saveScreenLabels);
  function save(e: SubmitEvent) {
    e.preventDefault();
    void saveScreenLabels(orgId, screen);
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Labels</DialogTitle>
          <DialogDescription>{NEXT_PUBLISH}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4">
          <LabelEditor target={{ screenId: screen.id }} own={screen.labels} titled={false} />
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">From its settings</p>
            <LabelChips labels={{}} system={screen.systemLabels} name="From its settings" />
          </div>
          <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
            {editor?.error}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={editor?.pending}>
              {editor?.pending && <LoaderCircleIcon className="animate-spin" aria-hidden />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Why a save was refused; when the screen changed since the editor opened, a reload to start again from what is there now. */
function SaveError() {
  const error = useAppStore((s) => {
    const d = editorDraft(s.screens);
    return d ? draftError(d.state) : null;
  });
  const stale = useAppStore((s) => editorDraft(s.screens)?.state.kind === 'stale');
  const reload = useAppStore((s) => s.reloadScreenEditor);
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-sm font-medium text-destructive empty:hidden">
      {error}
      {stale && (
        <Button type="button" variant="outline" size="sm" onClick={() => void reload()}>
          <RotateCwIcon aria-hidden /> Reload
        </Button>
      )}
    </div>
  );
}

function HoursDialog({ screen }: { screen: ScreenView }) {
  const hours = useAppStore((s) => hoursDraftOf(s.screens, screen.id));
  const saving = useAppStore((s) => editorDraft(s.screens)?.state.kind === 'saving');
  const editDraftHours = useAppStore((s) => s.editDraftHours);
  const saveDisplayHours = useAppStore((s) => s.saveDisplayHours);
  const close = useAppStore((s) => s.closeScreenEditor);
  const ok = hoursProblems(hours).length === 0;

  function save(e: SubmitEvent) {
    e.preventDefault();
    if (ok) void saveDisplayHours(screen);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Display hours for {screen.name}</DialogTitle>
          <DialogDescription>
            In the screen's time zone, {screen.timezone.replaceAll('_', ' ')}. The change reaches the screen with the next publish.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="grid gap-4">
          <DisplayHoursEditor value={hours} onChange={editDraftHours} headed />
          <SaveError />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || !ok}>
              {saving && <LoaderCircleIcon className="animate-spin" aria-hidden />} Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
