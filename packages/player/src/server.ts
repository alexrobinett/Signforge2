/**
 * Which server a device player plays (docs/proposals/screen-server.md). A kiosk URL that names `content=` keeps it, as
 * before. Without one, the supervisor answers `GET /server`: the API its credential is bound to, the install's setup
 * server, or the image's default pairing server, in that order. A supervisor that has none of them (404), or no
 * supervisor at all (the demo in a browser), leaves the static content beside the player.
 */
import { parseSupervisorServer } from '@signforge/contract';

/** The content base the player uses, and whether the supervisor named it, which lets pairing be handed off. */
export interface ContentBase {
  base: string;
  fromSupervisor: boolean;
}

/** Content served beside the player: the demo, and a device whose supervisor names no server. */
const STATIC = './content';
/** The kiosk starts after the supervisor, which may still be binding its port: asked this often, this many times. */
const TRIES = 5;
const GAP_MS = 1000;

export async function contentBase(
  opts: { content: string | null; supervisor: string; ask: boolean },
  deps: { fetch: typeof fetch; sleep: (ms: number) => Promise<void> } = {
    fetch: (...a) => fetch(...a),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  },
): Promise<ContentBase> {
  if (opts.content !== null || !opts.ask) return { base: opts.content ?? STATIC, fromSupervisor: false };
  for (let i = 1; ; i++) {
    try {
      const res = await deps.fetch(`${opts.supervisor}/server`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!res.ok) break;
      const reply = parseSupervisorServer(await res.json());
      if (reply.ok) return { base: reply.value.api, fromSupervisor: true };
      console.warn("[sf] the supervisor's /server reply is not one this player reads:", reply.problems.join('; '));
      break;
    } catch {
      if (i >= TRIES) break;
      await deps.sleep(GAP_MS);
    }
  }
  return { base: STATIC, fromSupervisor: false };
}
