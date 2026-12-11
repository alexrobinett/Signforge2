/**
 * Pairing (docs/backend-plan.md#screens): a screen with no credential asks the API for a code,
 * shows it full screen and polls every 5 seconds until a member claims it (`claim_screen`). Then
 * the poll returns the screen's credential, once.
 *
 * A screen whose server came from its supervisor (`handoff`, docs/proposals/screen-server.md) can be
 * claimed on another SignForge server too. It makes a new P-256 key pair for every `pair/start` and
 * sends the public half, `handoffKey`. When the server it started on answers `handed-off`, it polls
 * the claiming server instead, once and only from that answer, signing each poll there with its own
 * key, until the code's `expiresAt`. A release key from that server is kept only when the handoff
 * showed the QR code's token (`withToken`), and from any server only over https.
 *
 * The code is the only thing on a dark screen, possibly for days, and the panel may be OLED: it
 * moves to a new place every minute, with its QR code and the host it is pairing with.
 */
import {
  HANDOFF_POLL_CONTEXT,
  parsePairPollResponse,
  parsePairStartResponse,
  type PairPollRequest,
  type PairStartRequest,
  type PairStartResponse,
  type Parsed,
  type ScreenKind,
  type SupervisorCredential,
} from '@signforge/contract';
import { qrSvg } from '@signforge/template-sdk/qr';

const POLL_MS = 5000;
/** Each half of the code's crossfade to a new place under reduced motion. */
const FADE_MS = 600;
/**
 * How long a code lasts when its `expiresAt` is not believable on this screen's clock: the API's TTL. A screen just
 * flashed may have no network time yet, and must neither drop a handoff at once nor follow it for ever.
 */
const CODE_TTL_MS = 15 * 60_000;
/** The longest a rate limit is waited out, whatever its `Retry-After` says. */
const MAX_RATE_WAIT_MS = 5 * 60_000;

/** What pairing gives the screen: its credential, the device API it is bound to, and a release key to pin, if any. */
export type Paired = SupervisorCredential;

/** What the screen shows while it pairs: the code, the QR code's page, and the host of the server it is pairing with. */
export interface PairingView {
  show(card: { code: string; pairUrl?: string; host: string }): void;
  hide(): void;
}

export interface PairingOptions {
  /** The API's device base, `https://<api>/v1/device`. */
  base: string;
  /** What this screen is, so the claim makes a screen of that kind. */
  kind: ScreenKind;
  /** Send a handoff key and follow `handed-off`: only for a base the supervisor named, never one in the player's address. */
  handoff: boolean;
  /** How often the code moves (testing shortens it). */
  moveMs?: number;
  /** Checked before each poll: true stops pairing (a credential turned up another way). */
  stop: () => Promise<boolean>;
  /** The code now on screen, or '' once it is gone. */
  onCode: (code: string) => void;
}

/** What pairing reaches outside itself; tests give their own. */
export interface PairingDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** The time, ms since the epoch: read once, at a handoff, against the code's `expiresAt`. */
  now: () => number;
  /** A clock the system time cannot move (`performance.now()`): what a handoff's time left is counted down on. */
  monotonic: () => number;
  /** Where the card is drawn: the page's own `#pair`, unless a test gives another. */
  view?: PairingView;
}

class RateLimited extends Error {
  constructor(readonly waitMs: number) {
    super('pairing: rate limited');
  }
}

const defaults: PairingDeps = {
  fetch: (...a) => fetch(...a),
  sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now(),
  monotonic: () => performance.now(),
};

const encoder = new TextEncoder();
const b64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** A screen's handoff key pair, new for each code: the private half cannot be exported, and goes when the code does. */
interface HandoffKey {
  publicKey: string;
  sign(api: string, code: string): Promise<string>;
}

async function newHandoffKey(): Promise<HandoffKey | undefined> {
  // WebCrypto needs a secure context, which the player on 127.0.0.1 is. Without it the code pairs only where it started.
  if (!globalThis.crypto?.subtle) return undefined;
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const publicKey = b64url(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    publicKey,
    sign: async (api, code) =>
      b64url(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, encoder.encode(`${HANDOFF_POLL_CONTEXT}${api}\n${code}`))),
  };
}

/**
 * The release key a pairing may pin: only over https, which the supervisor also insists on, and from a server the screen
 * was handed to only when its member scanned the QR code.
 */
function keptKey(api: string, releaseKey: string | undefined, trusted: boolean): Pick<Paired, 'releaseKey'> {
  return releaseKey && trusted && api.startsWith('https://') ? { releaseKey } : {};
}

/** How long a code has left by this screen's clock: to its `expiresAt`, unless that is in the past or too far ahead to be right. */
function timeLeft(start: PairStartResponse, now: number): number {
  const left = Date.parse(start.expiresAt) - now;
  return left > 0 && left <= 4 * CODE_TTL_MS ? left : CODE_TTL_MS;
}

/**
 * Pair the screen. Resolves with its credential and the API it is bound to, or undefined if `stop` said to. Errors and
 * rate limits are waited out; an expired code is replaced with a new one.
 */
export async function pair(opts: PairingOptions, deps: Partial<PairingDeps> = {}): Promise<Paired | undefined> {
  const { fetch: fetchImpl, sleep, now, monotonic, view = new CodeView(opts.moveMs ?? 60_000) } = { ...defaults, ...deps };

  /** Wait `ms` a poll at a time: true as soon as `stop` says to stop. */
  async function waitOrStop(ms: number): Promise<boolean> {
    for (let left = ms; left > 0; left -= POLL_MS) {
      await sleep(Math.min(left, POLL_MS));
      if (await opts.stop()) return true;
    }
    return false;
  }

  async function post<T>(url: string, body: unknown, parse: (r: unknown) => Parsed<T>): Promise<T> {
    const res = await fetchImpl(url, {
      method: 'POST',
      cache: 'no-store',
      // Never a cookie: on the CMS's hostname the API sits beside a user's session, and refuses it.
      credentials: 'omit',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 429) throw new RateLimited((Number(res.headers.get('retry-after')) || 60) * 1000);
    if (!res.ok) throw new Error(`pairing: HTTP ${res.status}`);
    const parsed = parse(await res.json());
    if (!parsed.ok) throw new Error(`pairing: ${parsed.problems.join('; ')}`);
    return parsed.value;
  }

  try {
    let start: PairStartResponse | undefined;
    let key: HandoffKey | undefined;
    /** Where the code was handed off to, with the poll signed for it there, and until when to poll it (`monotonic`). */
    let handed: { api: string; withToken: boolean; poll: PairPollRequest; until: number } | undefined;
    for (;;) {
      if (await opts.stop()) return undefined;
      try {
        if (!start) {
          handed = undefined;
          key = opts.handoff ? await newHandoffKey() : undefined;
          const ask: PairStartRequest = { kind: opts.kind, ...(key ? { handoffKey: key.publicKey } : {}) };
          start = await post(`${opts.base}/pair/start`, ask, parsePairStartResponse);
          view.show({ code: start.code, ...(start.pairUrl ? { pairUrl: start.pairUrl } : {}), host: new URL(opts.base).host });
          opts.onCode(start.code);
        }
        if (handed) {
          if (monotonic() >= handed.until) {
            start = undefined;
            continue;
          }
          // Waiting, expired (a claim retried after a failed write), or another handoff, which is never followed: poll on.
          const r = await post(`${handed.api}/pair/poll`, handed.poll, parsePairPollResponse);
          if (r.status === 'paired') return { credential: r.credential, api: handed.api, ...keptKey(handed.api, r.releaseKey, handed.withToken) };
        } else {
          const r = await post(`${opts.base}/pair/poll`, { pollToken: start.pollToken }, parsePairPollResponse);
          if (r.status === 'paired') return { credential: r.credential, api: opts.base, ...keptKey(opts.base, r.releaseKey, true) };
          if (r.status === 'expired') {
            start = undefined;
            continue;
          }
          // Followed only by a screen that sent a handoff key, which it needs to collect there.
          if (r.status === 'handed-off' && key) {
            const poll: PairPollRequest = { code: start.code, handoffKey: key.publicKey, signature: await key.sign(r.api, start.code) };
            handed = { api: r.api, withToken: r.withToken, poll, until: monotonic() + timeLeft(start, now()) };
            console.info(`[sf] pairing: handed off to ${new URL(r.api).host}`);
            view.show({ code: start.code, ...(start.pairUrl ? { pairUrl: start.pairUrl } : {}), host: new URL(r.api).host });
            continue;
          }
        }
      } catch (err) {
        console.warn('[sf] pairing:', err instanceof Error ? err.message : String(err));
        if (err instanceof RateLimited) {
          // Never past a handed-off code's time, nor for longer than a few minutes, and never deaf to `stop`.
          const wait = Math.min(err.waitMs, MAX_RATE_WAIT_MS, handed ? handed.until - monotonic() : Infinity);
          if (await waitOrStop(wait)) return undefined;
        }
      }
      await sleep(POLL_MS);
    }
  } finally {
    view.hide();
    opts.onCode('');
  }
}

/** The code, full screen, moving every `moveMs` so no pixel stays lit in one place. */
class CodeView implements PairingView {
  private readonly el: HTMLElement;
  private timer: ReturnType<typeof setInterval> | undefined;
  /** What is on the card, so the same card is not drawn again. */
  private drawn = '';

  constructor(private readonly moveMs: number) {
    this.el = document.getElementById('pair') ?? document.body.appendChild(Object.assign(document.createElement('div'), { id: 'pair' }));
  }

  show({ code, pairUrl, host }: { code: string; pairUrl?: string; host: string }): void {
    const drawing = JSON.stringify([code, pairUrl, host]);
    if (drawing === this.drawn) return;
    // QR generation only here, on the code card: never in the play loop. A page too long for a QR code leaves the code.
    let qr: HTMLElement | undefined;
    if (pairUrl) {
      try {
        qr = Object.assign(document.createElement('div'), { className: 'qr' });
        qr.append(qrSvg(pairUrl, 'QR code to pair this screen'));
      } catch (err) {
        console.warn('[sf] pairing: no QR code for this page:', err instanceof Error ? err.message : String(err));
        qr = undefined;
      }
    }
    const old = this.el.querySelector<HTMLElement>('.card');
    const spaced = code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
    const card = Object.assign(document.createElement('div'), { className: 'card' });
    const text = Object.assign(document.createElement('div'), { className: 'text' });
    text.append(
      Object.assign(document.createElement('div'), { className: 'title', textContent: 'Pair this screen' }),
      Object.assign(document.createElement('div'), { className: 'code', textContent: spaced }),
      Object.assign(document.createElement('div'), {
        className: 'hint',
        textContent: qr ? 'Scan the code, or enter this code in SignForge' : 'Enter this code in SignForge to add the screen',
      }),
      Object.assign(document.createElement('div'), { className: 'server', textContent: `Pairing with ${host}` }),
    );
    if (qr) card.append(qr);
    card.append(text);
    // The same place as the card it replaces, so a new line does not make it jump.
    for (const p of ['--x', '--y']) if (old?.style.getPropertyValue(p)) card.style.setProperty(p, old.style.getPropertyValue(p));
    this.el.replaceChildren(card);
    this.drawn = drawing;
    this.el.style.display = 'block';
    if (!old) this.move();
    this.timer ??= setInterval(() => this.move(), this.moveMs);
  }

  hide(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.drawn = '';
    this.el.style.display = 'none';
    this.el.replaceChildren();
  }

  /**
   * A random place that keeps the card on screen. The first placement is a new card's first style,
   * so it is not animated; later ones glide (index.html), or under reduced motion fade out, jump
   * and fade in.
   */
  private move(): void {
    const card = this.el.querySelector<HTMLElement>('.card');
    if (!card) return;
    // Kept off the outer 5% of the room: a TV's overscan can crop that much of each edge.
    const place = () => {
      card.style.setProperty('--x', String(0.05 + Math.random() * 0.9));
      card.style.setProperty('--y', String(0.05 + Math.random() * 0.9));
    };
    if (!card.style.getPropertyValue('--x') || !matchMedia('(prefers-reduced-motion: reduce)').matches) return place();
    const out = card.animate({ opacity: [1, 0] }, { duration: FADE_MS, fill: 'forwards' });
    void out.finished.then(() => {
      place();
      card.animate({ opacity: [0, 1] }, { duration: FADE_MS });
      out.cancel();
    });
  }
}
