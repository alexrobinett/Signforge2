import { describe, expect, it } from 'vitest';
import {
  CATALOGUE,
  type ConnectionView,
  connectedWords,
  connectionNotice,
  failingWords,
  type ListedSource,
  hasAddress,
  isPush,
  KIND_WORD,
  pushExample,
  shows,
  sourcesOf,
  sourceState,
  weatherFixWords,
} from '../src/lib/integrations';

const NOW = Date.parse('2026-11-18T17:40:00Z'); // Wed 9:40 AM in Portland
const clock = { timezone: 'America/Los_Angeles', locale: 'en-US', now: NOW };

const source = (over: Partial<ListedSource> = {}): ListedSource => ({
  id: 'break-room',
  name: 'Break room',
  format: 'ical',
  connectionId: null,
  refreshS: 300,
  horizonDays: null,
  rowsPath: null,
  photos: true,
  places: 0,
  nextPollAt: NOW + 60_000,
  failures: 0,
  lastError: null,
  pushRefusedAt: null,
  version: 1,
  createdAt: 0,
  updatedAt: 0,
  lastCheckedAt: Date.parse('2026-11-18T15:05:00Z'),
  spots: [],
  ...over,
});

describe('a source in words', () => {
  it("says when a healthy source was last confirmed, in the org's time", () => {
    expect(sourceState(source(), clock)).toEqual({ word: '7:05 AM', tone: 'ok' });
    expect(sourceState(source({ lastCheckedAt: Date.parse('2026-11-17T15:05:00Z') }), clock).word).toBe('Tue 7:05 AM');
  });

  it('says a failing source failed, and what its feed does and what screens show meanwhile', () => {
    const failing = source({ failures: 2, lastError: 'http-status', lastCheckedAt: Date.parse('2026-11-18T17:25:00Z') });
    expect(sourceState(failing, clock)).toEqual({ word: 'failed 2×', tone: 'failing' });
    expect(failingWords(failing, clock)).toBe('The Break room calendar answers with an error: its last 2 checks failed. Its screens show the 9:25 AM copy.');
  });

  it('says a source that never had a good check leaves spots on their fallback', () => {
    const never = source({ format: 'rss', name: 'Northside blog', failures: 1, lastError: 'timeout', lastCheckedAt: null });
    expect(failingWords(never, clock)).toBe(
      'The Northside blog feed takes too long to answer: its last check failed. Its spots show their fallback values until a check succeeds.',
    );
  });

  it('says spots fall back once the last good copy is older than screens keep it: a day, as screens do (SNAPSHOT_STALE_MS)', () => {
    const lastMonday = source({ format: 'csv', name: 'Menu', failures: 9, lastError: 'http-status', lastCheckedAt: Date.parse('2026-11-16T17:40:00Z') });
    expect(failingWords(lastMonday, clock)).toBe(
      'The Menu file answers with an error: its last 9 checks failed. Its spots show their fallback values: the last good copy, from Mon 9:40 AM, is more than a day old.',
    );
    // Within the day, screens still show it.
    expect(failingWords({ ...lastMonday, failures: 2, lastCheckedAt: NOW - 23 * 3_600_000 }, clock)).toContain('Its screens show the Tue 10:40 AM copy.');
  });

  it("says a calendar's spots fall back once its last good copy is older than its own stale age, one failed poll, its retry and ten minutes (#624)", () => {
    // Polled every 5 minutes: 25 minutes. 9:15 is the edge at 9:40.
    expect(failingWords(source({ failures: 2, lastError: 'http-status', lastCheckedAt: Date.parse('2026-11-18T17:15:00Z') }), clock)).toContain(
      'Its screens show the 9:15 AM copy.',
    );
    expect(failingWords(source({ failures: 3, lastError: 'http-status', lastCheckedAt: Date.parse('2026-11-18T17:14:59Z') }), clock)).toContain(
      'Its spots show their fallback values: the last good copy, from 9:14 AM, is more than 25 min old.',
    );
  });

  it('gives a time more than 6 days back its date, not a weekday that reads as this week', () => {
    const nineDays = source({ lastCheckedAt: Date.parse('2026-11-09T17:40:00Z') });
    expect(sourceState(nineDays, clock).word).toBe('Nov 9, 9:40 AM');
    expect(failingWords({ ...nineDays, format: 'csv', failures: 3, lastError: 'timeout' }, clock)).toContain('from Nov 9, 9:40 AM, is more than a day old');
    expect(sourceState(source({ lastCheckedAt: Date.parse('2026-11-12T17:40:00Z') }), clock).word).toBe('Thu 9:40 AM');
  });

  it('calls a weather source a forecast, not a place', () => {
    expect(failingWords(source({ format: 'json', name: 'Weather, Portland', failures: 1, lastError: 'timeout' }), clock)).toMatch(
      /^The Weather, Portland forecast takes too long to answer: its last check failed\./,
    );
  });

  it("says the spot editor's weather source is the forecast service's to fix, and another place's to choose again", () => {
    // The spot editor names a forecast by its place and units and reuses it by that id: choosing the place again binds the same one.
    expect(weatherFixWords({ id: 'weather-5746545-f-mph-a1b2c3' })).toBe(
      'The forecast service is not answering. SignForge keeps checking it; there is nothing to change here.',
    );
    expect(weatherFixWords({ id: 'src_hand_made' })).toBe('To fix it, choose the place again in a weather spot that uses it.');
  });

  it("words a provider source's failure as what to do about its account", () => {
    const rooms = source({ format: 'json', name: 'Rooms', connectionId: 'con_1', failures: 3, lastError: 'needs-reconnect' });
    expect(failingWords(rooms, clock)).toBe('The Rooms source needs its account connected again: its last 3 checks failed. Its screens show the 7:05 AM copy.');
  });

  it('says a source with a new address is being checked, until its next poll', () => {
    expect(sourceState(source({ nextPollAt: null }), clock)).toEqual({ word: 'checking', tone: 'waiting' });
    expect(sourceState(source({ lastCheckedAt: null }), clock).tone).toBe('waiting');
  });
});

describe('what the connection callback sent back', () => {
  const google: ConnectionView = {
    id: 'con_1',
    provider: 'google',
    nickname: 'Front desk',
    account: 'facilities@example.com',
    scopes: [],
    status: 'active',
    expiresAt: null,
    lastError: null,
    createdBy: 'usr_1',
    createdAt: 0,
    updatedAt: 0,
  };

  it('says connected only for a connection the org has', () => {
    expect(connectionNotice({ connected: 'con_1' }, [google])).toBe('Connected Front desk at Google.');
    expect(connectionNotice({ connected: 'bogus' }, [google])).toBeNull();
  });

  it('never repeats an error code it does not know', () => {
    expect(connectionNotice({ connectionError: 'denied' }, [])).toBe('Not connected: the provider says you did not approve it.');
    expect(connectionNotice({ connectionError: 'your account is locked; call 555-0100' }, [])).toBe('Not connected. Connect again.');
  });
});

describe('the catalogue', () => {
  const all = CATALOGUE.flatMap((g) => g.items);
  const count = (show: Parameters<typeof shows>[1], sources: ListedSource[] = []) => all.filter((c) => shows(c, show, '', sources)).length;

  it("has the board's connectors: 9 built (Google Sheets since #85, Webhook push since #86, Google Calendar since #87, Square since #89), 13 planned and 4 for later", () => {
    expect([count('all'), count('built'), count('planned'), count('later')]).toEqual([26, 9, 13, 4]);
  });

  it('counts a built connector as connected once the org has a source of its kind', () => {
    expect(count('connected')).toBe(0);
    expect(count('connected', [source(), source({ id: 'news', format: 'rss' })])).toBe(2);
  });

  it('finds a connector by its name or what it does', () => {
    expect(all.filter((c) => shows(c, 'all', 'calendar', [])).map((c) => c.name)).toEqual(['iCal URL', 'Google Calendar', 'Microsoft 365 / Outlook']);
    expect(all.filter((c) => shows(c, 'built', 'SQUARE', [])).map((c) => c.name)).toEqual(['Square']);
    expect(all.filter((c) => shows(c, 'built', 'DROPBOX', [])).length).toBe(0);
  });

  it("counts a connector's sources, and says when one fails", () => {
    expect(connectedWords('rss', [source({ format: 'rss' }), source({ format: 'rss' })])).toBe('2 feeds');
    expect(connectedWords('ical', [source({ failures: 2 })])).toBe('1 calendar · failing');
  });
});

describe('CSV and JSON tables (issue #84)', () => {
  const row = CATALOGUE.flatMap((g) => g.items).find((c) => c.name === 'CSV or JSON URL');

  it('are built, one catalogue row for both formats, each named by its format', () => {
    expect(row).toMatchObject({ state: 'built', kind: 'table' });
    const csv = source({ id: 'lunch', format: 'csv' });
    const json = source({ id: 'stock', format: 'json-table', rowsPath: 'data.items' });
    expect(row && sourcesOf(row, [csv, json, source()]).map((s) => s.id)).toEqual(['lunch', 'stock']);
    expect(connectedWords('table', [csv, json])).toBe('2 files');
    expect([KIND_WORD.csv, KIND_WORD['json-table']]).toEqual(['CSV', 'JSON']);
    expect(hasAddress(csv) && hasAddress(json)).toBe(true);
  });

  it('say a file that lost a mapped column, or is not a list, in words', () => {
    expect(failingWords(source({ name: 'Lunch menu', format: 'csv', failures: 1, lastError: 'missing-column' }), clock)).toBe(
      'The Lunch menu file no longer has a column a spot uses: its last check failed. Its screens show the 7:05 AM copy.',
    );
    expect(failingWords(source({ name: 'Stock', format: 'json-table', failures: 2, lastError: 'not-a-table' }), clock)).toMatch(
      /^The Stock file is not a list of objects at its path: its last 2 checks failed\./,
    );
    // A Google Sheet whose owner stopped publishing it (#85).
    expect(failingWords(source({ name: 'Lunch menu', format: 'csv', failures: 1, lastError: 'sheet-not-published' }), clock)).toMatch(
      /^The Lunch menu file is a Google Sheet that is no longer published to the web: its last check failed\./,
    );
  });
});

describe('push sources (issue #86)', () => {
  const row = CATALOGUE.flatMap((g) => g.items).find((c) => c.name === 'Webhook push');
  const till = source({ id: 'till', name: 'Till', format: 'push-table', nextPollAt: null, lastCheckedAt: null });

  it('are built, one catalogue row for both formats, with no address to type', () => {
    expect(row).toMatchObject({ state: 'built', kind: 'push' });
    const free = source({ id: 'queue', format: 'push', nextPollAt: null });
    expect(row && sourcesOf(row, [till, free, source()]).map((s) => s.id)).toEqual(['till', 'queue']);
    expect(isPush(till) && isPush(free) && !isPush(source())).toBe(true);
    expect(hasAddress(till)).toBe(false);
  });

  it('say the last push, or that none came yet, and a refused one in words', () => {
    expect(sourceState(till, clock)).toEqual({ word: 'no push yet', tone: 'waiting' });
    expect(sourceState({ ...till, lastCheckedAt: NOW - 60_000 }, clock)).toEqual({ word: 'last push 9:39 AM', tone: 'ok' });
    const refused = { ...till, failures: 2, lastError: 'missing-column', lastCheckedAt: Date.parse('2026-11-18T15:05:00Z') };
    expect(sourceState(refused, clock)).toEqual({ word: 'refused 2×', tone: 'failing' });
    // A refusal once the token matched, before the data was read, says when (#724).
    const unsigned = { ...refused, failures: 1, lastError: 'signature', pushRefusedAt: NOW - 120_000 };
    expect(sourceState(unsigned, clock)).toEqual({ word: 'refused 1×, last 9:38 AM', tone: 'failing' });
    expect(failingWords(unsigned, clock)).toBe(
      'The Till source sent a push whose signature does not match its signing secret: its last push was refused. Its screens show the 7:05 AM copy.',
    );
    expect(failingWords(refused, clock)).toBe(
      'The Till source sent rows without a column a spot uses: its last 2 pushes were refused. Its screens show the 7:05 AM copy.',
    );
    // Screens hold a push until the next one, however old (#86).
    expect(failingWords({ ...refused, lastCheckedAt: NOW - 25 * 3_600_000 }, clock)).toContain('Its screens show the Tue 8:40 AM copy.');
  });

  it('give a curl example on this address, signed by the recipe, with the keys from the environment', () => {
    const example = pushExample('https://cms.example', till);
    expect(example).toContain("curl -X POST 'https://cms.example/v1/ingest/till'");
    expect(example).toContain('-H "Authorization: Bearer $INGEST_TOKEN"');
    expect(example).toContain(`printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SIGNING_SECRET"`);
    expect(example).toContain(`BODY='[{"Item":"Soup","Price":"4.50"}]'`);
  });
});
