/**
 * Which server a device player plays (docs/proposals/screen-server.md). A kiosk URL that names `content=` keeps it, as
 * before. Without one, the supervisor answers `GET /server`: the API its credential is bound to, the install's setup
 * server, or the image's default pairing server, in that order. A supervisor that has none of them (404), or no
 * supervisor at all (the demo in a browser), leaves the static content beside the player.
 *
 * Only a 404 means "no server". No answer, a 5xx or a reply the player cannot read is a supervisor still starting or
 * restarting: the player plays the static content for now and keeps asking (`serverNamed`), and reloads once it names one.
 */
import { parseSupervisorServer } from '@signforge/contract';

/** The content base the player uses, and whether the supervisor named it, which lets pairing be handed off. */
export interface ContentBase {
  base: string;
  fromSupervisor: boolean;
  /** The supervisor gave no answer it could use: the static content plays only until `serverNamed` hears from it. */
  unanswered?: true;
}

export interface ServerDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}

const defaults: ServerDeps = {
  fetch: (...a) => fetch(...a),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

/** Content served beside the player: the demo, and a device whose supervisor names no server. */
const STATIC = './content';
/** The kiosk starts after the supervisor, which may still be binding its port: asked this often, this many times. */
const TRIES = 5;
const GAP_MS = 1000;
/** After that, asked again at twice the last gap, up to this. */
const MAX_GAP_MS = 30_000;

/** One `GET /server`: the API it names, 'none' (404), or 'unknown' (no answer, another error, or an unreadable reply). */
async function askServer(supervisor: string, deps: ServerDeps): Promise<{ api: string } | 'none' | 'unknown'> {
  try {
    const res = await deps.fetch(`${supervisor}/server`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (res.status === 404) return 'none';
    if (!res.ok) return 'unknown';
    const reply = parseSupervisorServer(await res.json());
    if (reply.ok) return { api: reply.value.api };
    console.warn("[sf] the supervisor's /server reply is not one this player reads:", reply.problems.join('; '));
  } catch {
    // No supervisor yet, or not one that answers.
  }
  return 'unknown';
}

export async function contentBase(opts: { content: string | null; supervisor: string; ask: boolean }, deps: ServerDeps = defaults): Promise<ContentBase> {
  if (opts.content !== null || !opts.ask) return { base: opts.content ?? STATIC, fromSupervisor: false };
  for (let i = 1; ; i++) {
    const answer = await askServer(opts.supervisor, deps);
    if (answer === 'none') return { base: STATIC, fromSupervisor: false };
    if (answer !== 'unknown') return { base: answer.api, fromSupervisor: true };
    if (i >= TRIES) return { base: STATIC, fromSupervisor: false, unanswered: true };
    await deps.sleep(GAP_MS);
  }
}

/**
 * After `contentBase` came back `unanswered`: ask `/server` again, each gap twice the last up to 30 s, until the
 * supervisor names a server (resolves with it) or says it has none (resolves undefined).
 */
export async function serverNamed(supervisor: string, deps: ServerDeps = defaults): Promise<string | undefined> {
  for (let gap = GAP_MS * 2; ; gap = Math.min(gap * 2, MAX_GAP_MS)) {
    await deps.sleep(gap);
    const answer = await askServer(supervisor, deps);
    if (answer === 'none') return undefined;
    if (answer !== 'unknown') return answer.api;
  }
}
