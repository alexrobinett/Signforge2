/**
 * The Integrations page (issue #80, canvas board Integrations): the org's data sources as
 * `list_data_sources` shows them, a failing one in words, and the catalogue of connectors with
 * what is built and what is planned. Only the built ones do anything; the roadmap is #81.
 */
import { keepsFor, keepsForWords } from './live-data';
import type { ToolOutput } from '@signforge/tools/outputs';

const DAY_MS = 86_400_000;

/** One data source as `list_data_sources` lists it: the view `get_data_source` gives too, with its health and the spots that read it. */
export type ListedSource = ToolOutput<'list_data_sources'>['dataSources'][number];

export type SourceFormat = ListedSource['format'];

/**
 * What the page groups sources by: their format, with a CSV and a JSON table one kind (issue #84), the two a system
 * pushes another (#86), and those read through an account apart.
 */
export type SourceKind = Exclude<SourceFormat, 'csv' | 'json-table' | 'push' | 'push-table'> | 'table' | 'push' | 'provider';
export function kindOf({ format, connectionId }: Pick<ListedSource, 'format' | 'connectionId'>): SourceKind {
  if (connectionId !== null) return 'provider';
  if (format === 'csv' || format === 'json-table') return 'table';
  if (format === 'push' || format === 'push-table') return 'push';
  return format;
}

/** A source a system pushes to (#86), never polled. */
export const isPush = (s: Pick<ListedSource, 'format' | 'connectionId'>) => kindOf(s) === 'push';

/** An account the org connected at a provider, as `list_connections` lists it; never its credentials. */
export type ConnectionView = ToolOutput<'list_connections'>['connections'][number];

const PROVIDER_NAMES: Record<string, string> = { 'google-calendar': 'Google Calendar' };

/** A provider's name as people write it: `google-calendar` is Google Calendar, `square` Square. */
export const providerName = (provider: string) => PROVIDER_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);

type ConnectorState = 'built' | 'planned' | 'later';

export interface Connector {
  /** The tile's letters. */
  mono: string;
  name: string;
  does: string;
  state: ConnectorState;
  /** A built connector that makes data sources: the kind of the sources it makes. */
  kind?: SourceKind;
  /** A connector set up on a page of its own once its provider is offered here: the provider, and the page. */
  setup?: { provider: string; to: '/integrations/google-calendar' };
}

interface ConnectorGroup {
  name: string;
  why: string;
  items: Connector[];
}

const planned = (mono: string, name: string, does: string): Connector => ({ mono, name, does, state: 'planned' });
const later = (mono: string, name: string, does: string): Connector => ({ mono, name, does, state: 'later' });

/** The board's catalogue, in its order. */
export const CATALOGUE: ConnectorGroup[] = [
  {
    name: 'Live data for templates',
    why: 'Fill news, weather and agenda fields from a source, refreshed on a timer.',
    items: [
      { mono: 'RSS', name: 'RSS / Atom', does: 'Headlines for the News template.', state: 'built', kind: 'rss' },
      { mono: 'WX', name: 'Weather', does: 'Current conditions and forecast for a place, into the Weather template.', state: 'built', kind: 'json' },
      {
        mono: 'iCal',
        name: 'iCal URL',
        does: 'Any calendar that publishes an .ics link, into the Agenda and Room status templates.',
        state: 'built',
        kind: 'ical',
      },
      {
        mono: 'GC',
        name: 'Google Calendar',
        does: 'Pick calendars and rooms after signing in with Google; no public links. Into the Agenda and Room status templates.',
        state: 'built',
        kind: 'provider',
        setup: { provider: 'google-calendar', to: '/integrations/google-calendar' },
      },
      planned('365', 'Microsoft 365 / Outlook', 'Calendars and room resources from Exchange Online.'),
      {
        mono: 'GS',
        name: 'Google Sheets',
        does: 'A sheet published to the web as a menu or price list, one row per item: paste its link in a Menu Board spot. Private sheets after signing in come later.',
        state: 'built',
      },
      { mono: '{ }', name: 'CSV or JSON URL', does: 'Any file on the web, its rows mapped onto a Menu Board’s items.', state: 'built', kind: 'table' },
      planned('AT', 'Airtable', 'A base and view as rows for menus, rotas or listings.'),
      { mono: 'POST', name: 'Webhook push', does: 'Your system POSTs JSON into a data source when something changes.', state: 'built', kind: 'push' },
    ],
  },
  {
    name: 'Point of sale and menus',
    why: 'Prices, stock and sold-out items straight from the till.',
    items: [
      {
        mono: 'SQ',
        name: 'Square',
        does: "A location's items, prices and sold-out flags for menu boards, fresh within seconds. Connect a Square account, then add a location.",
        state: 'built',
        kind: 'provider',
      },
      planned('TO', 'Toast', 'Menus, prices and 86’d items for restaurants.'),
      planned('SH', 'Shopify', 'Product prices and stock for promos.'),
      planned('CL', 'Clover', 'Inventory prices and stock levels.'),
    ],
  },
  {
    name: 'Content import',
    why: 'Bring in photos and finished designs as image spots.',
    items: [
      planned('GD', 'Google Drive', 'Pick images from a folder; new files show up as assets.'),
      planned('DB', 'Dropbox', 'The same, from a Dropbox folder.'),
      planned('CV', 'Canva', 'Send a design to SignForge as an image spot, landscape and portrait.'),
    ],
  },
  {
    name: 'Alerts and takeovers',
    why: 'Interrupt the loop in an emergency, and tell people what screens are doing.',
    items: [
      planned('CAP', 'Emergency alerts (CAP, NWS)', 'A matching alert takes over screens in the affected area until it expires.'),
      planned('SL', 'Slack', 'Offline screens, finished publishes and takeovers in a channel.'),
      planned('MT', 'Microsoft Teams', 'The same alerts in a Teams channel.'),
      planned('@', 'Email alerts', 'Alerts to members by email. Sign-in codes already use email.'),
      planned('OUT', 'Outgoing webhooks', 'We POST to your URL when a screen goes offline or a publish finishes.'),
    ],
  },
  {
    name: 'Sign-in and directory',
    why: 'Let people sign in with the accounts they already have.',
    items: [
      later('GW', 'Google Workspace', 'Sign in with Google; restrict to your domain.'),
      later('ME', 'Microsoft Entra ID', 'Sign in with Microsoft work accounts.'),
      later('SAML', 'SAML single sign-on', 'Any SAML identity provider.'),
      later('SCIM', 'SCIM provisioning', 'Members and roles follow your directory.'),
    ],
  },
  {
    name: 'Agents',
    why: 'For AI agents and scripts that edit spots and read screen state.',
    items: [{ mono: 'MCP', name: 'MCP server', does: 'Each agent or script signs in to one organization and gets only the scopes you grant.', state: 'built' }],
  },
];

export const SHOW = ['all', 'connected', 'built', 'planned', 'later'] as const;
export type Show = (typeof SHOW)[number];
export const isShow = (v: unknown): v is Show => SHOW.some((s) => s === v);

/** The sources a connector made. */
export const sourcesOf = (c: Connector, sources: readonly ListedSource[]) => (c.kind ? sources.filter((s) => kindOf(s) === c.kind) : []);

/** Whether the connector passes the filter and the search. */
export function shows(c: Connector, show: Show, q: string, sources: readonly ListedSource[]): boolean {
  const query = q.trim().toLowerCase();
  if (query && !`${c.name} ${c.does}`.toLowerCase().includes(query)) return false;
  if (show === 'all') return true;
  if (show === 'connected') return sourcesOf(c, sources).length > 0;
  return c.state === show;
}

/**
 * The format of a source, as the page names it. A plain JSON source is weather: Open-Meteo is the
 * only one the CMS makes, and agents that add another see it named so too. A JSON table is JSON.
 */
export const KIND_WORD: Record<SourceFormat | 'provider', string> = {
  rss: 'RSS',
  json: 'Weather',
  ical: 'iCal',
  csv: 'CSV',
  'json-table': 'JSON',
  provider: 'Account',
  push: 'Push',
  'push-table': 'Push',
};

/** A source's format as the page names it, one read through an account as that. */
export const kindWord = (s: Pick<ListedSource, 'format' | 'connectionId'>) => KIND_WORD[s.connectionId !== null ? 'provider' : s.format];

const NOUN: Record<SourceKind, [one: string, many: string]> = {
  rss: ['feed', 'feeds'],
  json: ['place', 'places'],
  ical: ['calendar', 'calendars'],
  table: ['file', 'files'],
  provider: ['source', 'sources'],
  push: ['source', 'sources'],
};

/** "2 feeds", "1 calendar · failing": a built connector's sources, counted. */
export function connectedWords(kind: SourceKind, sources: readonly ListedSource[]): string {
  const [one, many] = NOUN[kind];
  const failing = sources.some((s) => s.failures > 0);
  return `${sources.length} ${sources.length === 1 ? one : many}${failing ? ' · failing' : ''}`;
}

/** Why a signed push was refused (apps/api src/data/ingest.ts), as what the system sent. */
function pushFailureWords(code: string | null): string {
  switch (code) {
    case 'malformed':
      return 'sent a body that is not JSON';
    case 'not-a-table':
      return 'sent no list of objects at its path';
    case 'too-large':
      return 'sent more than a screen may hold';
    case 'unfit':
      return 'sent data that does not fit the spots using it';
    case 'missing-column':
      return 'sent rows without a column a spot uses';
    // Refused before its data was read (#724).
    case 'signature':
      return 'sent a push whose signature does not match its signing secret';
    case 'clock':
      return 'sent a push without a SignForge-Timestamp, or one more than 5 minutes behind the time or 30 s ahead of it';
    case 'content-type':
      return 'sent a body not marked application/json';
    case 'rate-limited':
      return 'pushed more than 60 times a minute';
    case null:
      return 'sent data SignForge refused';
    default:
      return `sent data SignForge refused (${code})`;
  }
}

/** Why a poll failed, from the poller's category (`PollError` in apps/api), as what the feed does. */
function failureWords(code: string | null): string {
  switch (code) {
    case 'timeout':
      return 'takes too long to answer';
    case 'http-status':
      return 'answers with an error';
    case 'dns':
    case 'network':
      return 'cannot be reached';
    case 'private-address':
    case 'blocked-address':
    case 'ip-literal':
      return 'points at a private address';
    case 'too-many-redirects':
      return 'redirects too many times';
    case 'too-large':
      return 'is larger than a screen may hold';
    case 'doctype':
    case 'malformed':
    case 'unknown-format':
      return 'is not a feed SignForge can read';
    case 'unfit':
      return 'sends data that does not fit the spots using it';
    case 'missing-column':
      return 'no longer has a column a spot uses';
    case 'not-a-table':
      return 'is not a list of objects at its path';
    case 'sheet-not-published':
      return 'is a Google Sheet that is no longer published to the web';
    case 'sealed-url':
      return 'has an address SignForge can no longer read';
    case 'needs-reconnect':
      return 'needs its account connected again';
    case 'disconnected':
      return 'reads through an account that was disconnected';
    case 'wrong-format':
      return 'was made in another format than its account gives';
    case null:
      return 'fails its check';
    default:
      return `fails its check (${code})`;
  }
}

/** How the page writes times: in the org's zone and locale, "9:40 AM" today, "Tue 9:40 AM" this week, "Nov 9, 9:40 AM" before. */
export interface Clock {
  timezone: string;
  locale: string;
  now: number;
}

export function clockTime(at: number, { timezone, locale, now }: Clock): string {
  const day = (t: number) => new Date(t).toLocaleDateString('en-CA', { timeZone: timezone });
  const time = new Date(at).toLocaleTimeString(locale, { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  if (day(at) === day(now)) return time;
  // A weekday more than 6 days back reads as this week's.
  if (now - at > 6 * DAY_MS) return `${new Date(at).toLocaleDateString(locale, { timeZone: timezone, month: 'short', day: 'numeric' })}, ${time}`;
  return `${new Date(at).toLocaleDateString(locale, { timeZone: timezone, weekday: 'short' })} ${time}`;
}

/** The source's state in a few words, for its row: its last good time, or that it is waiting or failing. */
export function sourceState(s: ListedSource, clock: Clock): { word: string; tone: 'ok' | 'waiting' | 'failing' } {
  if (isPush(s)) {
    if (s.failures > 0) {
      const last = s.pushRefusedAt === null ? '' : `, last ${clockTime(s.pushRefusedAt, clock)}`;
      return { word: `refused ${s.failures}×${last}`, tone: 'failing' };
    }
    return s.lastCheckedAt === null ? { word: 'no push yet', tone: 'waiting' } : { word: `last push ${clockTime(s.lastCheckedAt, clock)}`, tone: 'ok' };
  }
  if (s.failures > 0) return { word: `failed ${s.failures}×`, tone: 'failing' };
  if (s.lastCheckedAt === null || s.nextPollAt === null) return { word: 'checking', tone: 'waiting' };
  return { word: clockTime(s.lastCheckedAt, clock), tone: 'ok' };
}

/**
 * A failing source in plain words: what its feed does, for how many checks, and what screens show
 * meanwhile ("The Break room calendar answers with an error: its last 2 checks failed. Its screens
 * show the 7:05 AM copy."). A screen drops a copy not confirmed for as long as it keeps the source's data (a
 * calendar's minutes, or a day: `keepsFor`) and plays the spots' fallback values, and so does the sentence.
 */
export function failingWords(s: ListedSource, clock: Clock): string {
  const push = isPush(s);
  const what = `The ${s.name} ${s.format === 'json' && s.connectionId === null ? 'forecast' : NOUN[kindOf(s)][0]} ${push ? pushFailureWords(s.lastError) : failureWords(s.lastError)}`;
  const checks = push
    ? s.failures === 1
      ? 'its last push was refused'
      : `its last ${s.failures} pushes were refused`
    : s.failures === 1
      ? 'its last check failed'
      : `its last ${s.failures} checks failed`;
  const meanwhile =
    s.lastCheckedAt === null
      ? 'Its spots show their fallback values until a check succeeds.'
      : clock.now - s.lastCheckedAt > keepsFor(s)
        ? `Its spots show their fallback values: the last good copy, from ${clockTime(s.lastCheckedAt, clock)}, is more than ${keepsForWords(s)} old.`
        : `Its screens show the ${clockTime(s.lastCheckedAt, clock)} copy.`;
  return `${what}: ${checks}. ${meanwhile}`;
}

/** What fixing a failing source is called: its address is what an editor can change. */
export const FIX_WORD = { rss: 'Fix the feed URL', ical: 'Fix the iCal URL', csv: 'Fix the CSV URL', 'json-table': 'Fix the JSON URL' } as const;

/**
 * The sources whose address a person types. A weather source is made from a place and its units
 * in the spot editor, which names and reuses it by them, so a typed address would make it serve
 * another place.
 */
export const hasAddress = <S extends Pick<ListedSource, 'format' | 'connectionId'>>(s: S): s is S & { format: keyof typeof FIX_WORD } =>
  s.connectionId === null && s.format in FIX_WORD;

/** Where the page came back from a provider's consent (the API's callback), in words; null for none. */
export function connectionNotice(search: { connected?: string; connectionError?: string }, connections: readonly ConnectionView[]): string | null {
  if (search.connected) {
    const c = connections.find((x) => x.id === search.connected);
    // Only one the org has: the address bar is anyone's to write.
    return c ? `Connected ${c.nickname} at ${providerName(c.provider)}.` : null;
  }
  switch (search.connectionError) {
    case undefined:
      return null;
    case 'denied':
      return 'Not connected: the provider says you did not approve it.';
    case 'signed_out':
      return 'Not connected: you were signed out when the provider sent you back. Connect again.';
    case 'not_found':
      return 'Not connected: that attempt ran out or was used already. Connect again.';
    case 'provider':
    case 'invalid_input':
      return 'Not connected: the provider did not grant it. Connect again.';
    default:
      return 'Not connected. Connect again.';
  }
}

/**
 * What to do about a failing weather source. The spot editor builds a forecast's address itself
 * and reuses the source by its id (`weather-<place>-<units>-…`), so choosing the place again binds
 * the same one: its failures are the forecast service's. Another JSON source is a place picked again.
 */
export const weatherFixWords = (s: Pick<ListedSource, 'id'>) =>
  s.id.startsWith('weather-')
    ? 'The forecast service is not answering. SignForge keeps checking it; there is nothing to change here.'
    : 'To fix it, choose the place again in a weather spot that uses it.';

/** Where a system pushes to a source (#86): the API's route on this site's address. */
export const ingestUrl = (origin: string, sourceId: string) => `${origin}/v1/ingest/${encodeURIComponent(sourceId)}`;

/**
 * A push to the source as a shell script, the signature recipe included (packages/tools README, Push sources): its
 * token and secret from the environment, never written into the page.
 */
export function pushExample(origin: string, s: Pick<ListedSource, 'id' | 'format'>): string {
  const body = s.format === 'push-table' ? '[{"Item":"Soup","Price":"4.50"}]' : '{"message":"Hello"}';
  return [
    `BODY='${body}'`,
    'TS=$(date +%s)',
    `SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SIGNING_SECRET" | sed 's/^.* //')`,
    `curl -X POST '${ingestUrl(origin, s.id)}' \\`,
    `  -H "Authorization: Bearer $INGEST_TOKEN" \\`,
    `  -H 'Content-Type: application/json' \\`,
    `  -H "SignForge-Timestamp: $TS" \\`,
    `  -H "SignForge-Signature: v1=$SIG" \\`,
    `  --data "$BODY"`,
  ].join('\n');
}
