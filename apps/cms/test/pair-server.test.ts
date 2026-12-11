// The QR code's page sending a code to another SignForge (#797): the address a member types, the check that it is
// SignForge, which carries nothing about the code, and the hand-over, with the token in the fragment alone.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { checkServer, pairPageOn, readRememberedServer, serverAddress } from '../src/lib/pair-server';
import { createPairSlice, type PairSlice } from '../src/state/pair';
import type { ScreensSlice } from '../src/state/screens';

describe('the address a member types', () => {
  const origin = (typed: string) => {
    const a = serverAddress(typed);
    return a.ok ? `${a.origin} ${a.host}` : a.problem;
  };

  it('is an https origin: a bare host, a trailing slash, any case and the default port are one origin', () => {
    for (const typed of [
      'signage.example.com',
      '  Signage.Example.COM ',
      'https://signage.example.com',
      'https://signage.example.com/',
      'signage.example.com:443',
    ])
      expect(origin(typed), typed).toBe('https://signage.example.com signage.example.com');
  });

  it('keeps a port other than 443', () => {
    expect(origin('signage.example.com:8443')).toBe('https://signage.example.com:8443 signage.example.com:8443');
  });

  it('turns an international name into punycode, which is what the page shows', () => {
    expect(origin('bücher.example')).toBe('https://xn--bcher-kva.example xn--bcher-kva.example');
    // A Cyrillic "а" in place of a Latin one is not the Latin name.
    expect(origin('signаge.example.com')).toBe('https://xn--signge-6nf.example.com xn--signge-6nf.example.com');
  });

  it('refuses http and other schemes', () => {
    expect(origin('http://signage.example.com')).toBe('SignForge servers use https. Type the address without http://.');
    expect(origin('HTTP://signage.example.com')).toBe('SignForge servers use https. Type the address without http://.');
    expect(origin('ftp://signage.example.com')).toBe('Type a web address, such as signage.example.com.');
    expect(origin('javascript:alert(1)')).toBe('That isn’t a web address. Type one such as signage.example.com.');
  });

  it('refuses a name or password in the address', () => {
    for (const typed of ['me@signage.example.com', 'https://me:pw@signage.example.com', 'signage.example.com@evil.example'])
      expect(origin(typed), typed).toBe('Type the address alone, with no name or password in it.');
  });

  it('refuses a path, a query or a fragment', () => {
    for (const typed of ['signage.example.com/screens', 'https://signage.example.com/v1/device', 'signage.example.com?code=ABC234', 'signage.example.com#x'])
      expect(origin(typed), typed).toBe('Type the server’s address alone, with nothing after it: signage.example.com, not signage.example.com/screens.');
  });

  it('refuses what no certificate names: a bare name, an IP address, localhost, nothing', () => {
    for (const typed of ['signage', 'localhost', 'a.localhost', '192.0.2.1', '[2001:db8::1]'])
      expect(origin(typed), typed).toBe('That can’t be a SignForge server’s address. Type its full name, such as signage.example.com.');
    expect(origin('   ')).toBe('Type the address of your organisation’s SignForge, such as signage.example.com.');
  });
});

describe('checking a server', () => {
  const server = { origin: 'https://signage.example.com', host: 'signage.example.com' };
  const answering = (body: unknown, status = 200) => vi.fn<typeof fetch>(async () => Response.json(body, { status }));

  it('asks its public identity with no code, token, cookie or Referer, and reads its name', async () => {
    const fetcher = answering({ service: 'signforge', name: 'Harbour Signage', host: 'signage.example.com' });
    expect(await checkServer(server, fetcher)).toEqual({ ok: true, identity: { service: 'signforge', name: 'Harbour Signage', host: 'signage.example.com' } });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://signage.example.com/v1/device/identity');
    expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' });
    expect(init?.body).toBeUndefined();
    expect(init?.method).toBeUndefined();
  });

  it('refuses a server that does not answer as SignForge, and one that says it is elsewhere', async () => {
    const refused = 'signage.example.com didn’t answer as a SignForge server. Check the address, or ask whoever runs your SignForge.';
    expect(await checkServer(server, answering({ status: 'expired' }))).toEqual({ ok: false, problem: refused });
    expect(await checkServer(server, answering({ service: 'signforge', name: 'x', host: 'signage.example.com' }, 404))).toEqual({
      ok: false,
      problem: refused,
    });
    expect(
      await checkServer(
        server,
        vi.fn<typeof fetch>(async () => new Response('<html>nginx</html>')),
      ),
    ).toEqual({ ok: false, problem: refused });
    expect(
      await checkServer(
        server,
        vi.fn<typeof fetch>(async () => {
          throw new TypeError('Failed to fetch');
        }),
      ),
    ).toEqual({ ok: false, problem: refused });
    expect(await checkServer(server, answering({ service: 'signforge', name: 'Other', host: 'other.example.com' }))).toEqual({
      ok: false,
      problem: 'That address belongs to the SignForge at other.example.com. Type that address instead.',
    });
  });
});

it("hands over the code in the query and the token in the fragment only, on the other server's Screens page", () => {
  expect(pairPageOn('https://signage.example.com', 'ABC234', 'Pq7_xR2-kL9mN4vB8cD1eF')).toBe(
    'https://signage.example.com/screens?code=ABC234#token=Pq7_xR2-kL9mN4vB8cD1eF',
  );
  expect(pairPageOn('https://signage.example.com', 'ABC234', undefined)).toBe('https://signage.example.com/screens?code=ABC234');
});

/** localStorage, sessionStorage and the address, as Maps and a record of where the page went. */
function browser(stored: Record<string, string> = {}) {
  const local = new Map(Object.entries(stored));
  const session = new Map<string, string>([['sf-pair-link', '{}']]);
  const storage = (m: Map<string, string>) => ({
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  });
  const went: string[] = [];
  vi.stubGlobal('localStorage', storage(local));
  vi.stubGlobal('sessionStorage', storage(session));
  vi.stubGlobal('window', { location: { assign: (to: string) => void went.push(to), host: 'pair.example.com', pathname: '/pair', search: '?code=ABC234' } });
  return { local, session, went };
}

describe('the remembered server', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is a host, this one or a SignForge host; anything else stored is none', () => {
    browser({ 'sf-pair-server': 'signage.example.com' });
    expect(readRememberedServer('localhost:3997')).toBe('signage.example.com');
    browser({ 'sf-pair-server': 'localhost:3997' });
    expect(readRememberedServer('localhost:3997')).toBe('localhost:3997');
    browser({ 'sf-pair-server': 'https://signage.example.com/screens?code=ABC234' });
    expect(readRememberedServer('localhost:3997')).toBeNull();
  });
});

describe('sending the code to another server', () => {
  const T0 = 1_800_000_000_000;
  const TOKEN = 'Pq7_xR2-kL9mN4vB8cD1eF';
  const identity = { service: 'signforge', name: 'Harbour Signage', host: 'signage.example.com' };
  let fetched: { url: string; init: RequestInit | undefined }[];

  /** The pair slice over a tab holding the link's token for ABC234. */
  function page() {
    const deps = { router: { navigate: vi.fn(async () => {}) }, queryClient: new QueryClient() };
    const store = createStore<PairSlice & Pick<ScreensSlice, 'screens'>>()((set, get) => ({
      // @ts-expect-error: only pairLink of the screens slice is read here.
      screens: { pairLink: { code: 'ABC234', token: TOKEN, until: T0 + 60_000 } },
      // @ts-expect-error: the slice is built over this smaller store.
      ...createPairSlice(set, get, deps),
    }));
    store.setState((s) => ({ pair: { ...s.pair, here: 'pair.example.com' } }));
    return { store };
  }

  beforeEach(() => {
    vi.useFakeTimers({ now: T0, toFake: ['Date'] });
    fetched = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        fetched.push({ url, init });
        return Response.json(identity);
      }),
    );
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('checks the typed server, asks to confirm its host, then leaves with the token in the fragment and forgets it here', async () => {
    const { local, session, went } = browser();
    const { store } = page();
    store.getState().chooseAnotherServer();
    store.getState().typeServerAddress('Signage.Example.com');
    await store.getState().checkServerAddress('ABC234');
    expect(store.getState().pair).toMatchObject({ step: 'confirm', server: { name: 'Harbour Signage', host: 'signage.example.com' } });
    // Nothing has gone yet, and the check named no code or token.
    expect(went).toEqual([]);
    expect(JSON.stringify(fetched)).not.toMatch(/ABC234|Pq7_/);

    store.getState().sendToServer('ABC234');
    expect(went).toEqual([`https://signage.example.com/screens?code=ABC234#token=${TOKEN}`]);
    expect(local.get('sf-pair-server')).toBe('signage.example.com');
    expect(session.has('sf-pair-link')).toBe(false);
    expect(store.getState().screens.pairLink).toBeNull();
  });

  it('says so, and sends nothing, when the address is not SignForge', async () => {
    const { went } = browser();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('<html>nginx</html>')),
    );
    const { store } = page();
    store.getState().typeServerAddress('signage.example.com');
    await store.getState().checkServerAddress('ABC234');
    expect(store.getState().pair).toMatchObject({ step: 'choose', server: null, error: expect.stringContaining('didn’t answer as a SignForge server') });
    store.getState().sendToServer('ABC234');
    expect(went).toEqual([]);
  });

  it('pairs with the remembered server in one tap, checked again first', async () => {
    const { went } = browser({ 'sf-pair-server': 'signage.example.com' });
    const { store } = page();
    store.setState((s) => ({ pair: { ...s.pair, remembered: readRememberedServer('pair.example.com') } }));
    await store.getState().pairWithRemembered('ABC234');
    expect(fetched.map((f) => f.url)).toEqual(['https://signage.example.com/v1/device/identity']);
    expect(went).toEqual([`https://signage.example.com/screens?code=ABC234#token=${TOKEN}`]);
  });

  it('loads the Screens page here, in a new document, for this SignForge, keeping the token in the tab, and remembers this host', async () => {
    const { local, session, went } = browser();
    const { store } = page();
    store.getState().pairHere('ABC234');
    // A new document, not the router: /pair's wider connect-src stays on /pair.
    expect(went).toEqual(['/screens?code=ABC234']);
    expect(local.get('sf-pair-server')).toBe('pair.example.com');
    expect(session.has('sf-pair-link')).toBe(true);
    expect(store.getState().screens.pairLink).not.toBeNull();
    // This server's own address typed as another is this SignForge too.
    store.setState((s) => ({ pair: { ...s.pair, pending: null } }));
    store.getState().typeServerAddress('pair.example.com');
    await store.getState().checkServerAddress('ABC234');
    expect(went).toEqual(['/screens?code=ABC234', '/screens?code=ABC234']);
    expect(fetched).toEqual([]);
  });

  it('sends no token past its window: the code alone', async () => {
    const { went } = browser({ 'sf-pair-server': 'signage.example.com' });
    const { store } = page();
    vi.setSystemTime(T0 + 60_000);
    store.setState((s) => ({ pair: { ...s.pair, remembered: 'signage.example.com' } }));
    await store.getState().pairWithRemembered('ABC234');
    expect(went).toEqual(['https://signage.example.com/screens?code=ABC234']);
  });
});
