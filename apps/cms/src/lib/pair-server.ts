/**
 * The QR code's page, `/pair` (#797, docs/proposals/screen-server.md step 8): the screen's code is on its default
 * pairing server, and the member's organisation may be on another SignForge. These are the page's rules for that other
 * server: the address a member types becomes an https origin, the server there must say it is SignForge before it is
 * sent anything, and the code goes to it only by a top-level navigation with the token in the fragment, which no
 * browser sends in a request. The phone remembers the host chosen, never a code or a token.
 */
import { parseServerIdentity, SERVER_HOST, type ServerIdentity } from '@signforge/contract';

export type ServerAddress = { ok: true; origin: string; host: string } | { ok: false; problem: string };

const refused = (problem: string): ServerAddress => ({ ok: false, problem });

/**
 * The https origin of an address a member typed: `signage.example.com`, `https://signage.example.com/` and
 * `Signage.Example.com:443` are one origin. Refused: http or any other scheme, a name or password in it, a path, a query
 * or a fragment, and a host no certificate is issued for (contract `SERVER_HOST`). An international name becomes its
 * punycode form, which is what the page shows, so two names that look alike never look like one host.
 */
export function serverAddress(typed: string): ServerAddress {
  const text = typed.trim();
  if (!text) return refused('Type the address of your organisation’s SignForge, such as signage.example.com.');
  const scheme = /^([a-z][a-z0-9+.-]*):\/\//i.exec(text)?.[1]?.toLowerCase();
  if (scheme === 'http') return refused('SignForge servers use https. Type the address without http://.');
  if (scheme !== undefined && scheme !== 'https') return refused('Type a web address, such as signage.example.com.');
  let url: URL;
  try {
    url = new URL(scheme ? text : `https://${text}`);
  } catch {
    return refused('That isn’t a web address. Type one such as signage.example.com.');
  }
  if (url.username || url.password) return refused('Type the address alone, with no name or password in it.');
  if (url.pathname !== '/' || url.search || url.hash)
    return refused('Type the server’s address alone, with nothing after it: signage.example.com, not signage.example.com/screens.');
  if (!SERVER_HOST.test(url.host)) return refused('That can’t be a SignForge server’s address. Type its full name, such as signage.example.com.');
  return { ok: true, origin: url.origin, host: url.host };
}

const IDENTITY_TIMEOUT_MS = 8_000;

export type ServerCheck = { ok: true; identity: ServerIdentity } | { ok: false; problem: string };

/**
 * Whether the server at `origin` answers as SignForge (`GET /v1/device/identity`), and its name. The request carries no
 * code, token, cookie or Referer: its URL is fixed, it has no body, and the page's own address stays here. A server
 * that answers for another host is refused too, so the host the member confirms is the one the server says it is.
 */
export async function checkServer({ origin, host }: { origin: string; host: string }, fetcher: typeof fetch = fetch): Promise<ServerCheck> {
  const notSignForge: ServerCheck = {
    ok: false,
    problem: `${host} didn’t answer as a SignForge server. Check the address, or ask whoever runs your SignForge.`,
  };
  let res: Response;
  try {
    res = await fetcher(`${origin}/v1/device/identity`, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
    });
  } catch {
    // Unreachable, too slow, a redirect, or no CORS: an older or a different server.
    return notSignForge;
  }
  if (!res.ok) return notSignForge;
  const identity = parseServerIdentity(await res.json().catch(() => null));
  if (!identity.ok) return notSignForge;
  if (identity.value.host !== host)
    return { ok: false, problem: `That address belongs to the SignForge at ${identity.value.host}. Type that address instead.` };
  return { ok: true, identity: identity.value };
}

/** Where the member pairs on `origin`: its Screens page with the code, and the token, if any, in the fragment alone. */
export const pairPageOn = (origin: string, code: string, token: string | undefined) =>
  `${origin}/screens?${new URLSearchParams({ code })}${token ? `#token=${token}` : ''}`;

const REMEMBERED_KEY = 'sf-pair-server';

/**
 * The host this phone chose last time: another server's, or this one's (`here`). Anything else stored, or storage that
 * is blocked, is none.
 */
export function readRememberedServer(here: string): string | null {
  try {
    const host = localStorage.getItem(REMEMBERED_KEY);
    return host !== null && (host === here || SERVER_HOST.test(host)) ? host : null;
  } catch {
    return null;
  }
}

/** Kept for the next screen this phone pairs: the host only. */
export function rememberServer(host: string) {
  try {
    localStorage.setItem(REMEMBERED_KEY, host);
  } catch {}
}
