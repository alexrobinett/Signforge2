// The QR code's pairing token (#797, finding 13): the head script takes it out of the address into this tab's
// sessionStorage, and the pairing form's claim sends it with the link's own code, once. Clocks are fixed numbers.
import { QueryClient } from '@tanstack/react-query';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { PAIR_LINK_MS, pairLinkOf, pairLinkScript, parseSearch, stringifySearch } from '../src/lib/pair-link';
import { createLabelsSlice, type LabelsSlice } from '../src/state/labels';
import { connectScreens, createScreensSlice, type ScreensSlice } from '../src/state/screens';
import { createSignInSlice, type SignInSlice } from '../src/state/sign-in';

vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/server/screens.functions', () => ({ getScreens: vi.fn(), getScreenStatus: vi.fn(), getLabelKeys: vi.fn() }));
const auth = vi.hoisted(() => ({ signOut: vi.fn(async () => ({ data: null, error: null })) }));
vi.mock('~/lib/auth-client', async (original) => ({ ...(await original<typeof import('../src/lib/auth-client')>()), authClient: auth }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const TOKEN = 'abcdefghijklmnopqrstuv';
const T0 = 1_800_000_000_000;

/** sessionStorage as a Map. */
function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (k: string) => items.get(k) ?? null,
    setItem: (k: string, v: string) => void items.set(k, v),
    removeItem: (k: string) => void items.delete(k),
  };
}

/** Runs the head script on a page at `path` (with its fragment): the address it leaves, and what it stored. */
function loadPage(path: string) {
  const url = new URL(path, 'https://cms.example');
  const location = { pathname: url.pathname, search: url.search, hash: url.hash };
  const replaced: string[] = [];
  const history = { state: null, replaceState: (_s: unknown, _t: string, to: string) => void replaced.push(to) };
  const storage = memoryStorage();
  new Function('location', 'history', 'sessionStorage', 'Date', pairLinkScript)(location, history, storage, { now: () => T0 });
  return { replaced, stored: storage.items.get('sf-pair-link') ?? null };
}

describe('the head script', () => {
  it('takes the token out of the address and keeps it with the page and the time', () => {
    const { replaced, stored } = loadPage(`/screens?code=ABC234#token=${TOKEN}`);
    expect(replaced).toEqual(['/screens?code=ABC234']);
    expect(JSON.parse(stored ?? '')).toEqual({ token: TOKEN, page: '/screens?code=ABC234', at: T0 });
  });

  it('keeps the rest of the fragment', () => {
    expect(loadPage(`/screens?code=ABC234#token=${TOKEN}&x=1`).replaced).toEqual(['/screens?code=ABC234#x=1']);
  });

  it('on sign-in, where a redirect carried the fragment over, keeps the page that names the code', () => {
    const { replaced, stored } = loadPage(`/sign-in?redirect=%2Fscreens%3Fcode%3DABC234#token=${TOKEN}`);
    expect(replaced).toEqual(['/sign-in?redirect=%2Fscreens%3Fcode%3DABC234']);
    expect(pairLinkOf(stored, T0)).toEqual({ code: 'ABC234', token: TOKEN, until: T0 + PAIR_LINK_MS });
  });

  it('leaves a page with no token alone', () => {
    expect(loadPage('/screens?code=ABC234#x=1')).toEqual({ replaced: [], stored: null });
    expect(loadPage('/screens')).toEqual({ replaced: [], stored: null });
  });
});

/** Codes the router would read as JSON numbers: an exponent, one too big to print, and digits alone. */
const NUMBER_SHAPED = ['234E56', '2E3456', '234567'];

describe("the router's search", () => {
  it.each(NUMBER_SHAPED)('keeps the code %s as the address has it, both ways', (code) => {
    expect(parseSearch(`?code=${code}`)).toEqual({ code });
    expect(stringifySearch({ code })).toBe(`?code=${code}`);
  });

  it('reads and writes every other value as before, in order', () => {
    expect(parseSearch('?pair=true&code=234E56&n=1')).toEqual({ pair: true, code: '234E56', n: 1 });
    expect(stringifySearch({ view: 'table', code: '234567', pair: true, q: undefined })).toBe('?view=table&code=234567&pair=true');
    expect(stringifySearch({ q: '12' })).toBe('?q=%2212%22');
    expect(stringifySearch({})).toBe('');
  });

  it("writes sign-in's way back with the code in it as it is", () => {
    expect(stringifySearch({ redirect: '/screens?code=234567' })).toBe(`?redirect=${encodeURIComponent('/screens?code=234567')}`);
  });
});

describe('the stored link', () => {
  const stored = (page: string, token = TOKEN) => JSON.stringify({ token, page, at: T0 });

  it('names the code, normalised, until its pairing window has passed', () => {
    expect(pairLinkOf(stored('/screens?code=abc-234'), T0 + PAIR_LINK_MS - 1)).toEqual({ code: 'ABC234', token: TOKEN, until: T0 + PAIR_LINK_MS });
    expect(pairLinkOf(stored('/screens?code=ABC234'), T0 + PAIR_LINK_MS)).toBeNull();
  });

  it.each(NUMBER_SHAPED)('names the number-shaped code %s exactly, on the page or through sign-in', (code) => {
    expect(pairLinkOf(stored(`/screens?code=${code}`), T0)?.code).toBe(code);
    expect(pairLinkOf(loadPage(`/sign-in?redirect=${encodeURIComponent(`/screens?code=${code}`)}#token=${TOKEN}`).stored, T0)?.code).toBe(code);
  });

  it('is nothing without a code, with a token claim_screen would refuse, or malformed', () => {
    expect(pairLinkOf(stored('/screens'), T0)).toBeNull();
    expect(pairLinkOf(stored('/screens?code=ABC234', 'short'), T0)).toBeNull();
    expect(pairLinkOf('{', T0)).toBeNull();
    expect(pairLinkOf(null, T0)).toBeNull();
  });
});

describe('the claim', () => {
  let calls: { name: string; input: Record<string, unknown> }[];
  let replies: { status: number; body: unknown }[];
  let storage: ReturnType<typeof memoryStorage>;
  const router = { invalidate: vi.fn(async () => {}), navigate: vi.fn(async () => {}), state: { matches: [] } };

  beforeEach(() => {
    calls = [];
    replies = [];
    storage = memoryStorage();
    vi.stubGlobal('sessionStorage', storage);
    vi.stubGlobal('fetch', async (url: string, init: { body: string }) => {
      calls.push({ name: url.split('/').at(-1) ?? '', input: JSON.parse(init.body) });
      const reply = replies.shift() ?? { status: 200, body: { screen: { id: 'scr_1' } } };
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    });
    vi.useFakeTimers({ now: T0, toFake: ['Date'] });
  });

  /** A page opened from the link, with the store made after the head script ran. */
  function opened(page = '/screens?code=ABC234') {
    storage.setItem('sf-pair-link', JSON.stringify({ token: TOKEN, page, at: T0 }));
    const queryClient = new QueryClient();
    const s = createStore<LabelsSlice & ScreensSlice & SignInSlice>()((set, get) => ({
      ...createLabelsSlice(set as never, get as never, { router, queryClient } as never),
      ...createSignInSlice(set as never, get as never, { router, queryClient } as never),
      ...createScreensSlice(set as never, get as never, { router, queryClient } as never),
    }));
    connectScreens(s as never);
    s.getState().nameNewScreen('Lobby');
    return s;
  }
  const pair = (s: ReturnType<typeof opened>, code = 'ABC234') => s.getState().pairScreen({ code, timezone: 'UTC', locale: null, hours: null });
  const claims = () => calls.filter((c) => c.name === 'claim_screen').map((c) => c.input);

  it("sends the token with the link's code, then forgets it", async () => {
    const s = opened();
    await pair(s);
    expect(claims()).toMatchObject([{ code: 'ABC234', token: TOKEN }]);
    expect(storage.items.size).toBe(0);
    expect(s.getState().screens.pairLink).toBeNull();
  });

  it('sends no token with another code typed over it', async () => {
    const s = opened();
    s.getState().enterPairingCode('XYZ789');
    await pair(s);
    expect(claims()[0]).not.toHaveProperty('token');
    expect(storage.items.size).toBe(1);
  });

  it('keeps the token through a limit, and forgets it once the code is not open', async () => {
    const s = opened();
    replies.push({ status: 429, body: { error: 'rate_limited', message: 'wait a minute' } });
    await pair(s);
    expect(storage.items.size).toBe(1);
    replies.push({ status: 404, body: { error: 'not_found', message: 'pairing code ABC234 is not open' } });
    await pair(s);
    expect(claims()).toMatchObject([{ token: TOKEN }, { token: TOKEN }]);
    expect(storage.items.size).toBe(0);
    await pair(s);
    expect(claims()[2]).not.toHaveProperty('token');
  });

  it('keeps the token through a lost connection', async () => {
    const s = opened();
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('Failed to fetch');
    });
    await pair(s);
    expect(s.getState().screens.pairing.error).toBeTruthy();
    expect(storage.items.size).toBe(1);
    expect(s.getState().screens.pairLink).toMatchObject({ token: TOKEN });
  });

  it('sends no token once the pairing window has passed, and forgets it then', async () => {
    const s = opened();
    vi.setSystemTime(T0 + PAIR_LINK_MS);
    await pair(s);
    expect(claims()[0]).not.toHaveProperty('token');
    expect(storage.items.size).toBe(0);
    expect(s.getState().screens.pairLink).toBeNull();
  });

  it('forgets the token on sign-out, so the next member on the tab never sends it', async () => {
    const s = opened();
    await s.getState().signOut();
    expect(auth.signOut).toHaveBeenCalled();
    expect(storage.items.size).toBe(0);
    expect(s.getState().screens.pairLink).toBeNull();
    expect(router.navigate).toHaveBeenLastCalledWith({ to: '/sign-in', replace: true });
  });

  it('holds nothing for a link opened past its window', () => {
    vi.setSystemTime(T0 + PAIR_LINK_MS);
    expect(opened().getState().screens.pairLink).toBeNull();
    expect(storage.items.size).toBe(0);
  });
});
