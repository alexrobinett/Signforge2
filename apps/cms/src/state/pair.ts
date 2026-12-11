/**
 * The QR code's page, `/pair?code=X#token=Y` (#797): where the code went, if this tab holds its token, and otherwise
 * which SignForge the member's organisation is on. This SignForge goes to the Screens page here in a new document,
 * through sign-in if need be, with the token kept in the tab as `pairLink` (src/lib/pair-link.ts). Another SignForge is typed, checked
 * (src/lib/pair-server.ts), confirmed by its host, and then gets the code and token by a top-level navigation. The phone
 * remembers the host chosen, so the next screen is one tap.
 */
import { parsePairStatusResponse, type ServerIdentity } from '@signforge/contract';
import { forgetPairLink, normaliseCode } from '~/lib/pair-link';
import { checkServer, pairPageOn, readRememberedServer, rememberServer, serverAddress } from '~/lib/pair-server';
import type { AppStore, SliceCreator } from './store';

/**
 * Where the page's code is, as this server answers with the tab's token: still `open`, `paired` here, `sent` to
 * another server's host, or `closed` (expired, or never open). `looking` until the answer, and `open` with no token
 * to ask with, or no answer: the choices are what the page shows then.
 */
export type PairCodeStatus = { is: 'looking' } | { is: 'open' } | { is: 'paired' } | { is: 'sent'; host: string } | { is: 'closed' };

/** Another server, once it answered as SignForge: what the member confirms. */
interface CheckedServer extends ServerIdentity {
  origin: string;
}

interface PairPageState {
  /** This server's host, as the browser reached it. Empty until the page is in the browser. */
  here: string;
  /** The host this phone chose last time, here or elsewhere: null for none. */
  remembered: string | null;
  status: PairCodeStatus;
  /** `choose`: this SignForge or another (or the remembered one). `address`: typing another's. `confirm`: its host, to confirm. */
  step: 'choose' | 'address' | 'confirm';
  /** The remembered host is set aside for this visit: "Use a different server". */
  choosing: boolean;
  address: string;
  /** A server being checked, or the page leaving for one. */
  pending: 'check' | 'leave' | null;
  error: string | null;
  server: CheckedServer | null;
}

export interface PairSlice {
  pair: PairPageState;
  /** This SignForge: remembered, then the Screens page here with the code. */
  pairHere: (code: string) => void;
  chooseAnotherServer: () => void;
  /** Sets the remembered host aside and shows both choices. */
  useDifferentServer: () => void;
  typeServerAddress: (address: string) => void;
  /** Checks the typed address answers as SignForge, sending it nothing about the code, then asks to confirm its host. */
  checkServerAddress: (code: string) => Promise<void>;
  /** The remembered host, in one tap: here, or another server checked again and then sent the code. */
  pairWithRemembered: (code: string) => Promise<void>;
  /** Confirmed: the code and token go to the checked server's Screens page. */
  sendToServer: (code: string) => void;
  /** Back one step. */
  backToChoices: () => void;
}

const initialPair: PairPageState = {
  here: '',
  remembered: null,
  status: { is: 'looking' },
  step: 'choose',
  choosing: false,
  address: '',
  pending: null,
  error: null,
  server: null,
};

/**
 * On `/pair` in the browser: this host, the remembered one, and where the code went, asked with the tab's token when it
 * holds the token for this page's code. After `connectScreens`, which reads the token.
 */
export function connectPair(store: AppStore) {
  if (window.location.pathname !== '/pair') return;
  const here = window.location.host;
  const set = (change: Partial<PairPageState>) => store.setState((s) => ({ pair: { ...s.pair, ...change } }));
  set({ here, remembered: readRememberedServer(here) });
  // Back from another server, the browser may show this page as it left it, opening that server: its choices again.
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) set({ pending: null });
  });
  const code = normaliseCode(new URLSearchParams(window.location.search).get('code') ?? '');
  const link = store.getState().screens.pairLink;
  if (!code || link?.code !== code) return set({ status: { is: 'open' } });
  void codeStatus(code, link.token).then((status) => set({ status }));
}

/** Where `code` went, asked of this server with its token in the body. */
async function codeStatus(code: string, token: string): Promise<PairCodeStatus> {
  try {
    const res = await fetch('/v1/device/pair/status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code, token }),
    });
    if (res.status === 404) return { is: 'closed' };
    const answer = parsePairStatusResponse(res.ok ? await res.json() : null);
    if (!answer.ok) return { is: 'open' };
    const status = answer.value;
    return status.status === 'handed-off' ? { is: 'sent', host: status.host } : { is: status.status };
  } catch {
    // No answer: the choices, as with no token.
    return { is: 'open' };
  }
}

export const createPairSlice: SliceCreator<PairSlice> = (set, get) => {
  const pair = (change: Partial<PairPageState>) => set((s) => ({ pair: { ...s.pair, ...change } }));

  /** The page leaves for `server` with the code and the tab's token for it, which this origin then no longer keeps. */
  function leaveFor(server: CheckedServer, code: string) {
    const link = get().screens.pairLink;
    const token = link?.code === code && Date.now() < link.until ? link.token : undefined;
    rememberServer(server.host);
    forgetPairLink();
    set((s) => ({ screens: { ...s.screens, pairLink: null }, pair: { ...s.pair, pending: 'leave', error: null } }));
    // Top-level, so no request carries the token: the fragment stays in the browser, and the head script there takes it.
    window.location.assign(pairPageOn(server.origin, code, token));
  }

  async function check(address: string): Promise<CheckedServer | null> {
    const typed = serverAddress(address);
    if (!typed.ok) {
      pair({ error: typed.problem });
      return null;
    }
    pair({ pending: 'check', error: null });
    const checked = await checkServer(typed);
    if (!checked.ok) {
      pair({ pending: null, error: checked.problem });
      return null;
    }
    pair({ pending: null });
    return { ...checked.identity, origin: typed.origin };
  }

  const pairHere = (code: string) => {
    rememberServer(get().pair.here);
    pair({ pending: 'leave', error: null });
    // A new document, not the router: this page's policy lets it connect to any https server, and sign-in and the app
    // must not keep that. The token stays in the tab's sessionStorage, where the Screens page reads it.
    window.location.assign(`/screens?${new URLSearchParams({ code })}`);
  };

  return {
    pair: initialPair,
    pairHere,
    chooseAnotherServer: () => pair({ step: 'address', error: null }),
    useDifferentServer: () => pair({ choosing: true, step: 'choose', error: null }),
    typeServerAddress: (address) => pair({ address, error: null }),
    async checkServerAddress(code) {
      if (get().pair.pending) return;
      const typed = serverAddress(get().pair.address);
      // This server's own address is the first choice, wherever it was typed.
      if (typed.ok && typed.host === get().pair.here) return pairHere(code);
      const server = await check(get().pair.address);
      if (server) pair({ step: 'confirm', server });
    },
    async pairWithRemembered(code) {
      const { remembered, here, pending } = get().pair;
      if (!remembered || pending) return;
      if (remembered === here) return pairHere(code);
      // Confirmed on an earlier visit; checked again, as it may have changed hands since.
      const server = await check(remembered);
      if (server) leaveFor(server, code);
    },
    sendToServer(code) {
      const { server, pending } = get().pair;
      if (server && !pending) leaveFor(server, code);
    },
    backToChoices: () => set((s) => ({ pair: { ...s.pair, step: s.pair.step === 'confirm' ? 'address' : 'choose', server: null, error: null } })),
  };
};
