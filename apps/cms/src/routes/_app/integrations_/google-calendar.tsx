/**
 * Google Calendar's setup (#87, canvas board IntegrationGCal): sign in with Google, pick calendars
 * and rooms, see how their fields fill the Agenda and Room status templates and how private events
 * show, test them with today's events, and choose how often they refresh. Finish makes one calendar
 * source of each, which any agenda spot then picks as it picks an iCal link. The account is in the
 * URL (`?connection=`): Google's consent comes back to Integrations, whose notice links here with it.
 * The steps, the picks and the test reads are the store's (src/state/calendar-setup.ts).
 */
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { EditorFields } from '~/components/editor';
import { NicknameField } from '~/components/integrations/nickname-field';
import { Button } from '~/components/ui/button';
import {
  type CalendarChoice,
  eventsOf,
  FIELD_MAP,
  GOOGLE_CALENDAR,
  HORIZONS,
  longestTitle,
  readWords,
  REFRESHES,
  STEPS,
  type Step,
} from '~/lib/google-calendar';
import type { ConnectionView } from '~/lib/integrations';
import { useCanPublish, useOrgId } from '~/lib/live';
import { cn } from '~/lib/utils';
import { connectionsQuery } from '~/queries/integrations';
import { useAppStore } from '~/state/provider';

interface Search {
  connection?: string;
}

export const Route = createFileRoute('/_app/integrations_/google-calendar')({
  validateSearch: (s: Record<string, unknown>): Search => (typeof s.connection === 'string' && s.connection ? { connection: s.connection } : {}),
  loader: async ({ context: { queryClient }, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    if (orgId) await queryClient.query({ ...connectionsQuery(orgId), staleTime: 0 });
  },
  head: () => ({ meta: [{ title: 'Google Calendar · Integrations · SignForge' }] }),
  component: GoogleCalendarSetup,
});

function GoogleCalendarSetup() {
  const orgId = useOrgId();
  const canPublish = useCanPublish();
  const search = Route.useSearch();
  const { connections, providers } = useSuspenseQuery(connectionsQuery(orgId)).data;
  const accounts = connections.filter((c) => c.provider === GOOGLE_CALENDAR && c.status === 'active');
  const account = accounts.find((c) => c.id === search.connection) ?? (search.connection ? undefined : accounts[0]);
  const kept = useAppStore((s) => s.calendarSetup);
  // What the store kept is for one account: another's setup starts again.
  const step: Step = account && kept.connectionId === account.id ? kept.step : 1;

  return (
    <div className="space-y-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <nav aria-label="Breadcrumb" className="text-md text-muted-foreground">
            <Link to="/integrations" className="underline-offset-4 hover:underline">
              Integrations
            </Link>{' '}
            / Google Calendar
          </nav>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Google Calendar</h1>
          <p className="max-w-2xl text-muted-foreground">Feeds the Agenda and Room status templates.</p>
        </div>
        <Button variant="outline" asChild>
          <Link to="/integrations">Cancel setup</Link>
        </Button>
      </header>
      {!providers.includes(GOOGLE_CALENDAR) ? (
        <p className="max-w-2xl rounded-xl border bg-card p-4">
          Google Calendar is not switched on for this SignForge yet. Whoever runs it adds a Google OAuth client, and then this page asks you to sign in.
        </p>
      ) : !canPublish ? (
        <p className="max-w-2xl rounded-xl border bg-card p-4">
          Screens follow a calendar’s changes without a publish, so only people who may publish add calendars. Ask one of them to set this up.
        </p>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[260px_minmax(0,1fr)]">
          <Steps step={step} account={account} />
          <section aria-labelledby="step-h" className="flex min-w-0 flex-col gap-4 rounded-xl border bg-card p-4 sm:p-6">
            <div className="flex flex-col gap-0.5">
              {/* The list of steps scrolls on a phone: where this one is, said here. */}
              <p className="text-sm text-muted-foreground lg:hidden">
                Step {step} of {STEPS.length}
              </p>
              <h2 id="step-h" className="text-xl font-semibold tracking-tight">
                {STEPS.find((s) => s.n === step)?.heading}
              </h2>
            </div>
            <EditorFields>
              {step === 1 || !account ? (
                <SignIn account={account} accounts={accounts} />
              ) : step === 2 ? (
                <PickCalendars connectionId={account.id} />
              ) : step === 3 ? (
                <MatchFields connectionId={account.id} />
              ) : step === 4 ? (
                <TestCalendars connectionId={account.id} />
              ) : (
                <Refresh orgId={orgId} connectionId={account.id} />
              )}
            </EditorFields>
          </section>
        </div>
      )}
    </div>
  );
}

/** The steps, as the board lists them: done ones ticked, and a button back to each; the current one marked. */
function Steps({ step, account }: { step: Step; account: ConnectionView | undefined }) {
  const go = useAppStore((s) => s.goToCalendarStep);
  const picked = useAppStore((s) => Object.keys(s.calendarSetup.picked).length);
  const horizonDays = useAppStore((s) => s.calendarSetup.horizonDays);
  const refreshS = useAppStore((s) => s.calendarSetup.refreshS);
  const subs: Record<Step, string | undefined> = {
    1: account?.nickname,
    2: picked ? `${picked} picked` : undefined,
    3: HORIZONS.find((h) => h.days === horizonDays)?.label,
    4: 'With live events',
    5: `Every ${REFRESHES.find((r) => r.seconds === refreshS)?.label}`,
  };
  return (
    <ol aria-label="Steps" className="flex gap-1 overflow-x-auto lg:flex-col">
      {STEPS.map((s) => {
        const { n } = s;
        const done = n < step;
        const sub = subs[n];
        const body = (
          <>
            <span
              aria-hidden
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full border text-sm',
                done
                  ? 'border-primary bg-primary text-primary-foreground'
                  : n === step
                    ? 'border-primary text-primary'
                    : 'border-border-strong text-muted-foreground',
              )}
            >
              {done ? '✓' : n}
            </span>
            <span className="flex min-w-0 flex-col">
              {done && <span className="sr-only">Back to </span>}
              <span className="lg:hidden">{s.short}</span>
              <span className="hidden lg:inline">{s.title}</span>
              {sub && <span className="hidden truncate text-sm font-normal text-muted-foreground lg:inline">{sub}</span>}
              {done && <span className="sr-only"> (done)</span>}
            </span>
          </>
        );
        const look = cn('flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-md', n === step && 'bg-accent font-semibold');
        return (
          <li key={s.title} className="shrink-0" aria-current={n === step ? 'step' : undefined}>
            {done && account ? (
              <button type="button" onClick={() => void go(n, account.id)} className={cn(look, 'hover:bg-accent')}>
                {body}
              </button>
            ) : (
              <span className={look}>{body}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

function SignIn({ account, accounts }: { account: ConnectionView | undefined; accounts: ConnectionView[] }) {
  const connect = useAppStore((s) => s.connect);
  const opening = useAppStore((s) => s.integrations.connecting?.id === GOOGLE_CALENDAR);
  const error = useAppStore((s) => s.integrations.connectError);
  const go = useAppStore((s) => s.goToCalendarStep);
  const nickname = useAppStore((s) => s.integrations.nickname);
  const typeNickname = useAppStore((s) => s.typeNickname);
  return (
    <div className="flex flex-col gap-4 text-md">
      <p className="max-w-2xl">
        Use a shared account that can see the room calendars, such as facilities@. SignForge asks for read-only access to calendars and nothing else:
      </p>
      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
        <li>See the names of your calendars and rooms</li>
        <li>See the events on all the calendars the account can see</li>
      </ul>
      <p className="max-w-2xl">Google grants that for every calendar at once. SignForge reads only the ones you choose next.</p>
      {account ? (
        <p className="break-words">
          Connected as <strong>{account.nickname}</strong>
          {account.account !== null && <span className="text-muted-foreground"> ({account.account})</span>}
        </p>
      ) : (
        accounts.length > 0 && <p>That account is not connected any more. Sign in again, or choose another from Integrations.</p>
      )}
      <NicknameField
        id="calendar-nickname"
        value={nickname}
        onChange={typeNickname}
        label={account ? 'Name for another account (optional)' : 'Name for this account (optional)'}
      />
      <div className="flex flex-wrap gap-2">
        {account && <Button onClick={() => void go(2, account.id)}>Continue</Button>}
        <Button variant={account ? 'outline' : 'default'} aria-disabled={opening} onClick={() => !opening && void connect(GOOGLE_CALENDAR)}>
          {opening ? 'Opening Google…' : account ? 'Use another account' : 'Sign in with Google'}
        </Button>
      </div>
      <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
        {error}
      </p>
    </div>
  );
}

function PickCalendars({ connectionId }: { connectionId: string }) {
  const calendars = useAppStore((s) => s.calendarSetup.calendars);
  const picked = useAppStore((s) => s.calendarSetup.picked);
  const toggle = useAppStore((s) => s.toggleCalendar);
  const go = useAppStore((s) => s.goToCalendarStep);
  const count = Object.keys(picked).length;
  return (
    <div className="flex flex-col gap-4 text-md">
      <p className="text-muted-foreground">Each one becomes a calendar source you can put on any agenda or room spot.</p>
      {calendars.kind === 'loaded' ? (
        calendars.list.length ? (
          <ul className="flex flex-col gap-2">
            {calendars.list.map((c: CalendarChoice) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-start gap-3 rounded-lg border bg-background px-3 py-2.5">
                  <input type="checkbox" className="mt-1 size-4 accent-primary" checked={c.id in picked} onChange={() => toggle(c.id)} />
                  <span className="flex min-w-0 flex-col">
                    <span className="break-words font-medium">{c.name}</span>
                    <span className="text-sm text-muted-foreground">{c.kind}</span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
        ) : (
          <p>This account can see no calendar’s events. Share the rooms with it as “See all event details”, then come back.</p>
        )
      ) : calendars.kind === 'failed' ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-destructive">
            {calendars.message}
          </p>
          <Button variant="outline" onClick={() => void go(2, connectionId)}>
            Try again
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">Finding the calendars…</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!count} onClick={() => void go(3, connectionId)}>
          {count ? `Continue with ${count} ${count === 1 ? 'calendar' : 'calendars'}` : 'Pick a calendar'}
        </Button>
        <Button variant="outline" onClick={() => void go(1, connectionId)}>
          Back
        </Button>
      </div>
    </div>
  );
}

function MatchFields({ connectionId }: { connectionId: string }) {
  const horizonDays = useAppStore((s) => s.calendarSetup.horizonDays);
  const choose = useAppStore((s) => s.chooseHorizon);
  const test = useAppStore((s) => s.testCalendars);
  const go = useAppStore((s) => s.goToCalendarStep);
  return (
    <div className="flex flex-col gap-5 text-md">
      <p className="text-muted-foreground">
        What the Agenda and Room status templates show, and where it comes from. Private events never leave the server with their titles.
      </p>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead className="text-sm text-muted-foreground">
            <tr className="border-b">
              <th className="py-2 pr-3 font-medium">Agenda field</th>
              <th className="py-2 pr-3 font-medium">From Google Calendar</th>
              <th className="py-2 font-medium">A private event</th>
            </tr>
          </thead>
          <tbody>
            {FIELD_MAP.map((m) => (
              <tr key={m.field} className="border-b">
                <td className="py-2 pr-3 font-medium">{m.field}</td>
                <td className="py-2 pr-3">{m.from}</td>
                <td className="py-2 text-muted-foreground">{m.private}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul className="flex flex-col gap-2">
        <li className="rounded-lg border bg-background px-3 py-2.5">
          <strong className="font-medium">Private events show as “Booked”.</strong>{' '}
          <span className="text-muted-foreground">Only their time: no title, room or organiser reaches a screen.</span>
        </li>
        <li className="rounded-lg border bg-background px-3 py-2.5">
          <strong className="font-medium">Declined and cancelled events are skipped.</strong>
        </li>
      </ul>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">Show events from</legend>
        {HORIZONS.map((h) => (
          <label key={h.days} className="flex cursor-pointer items-start gap-3 rounded-lg border bg-background px-3 py-2.5">
            <input type="radio" name="horizon" className="mt-1 accent-primary" checked={horizonDays === h.days} onChange={() => choose(h.days)} />
            <span className="flex flex-col">
              <span>{h.label}</span>
              <span className="text-sm text-muted-foreground">{h.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-sm text-muted-foreground">How many events a spot shows, and its words for an empty day, are set on the spot itself.</p>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => void test(connectionId)}>Test with live data</Button>
        <Button variant="outline" onClick={() => void go(2, connectionId)}>
          Back
        </Button>
      </div>
    </div>
  );
}

const whenWords = (e: { start: string; allDay: boolean }) =>
  e.allDay
    ? new Date(`${e.start}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
    : new Date(e.start).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });

function TestCalendars({ connectionId }: { connectionId: string }) {
  const tests = useAppStore((s) => s.calendarSetup.tests);
  const calendars = useAppStore((s) => s.calendarSetup.calendars);
  const go = useAppStore((s) => s.goToCalendarStep);
  const test = useAppStore((s) => s.testCalendars);
  const names = new Map(calendars.kind === 'loaded' ? calendars.list.map((c) => [c.id, c.name]) : []);
  const all = Object.values(tests);
  const reading = all.some((t) => t.kind === 'reading');
  const failed = all.filter((t) => t.kind === 'failed').length;
  return (
    <div className="flex flex-col gap-4 text-md">
      <p className="text-muted-foreground">Each calendar read now, as the server will read it. Nothing is saved yet.</p>
      {!reading && (
        <p
          role="status"
          className={cn(
            'rounded-lg border px-3 py-2.5 font-medium',
            failed ? 'border-destructive/40 text-destructive' : 'border-status-online/40 text-status-online-foreground',
          )}
        >
          {failed
            ? `${failed} of ${all.length} ${all.length === 1 ? 'calendar' : 'calendars'} could not be read.`
            : `Read ${all.length} ${all.length === 1 ? 'calendar' : 'calendars'}: ready to add.`}
        </p>
      )}
      <ul className="flex flex-col gap-3" aria-live="polite">
        {Object.entries(tests).map(([id, t]) => {
          const events = t.kind === 'read' ? eventsOf(t.read) : [];
          const longest = longestTitle(events);
          return (
            <li key={id} className="flex flex-col gap-1.5 rounded-lg border bg-background px-3 py-2.5">
              <strong className="break-words font-semibold">{names.get(id) ?? id}</strong>
              {t.kind === 'reading' && <span className="text-muted-foreground">Reading…</span>}
              {t.kind === 'failed' && (
                <span role="alert" className="text-destructive">
                  {t.message}
                </span>
              )}
              {t.kind === 'read' && (
                <>
                  <span>{readWords(t.read)}</span>
                  {longest && (
                    <span className="break-words text-sm text-muted-foreground">
                      Longest title: “{longest}” ({[...longest].length} characters)
                    </span>
                  )}
                  {events.length > 0 && (
                    <ul className="mt-1 flex flex-col gap-0.5 text-sm">
                      {events.slice(0, 5).map((e, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: two events can share a title and a time.
                        <li key={i} className="flex gap-3">
                          <span className="w-32 shrink-0 tabular-nums text-muted-foreground">{whenWords(e)}</span>
                          <span className="min-w-0 break-words">{e.title}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button aria-disabled={reading} onClick={() => !reading && void go(5, connectionId)}>
          Looks right
        </Button>
        <Button variant="outline" aria-disabled={reading} onClick={() => !reading && void test(connectionId)}>
          Test again
        </Button>
        <Button variant="outline" onClick={() => void go(3, connectionId)}>
          Change fields
        </Button>
      </div>
    </div>
  );
}

function Refresh({ orgId, connectionId }: { orgId: string; connectionId: string }) {
  const refreshS = useAppStore((s) => s.calendarSetup.refreshS);
  const count = useAppStore((s) => Object.keys(s.calendarSetup.picked).length);
  const finishing = useAppStore((s) => s.calendarSetup.finishing);
  const error = useAppStore((s) => s.calendarSetup.error);
  const choose = useAppStore((s) => s.chooseRefresh);
  const finish = useAppStore((s) => s.finishCalendarSetup);
  const go = useAppStore((s) => s.goToCalendarStep);
  return (
    <div className="flex flex-col gap-4 text-md">
      <p className="max-w-2xl text-muted-foreground">
        SignForge’s server reads the calendars on this timer and sends changes to screens. Screens never talk to Google, and keep the last good copy if Google
        cannot be reached. A calendar that keeps failing shows on the Integrations page.
      </p>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-2 font-semibold">Refresh every</legend>
        {REFRESHES.map((r) => (
          <label key={r.seconds} className="flex cursor-pointer items-start gap-3 rounded-lg border bg-background px-3 py-2.5">
            <input type="radio" name="refresh" className="mt-1 accent-primary" checked={refreshS === r.seconds} onChange={() => choose(r.seconds)} />
            <span className="flex flex-col">
              <span>{r.label}</span>
              <span className="text-sm text-muted-foreground">{r.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <p role="alert" className="text-sm font-medium text-destructive empty:hidden">
        {error}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button aria-disabled={finishing} onClick={() => void finish(orgId, connectionId)}>
          {finishing ? 'Adding…' : `Finish and add ${count} ${count === 1 ? 'calendar' : 'calendars'}`}
        </Button>
        <Button variant="outline" onClick={() => void go(4, connectionId)}>
          Back
        </Button>
      </div>
    </div>
  );
}
