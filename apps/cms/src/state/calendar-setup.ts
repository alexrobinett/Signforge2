/**
 * Google Calendar's setup (#87, src/routes/_app/integrations_/google-calendar.tsx): which step is
 * shown, the account's calendars as `find_connection_resources` found them, the ones picked, how far
 * ahead and how often, each picked calendar's test read, and the sources Finish makes. The account
 * is in the page's URL (`?connection=`), so the way back from Google's consent lands on it.
 */
import { type CalendarChoice, type CalendarRead, type HorizonDays, overSourceCap, type RefreshS, type Step } from '~/lib/google-calendar';
import { callTool, toolMessage } from '~/lib/tools';
import { dataSourceKeys, dataSourcesQuery } from '~/queries/spots';
import type { SliceCreator } from './store';

type Calendars = { kind: 'idle' } | { kind: 'loading' } | { kind: 'loaded'; list: CalendarChoice[] } | { kind: 'failed'; message: string };
type Test = { kind: 'reading' } | { kind: 'read'; read: CalendarRead } | { kind: 'failed'; message: string };

interface CalendarSetupState {
  step: Step;
  /** The account the calendars were found for; another one's starts the setup again. */
  connectionId: string | null;
  calendars: Calendars;
  /** The calendars picked, by id, each with the idempotency key its source is made with, so a retried Finish makes none twice. */
  picked: Record<string, string>;
  horizonDays: HorizonDays;
  refreshS: RefreshS;
  tests: Record<string, Test>;
  /** The picked calendars Finish has made a source of, so a Finish tried again counts only the rest against the cap. */
  made: string[];
  finishing: boolean;
  error: string | null;
}

export interface CalendarSetupSlice {
  calendarSetup: CalendarSetupState;
  /** Shows a step; the calendars step finds the account's calendars when it has none yet. */
  goToCalendarStep: (step: Step, connectionId: string) => Promise<void>;
  toggleCalendar: (id: string) => void;
  chooseHorizon: (days: HorizonDays) => void;
  chooseRefresh: (seconds: RefreshS) => void;
  /** Reads each picked calendar now, as its source will be read, and shows the Test step. */
  testCalendars: (connectionId: string) => Promise<void>;
  /** Makes one calendar source of each picked calendar, then goes to Integrations, where they are listed. */
  finishCalendarSetup: (orgId: string, connectionId: string) => Promise<void>;
}

const initial: CalendarSetupState = {
  step: 1,
  connectionId: null,
  calendars: { kind: 'idle' },
  picked: {},
  horizonDays: 1,
  refreshS: 300,
  tests: {},
  made: [],
  finishing: false,
  error: null,
};

export const createCalendarSetupSlice: SliceCreator<CalendarSetupSlice> = (set, get, { queryClient, router }) => {
  const setup = (change: (s: CalendarSetupState) => CalendarSetupState) => set((s) => ({ calendarSetup: change(s.calendarSetup) }));
  /** The state for `connectionId`: what was kept for it, or a fresh start for another account. */
  const forAccount = (s: CalendarSetupState, connectionId: string) => (s.connectionId === connectionId ? s : { ...initial, connectionId });

  async function findCalendars(connectionId: string) {
    setup((s) => ({ ...s, calendars: { kind: 'loading' } }));
    try {
      const { resources } = await callTool('find_connection_resources', { connectionId });
      setup((s) => (s.connectionId === connectionId ? { ...s, calendars: { kind: 'loaded', list: resources } } : s));
    } catch (err) {
      setup((s) => (s.connectionId === connectionId ? { ...s, calendars: { kind: 'failed', message: toolMessage(err) } } : s));
    }
  }

  return {
    calendarSetup: initial,

    async goToCalendarStep(step, connectionId) {
      setup((s) => ({ ...forAccount(s, connectionId), step, error: null }));
      const { calendars } = get().calendarSetup;
      if (step === 2 && (calendars.kind === 'idle' || calendars.kind === 'failed')) await findCalendars(connectionId);
    },

    toggleCalendar: (id) =>
      setup((s) => {
        const { [id]: was, ...rest } = s.picked;
        return { ...s, picked: was === undefined ? { ...s.picked, [id]: crypto.randomUUID() } : rest, error: null };
      }),

    chooseHorizon: (horizonDays) => setup((s) => ({ ...s, horizonDays, tests: {} })),

    chooseRefresh: (refreshS) => setup((s) => ({ ...s, refreshS })),

    async testCalendars(connectionId) {
      const { picked, horizonDays } = get().calendarSetup;
      const ids = Object.keys(picked);
      setup((s) => ({ ...s, step: 4, tests: Object.fromEntries(ids.map((id) => [id, { kind: 'reading' } as const])) }));
      await Promise.all(
        ids.map(async (resource) => {
          let test: Test;
          try {
            test = { kind: 'read', read: await callTool('read_connection_resource', { connectionId, resource, horizonDays }) };
          } catch (err) {
            test = { kind: 'failed', message: toolMessage(err) };
          }
          setup((s) => (s.connectionId === connectionId ? { ...s, tests: { ...s.tests, [resource]: test } } : s));
        }),
      );
    },

    async finishCalendarSetup(orgId, connectionId) {
      const { picked, made, calendars, horizonDays, refreshS, finishing } = get().calendarSetup;
      if (finishing) return;
      const names = new Map(calendars.kind === 'loaded' ? calendars.list.map((c) => [c.id, c.name]) : []);
      const toMake = Object.entries(picked).filter(([resource]) => !made.includes(resource));
      setup((s) => ({ ...s, finishing: true, error: null }));
      try {
        const { dataSources } = await queryClient.query({ ...dataSourcesQuery(orgId), staleTime: 0 });
        const over = overSourceCap(toMake.length, dataSources.length);
        if (over) {
          setup((s) => ({ ...s, finishing: false, error: over }));
          return;
        }
        for (const [resource, idempotencyKey] of toMake) {
          await callTool('save_data_source', {
            name: names.get(resource) ?? 'Google calendar',
            format: 'ical',
            connectionId,
            resource,
            horizonDays,
            refreshS,
            idempotencyKey,
          });
          setup((s) => ({ ...s, made: [...s.made, resource] }));
        }
        await queryClient.invalidateQueries({ queryKey: dataSourceKeys.all(orgId), exact: true });
        set({ calendarSetup: initial });
        await router.navigate({ to: '/integrations', search: { show: 'connected' } });
      } catch (err) {
        setup((s) => ({ ...s, finishing: false, error: toolMessage(err) }));
      }
    },
  };
};
