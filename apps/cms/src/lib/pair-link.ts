/**
 * The link in a screen's QR code: `/screens?code=X#token=Y` (`pairStart` in apps/api). The token proves the member saw
 * the screen, so it must never reach a query string, a log or a Referer (#797, finding 13). An inline script in the
 * document head takes it out of the address before any other script runs, and keeps it in this tab's sessionStorage, so
 * it lasts through sign-in. Only `?code=` goes through sign-in in the URL. The store holds it (`pairLink` in
 * src/state/screens.ts) and sends it with `claim_screen` when the code typed is the link's.
 */

import { defaultParseSearch, defaultStringifySearch } from '@tanstack/react-router';

const KEY = 'sf-pair-link';

export const PAIRING_CODE_LENGTH = 6;

/** A code as the server reads it: case, spaces and dashes do not matter. */
export const normaliseCode = (raw: string) =>
  raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PAIRING_CODE_LENGTH);

/**
 * The router's search parsing, except `code`, which stays the string the address holds. The router reads every value
 * as JSON, and a code's alphabet has digits and `E`: `234E56` would be read as a number, and written back as another
 * code (`2.34e+61`, so `234E61`); `234567` would be written back quoted. Either way the redirect, the stored link and
 * the form would name a code the screen did not show.
 */
export function parseSearch(searchStr: string): Record<string, unknown> {
  const search = defaultParseSearch(searchStr);
  const code = new URLSearchParams(searchStr).get('code');
  return code === null ? search : { ...search, code };
}

/** The router's, with `code` written as it is, in its place among the others. */
export function stringifySearch(search: Record<string, unknown>): string {
  const query = Object.entries(search)
    .map(([key, value]) =>
      key === 'code' && typeof value === 'string' ? new URLSearchParams({ code: value }).toString() : defaultStringifySearch({ [key]: value }).slice(1),
    )
    .filter(Boolean)
    .join('&');
  return query ? `?${query}` : '';
}

/**
 * A code lasts 15 minutes from `pair/start` (`PAIRING_TTL_MS` in @signforge/db), and its link is opened after that: 15
 * minutes after the link was opened, its code has expired.
 */
export const PAIR_LINK_MS = 15 * 60_000;

/**
 * Runs first on every page load: an inline script in the head runs as it is parsed, before the router's module scripts
 * at the end of the body. Strips `token` from the fragment, keeping anything else there, and stores it with the page it
 * was opened on (whose query, or whose `redirect`, names the code) and when.
 */
export const pairLinkScript = `(function(){try{var h=new URLSearchParams(location.hash.slice(1)),t=h.get('token');if(t===null)return;h.delete('token');var r=h.toString();history.replaceState(history.state,'',location.pathname+location.search+(r?'#'+r:''));sessionStorage.setItem('${KEY}',JSON.stringify({token:t,page:location.pathname+location.search,at:Date.now()}))}catch(e){}})()`;

export interface PairLink {
  /** Normalised. */
  code: string;
  token: string;
  /** When the code has expired for sure, in ms. */
  until: number;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The code a page names: its own `code`, or, on sign-in, its `redirect`'s. */
function codeOn(page: string): string | null {
  const url = new URL(page, 'https://cms.invalid');
  const back = url.searchParams.get('redirect');
  return url.searchParams.get('code') ?? (back === null ? null : new URL(back, url).searchParams.get('code'));
}

/** What the head script stored, while its code can still be open; null for nothing, a malformed entry or an expired one. */
export function pairLinkOf(stored: string | null, now: number): PairLink | null {
  if (stored === null) return null;
  let entry: unknown;
  try {
    entry = JSON.parse(stored);
  } catch {
    return null;
  }
  if (!isRecord(entry) || typeof entry.token !== 'string' || typeof entry.page !== 'string' || typeof entry.at !== 'number') return null;
  // As claim_screen's input takes it: anything else would only be refused.
  if (!/^[A-Za-z0-9_-]{22}$/.test(entry.token)) return null;
  const code = normaliseCode(codeOn(entry.page) ?? '');
  const until = entry.at + PAIR_LINK_MS;
  return code && now < until ? { code, token: entry.token, until } : null;
}

/** This tab's link, if its code can still be open. Storage can be blocked: then there is none, and the code is typed alone. */
export function readPairLink(now: number): PairLink | null {
  try {
    const link = pairLinkOf(sessionStorage.getItem(KEY), now);
    if (!link) sessionStorage.removeItem(KEY);
    return link;
  } catch {
    return null;
  }
}

/** Once a claim has used the token, or its code is not open: it is never sent again. */
export function forgetPairLink() {
  try {
    sessionStorage.removeItem(KEY);
  } catch {}
}
