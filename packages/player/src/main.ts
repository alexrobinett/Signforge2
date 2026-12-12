/**
 * SignForge player shell. Boots from the cached manifest, keeps content in sync, and wires the
 * browser to the playback loop (src/playback.ts): the slots, the clock, the pins and what it reports.
 *
 * Query options:  ?content=<url>  where manifest.json and blobs/ live. On another origin it is the API's device
 *                                 base (`https://<api>/v1/device`) and every request carries the screen's
 *                                 credential, collected from the supervisor, if the credential is bound to this
 *                                 exact base (src/credential.ts). Without it a device asks the supervisor's
 *                                 `/server` (src/server.ts), and plays ./content beside the player if it names none
 *                 ?poll=<seconds> static content: how often to look for a new manifest (default 30). With the
 *                                 API each look is a sync, every `nextSyncS` (5 minutes) with jitter, every
 *                                 2 minutes while the socket is down (src/sync-interval.ts), and this often
 *                                 after a failed one; a failed content fetch first retries after this long.
 *                                 Given explicitly, it is also the socket-down interval (testing)
 *                 ?stall=<seconds> give up on a download that receives nothing for this long (default 30; testing)
 *                 ?debug=1        show the on-screen status overlay
 *                 ?hb=1           with debug, also show a moving speck so every frame is drawn. It costs
 *                                 the Pi 4 about 7% of frames: use it only to validate measurements
 *                 ?spots=a,b      play only these spots, in order, ignoring the schedule (testing)
 *                 ?transition=cut|crossfade|fade|fade<ms>|<ms>  override the playlist transition (testing): a
 *                                 crossfade or fade is 500 ms unless given, a bare <ms> is a crossfade, anything else
 *                                 stops the player at load (src/transition-override.ts)
 *                 ?rotate=90|270  a portrait screen: turn the page a quarter clockwise (90) or anticlockwise (270), with the
 *                                 output left as the panel's own. Turning the output instead costs the Pi's compositor a draw
 *                                 of every frame (#709). Anything else stops the player at load
 *                 ?supervisor=<url>  the device supervisor that powers the panel (default http://127.0.0.1:8091)
 *                 ?source=preview  the CMS editor's preview: play drafts the framing CMS page posts (src/preview.ts).
 *                                 Without it, a framed player stops at load
 *                 ?pairmove=<seconds> how often the pairing code moves (default 60; testing)
 *                 ?kind=browser   a test screen in a browser tab (M3-41): content from the API even on the
 *                                 player's own origin, the credential kept in IndexedDB, no supervisor, and
 *                                 display power commands ignored
 *
 * Pairing (M3-08): from the API, a screen whose supervisor has no credential shows a pairing code
 * (src/pairing.ts) and plays once it is claimed. A screen whose server came from the supervisor can
 * be handed to another server that claims its code: it then reloads onto that server. A credential the server refuses (a 401, or
 * `revoked` on the socket) is a revoke: the screen deletes it and everything it was sent, and
 * shows a code again (owner decision Q2, the default).
 */
import {
  MAX_SYNC_BLOBS,
  MAX_SYNC_SOURCES,
  THIS_PLAYER,
  isDisplayOutput,
  parseSupervisorAliveResponse,
  parseSyncResponse,
  type DeviceCommand,
  type DisplayOutput,
  type FailedPlayerRelease,
  type ScreenKind,
  type ScreenManifest,
  type SyncRequest,
  type TemplateFit,
  type Transition,
} from '@signforge/contract';
import { displayOn, manifestSnapshotFiles, spotSnapshotFiles } from '@signforge/player-core';
import { openSpareFrame } from '@signforge/player-core/frame-host';
import { clock, now, synced } from './clock';
import { BrowserCredential } from './browser-credential';
import { DeviceCredential, type HandOver, type ScreenCredential } from './credential';
import { identify } from './identify';
import { pair } from './pairing';
import {
  dataRejections,
  dataSettled,
  dataStatus,
  heldVersions,
  liveData,
  offerChecked,
  namedImages,
  offerPending,
  offerSnapshots,
  restoreSources,
  settleSources,
  startDataLoop,
} from './data';
import { activeOverride, savedOverride, setOverride, wakeable } from './override';
import { acknowledgePlays, loadPlays, pendingPlays, playBatch, recordPlay, retractPlay } from './plays';
import { Playback } from './playback';
import { startPreview, type Preview } from './preview';
import { bundleHangs } from './bundles';
import { Slot, stopKeepingFrames, warmBundles } from './slot';
import { NudgeSocket, UnauthorisedSync } from './socket';
import { contentRetryMs, syncGapMs, syncWaitMs, type SyncTiming } from './sync-interval';
import { contentBase, serverNamed } from './server';
import { SOURCE } from './source';
import { parseTransitionOverride } from './transition-override';
import {
  PinSet,
  UnauthorisedError,
  filesMissing,
  heldBlobs,
  loadManifests,
  rememberGood,
  requestPersistence,
  sync,
  syncFeedImages,
  wipeContent,
} from './store';

declare const __SF_PLAYER_VERSION__: string;
declare const __SF_PLAYER_RELEASE__: number;
/** The player release this build is (#628), which the supervisor's health gate waits for; none for a hand-made build. */
const RELEASE = __SF_PLAYER_RELEASE__ ? { release: __SF_PLAYER_RELEASE__ } : {};

const query = new URLSearchParams(location.search);
const POLL_MS = Number(query.get('poll') ?? 30) * 1000;
const POLL_OVERRIDE = query.has('poll');
const STALL_OVERRIDE_MS = query.get('stall') ? Number(query.get('stall')) * 1000 : undefined;
// Refused at load: a measurement that asked for a transition must not play another.
const TRANSITION_OVERRIDE = parseTransitionOverride(query.get('transition'));
const ROTATE = query.get('rotate');
if (ROTATE !== null) {
  if (ROTATE !== '90' && ROTATE !== '270') throw new Error(`?rotate=${ROTATE}: expected 90 or 270`);
  document.documentElement.dataset.rotate = ROTATE;
}
// A URL spot's page can navigate its frame, or a frame of its own, to the player's origin. A second player there would
// pair with whatever API its address names and overwrite the manifests this origin's screen boots from. Only the CMS
// frames the player, as its preview, which stores nothing.
if (window !== window.top && SOURCE !== 'preview') throw new Error('the player runs framed only as the CMS preview (?source=preview)');
/** The longest a spot waits for its data feeds' first load. */
const DATA_WAIT_MS = 3000;
const SUPERVISOR = query.get('supervisor') ?? 'http://127.0.0.1:8091';
/** How often the player tells the supervisor it is alive. Its `STALE_S` must allow for a few missed. */
const ALIVE_MS = 5000;
const KIND: ScreenKind = query.get('kind') === 'browser' ? 'browser' : 'device';
/** The player release the supervisor last rolled back, as its `/alive` reply says, sent on each sync (#628). */
let failedRelease: FailedPlayerRelease | undefined;

/** Beat the supervisor's `/alive` with this build's version and release, which its health gate after an update waits for (#628). */
async function beat(): Promise<void> {
  const res = await supervisorFetch('/alive', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ version: __SF_PLAYER_VERSION__, ...RELEASE }),
  });
  if (!res.ok) return;
  const raw: unknown = await res.json();
  // A reason this build does not know, from a newer supervisor, is `other`, the contract's open value: the report still
  // reaches the server, which would refuse a sync carrying an unknown one. A reply it cannot read otherwise is dropped.
  const failed = typeof raw === 'object' && raw !== null && 'failedRelease' in raw ? raw.failedRelease : undefined;
  let reply = parseSupervisorAliveResponse(raw);
  if (!reply.ok && typeof failed === 'object' && failed !== null) reply = parseSupervisorAliveResponse({ failedRelease: { ...failed, reason: 'other' } });
  if (!reply.ok) console.warn("[sf] the supervisor's /alive reply is not one this player reads:", reply.problems.join('; '));
  failedRelease = reply.ok ? reply.value.failedRelease : undefined;
}
/** The supervisor's secret, collected from it at first use. Never in the URL: templates can read that. */
let supervisorToken = '';

/** A request to the supervisor with its token. It makes a new token if its file is lost: then the token is collected again, once. */
async function supervisorFetch(path: string, init: RequestInit, retry = true): Promise<Response> {
  if (!supervisorToken) {
    const t = await fetch(`${SUPERVISOR}/token`, { signal: AbortSignal.timeout(5000) });
    if (t.ok) supervisorToken = ((await t.json()) as { token: string }).token;
  }
  const res = await fetch(`${SUPERVISOR}${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), 'x-sf-token': supervisorToken },
    signal: AbortSignal.timeout(15_000),
  });
  if (res.status === 403 && retry) {
    supervisorToken = '';
    return supervisorFetch(path, init, false);
  }
  return res;
}
/**
 * The content base, absolute: every request for content goes under it. A device opened without `content=` asks the
 * supervisor which server it plays (src/server.ts); only such a screen sends a handoff key when it pairs, so only a
 * server its supervisor named can hand it to another.
 */
const SERVED = await contentBase({
  content: query.get('content'),
  supervisor: SUPERVISOR,
  ask: KIND === 'device' && SOURCE === 'device',
});
const { base: CONTENT, fromSupervisor: FROM_SUPERVISOR } = SERVED;
// No answer from the supervisor (one restarting as the kiosk loads): the static content plays only until it names a server.
if (SERVED.unanswered) void serverNamed(SUPERVISOR).then((api) => api && location.reload());
const BASE = new URL(CONTENT, location.href).href.replace(/\/$/, '');
/** The server's host, for the status screens: which server this screen is paired with is visible from the room. */
const HOST = new URL(BASE).host;
/**
 * Content on another origin is the API, which needs the screen's credential. Static content served
 * beside the player (the default, the demo) gets no credential, so it never leaves the device. A
 * browser test screen is served on the CMS's hostname, where the API is on its own origin.
 */
const deviceCredential = KIND === 'device' && new URL(BASE).origin !== location.origin ? new DeviceCredential(BASE, SUPERVISOR, supervisorFetch) : undefined;
const credential: ScreenCredential | undefined = KIND === 'browser' ? new BrowserCredential(BASE) : deviceCredential;
const deviceHeaders = async () => (credential ? credential.headers() : {});
/** Static content: while nothing nudges, the manifest is polled this often. */
const SOCKET_POLL_MS = 300_000;
/** With the API, even an unchanged manifest is fetched this often, to put back files the browser evicted. */
const FILE_CHECK_MS = 3_600_000;
/** A reload command is obeyed at most this often, so a player that cannot play what it is sent does not reload in a loop. */
const RELOAD_GAP_MS = 15 * 60_000;

const statusEl = document.getElementById('status')!;
const hudEl = document.getElementById('hud')!;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
const status = (text: string) => {
  statusEl.textContent = text;
  statusEl.style.display = text ? 'grid' : 'none';
};

interface PlayRecord {
  spot: string;
  playlist: string;
  manifest: string;
  startedAt: string;
  durationMs: number;
}

/** Live state, readable from DevTools and by the test rig. */
const state = {
  get manifestId(): string {
    return playback.manifest?.id ?? '';
  },
  get playlist(): string {
    return playback.activity.playlist;
  },
  get spot(): string {
    return playback.activity.spot;
  },
  played: 0,
  skipped: 0,
  lastError: '',
  lastSync: '',
  /** Syncs the player has finished with: their snapshots offered, their photos asked for. Tests wait on it. */
  syncs: 0,
  online: navigator.onLine,
  /**
   * 'pairing' while a code is shown, 'revoked' while the screen wipes itself, 'no credential' while
   * the supervisor cannot be asked, 'paired with another API' while its credential is bound to an
   * API other than `content`; '' once the API accepts it.
   */
  auth: '',
  /** The pairing code on screen, or ''. */
  pairing: '',
  /** False outside the screen's display hours, or while an override turns the panel off. */
  get displayOn(): boolean {
    return playback.displayOn;
  },
  /** Whether the nudge socket to the API is open. While it is, the manifest is not polled. */
  socket: false,
  /** How the supervisor last switched the panel, or why it could not. */
  display: '',
  /** The correction from server time, and whether the player trusts its clock (src/clock.ts). */
  get clock(): { offsetMs: number; trusted: boolean } {
    return { offsetMs: clock.offsetMs, trusted: clock.trusted };
  },
  /** Plays counted and not yet acknowledged by a sync. */
  get playsPending(): number {
    return pendingPlays();
  },
  persistent: false,
  /** The id of the last manifest that verifiably started a spot: the one the player falls back to. */
  get lastGood(): string {
    return playback.lastGood?.id ?? '';
  },
  /**
   * The id of the newest manifest while the player falls back from it, because nothing in it
   * played for a full pass of its playlist; '' otherwise. Reported in the heartbeat (`manifest.fallbackFrom`).
   */
  get fallback(): string {
    return playback.fallbackFrom;
  },
  /** JS heap in MB, where the browser reports it. */
  get heapMb(): number {
    const m = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;
    return m ? Math.round(m.usedJSHeapSize / 1048576) : 0;
  },
  get data(): Record<string, string> {
    return dataStatus();
  },
  /** Times the bundle worker did not answer in time and was ended (bundles.ts): a healthy parse never counts (#577). */
  get bundleHangs(): number {
    return bundleHangs();
  },
  /** Live values and snapshots refused per data source: a broken feed shows here. */
  get dataRejected(): Record<string, number> {
    return dataRejections();
  },
  /** Frame pacing since the last reset. */
  frames: { count: 0, dropped: 0, maxMs: 0 },
  /** The same, split by what the player was doing: playing, loading the next spot, or transitioning. */
  byPhase: {} as Record<string, { count: number; dropped: number }>,
  log: [] as PlayRecord[],
  /** Frames longer than 50 ms: when in the spot they happened and what the player was doing. */
  stalls: [] as { spot: string; atMs: number; ms: number; phase: string; next: string }[],
  /** How long each of the last 50 prepares took, from the start of loading to ready: the 500 ms budget. */
  prepares: [] as { spot: string; ms: number }[],
};
Object.assign(window, { __sf: state });

// ------------------------------------------------------------ frame monitor
let lastFrame = 0;
let interval = 0;
const warmup: number[] = [];
/** `performance.now()` at the last animation frame: the supervisor's beat waits on it (see boot). */
let drewAt = performance.now();
function monitor(t: number): void {
  drewAt = performance.now();
  // Asleep, the panel may have no signal and the browser stops producing frames: nothing to measure.
  if (!state.displayOn) {
    lastFrame = 0;
    return void requestAnimationFrame(monitor);
  }
  if (lastFrame) {
    const d = t - lastFrame;
    // The display's frame interval is the median of the first two seconds of frames.
    if (!interval) {
      warmup.push(d);
      if (warmup.length < 120) return (void requestAnimationFrame(monitor), void (lastFrame = t));
      interval = warmup.sort((x, y) => x - y)[60]!;
    }
    const missed = Math.max(0, Math.round(d / interval) - 1);
    state.frames.count++;
    state.frames.dropped += missed;
    const { phase, preparing, spotStartedAt } = playback.activity;
    const p = (state.byPhase[phase] ??= { count: 0, dropped: 0 });
    p.count++;
    p.dropped += missed;
    state.frames.maxMs = Math.max(state.frames.maxMs, Math.round(d));
    if (d > 50) {
      state.stalls.push({ spot: state.spot, atMs: Math.round(t - spotStartedAt), ms: Math.round(d), phase, next: preparing });
      if (state.stalls.length > 100) state.stalls.shift();
    }
  }
  lastFrame = t;
  requestAnimationFrame(monitor);
}

function renderHud(): void {
  const f = state.frames;
  const pct = f.count ? ((100 * f.dropped) / (f.count + f.dropped)).toFixed(2) : '0';
  hudEl.textContent =
    `manifest ${state.manifestId}  ${state.online ? 'online' : 'OFFLINE'}${state.auth ? `  ${state.auth.toUpperCase()}` : ''}\n` +
    `clock ${clock.offsetMs >= 0 ? '+' : ''}${(clock.offsetMs / 1000).toFixed(1)} s${clock.trusted ? '' : '  UNTRUSTED'}  plays pending ${pendingPlays()}\n` +
    `playlist ${state.playlist}\nspot     ${state.spot}\n` +
    `played ${state.played}  skipped ${state.skipped}${state.displayOn ? '' : '  ASLEEP'}\n` +
    `frames ${f.count}  dropped ${pct}%  worst ${f.maxMs} ms` +
    Object.entries(dataStatus())
      .map(([id, at]) => `\ndata ${id}  ${at.slice(11, 19)}Z`)
      .join('') +
    Object.entries(dataRejections())
      .map(([id, n]) => `\ndata ${id}  ${n} REFUSED`)
      .join('') +
    (state.lastError ? `\nlast error: ${state.lastError}` : '');
}

// ------------------------------------------------------------------ playback
// `playback` is made below; a slot reports a death only once its spot has loaded.
// A template's fit report reaches only the editor's preview: a screen plays on as it was (#456).
const fitTo = (spot: string, fit: TemplateFit) => preview?.fitted(spot, fit);
const slots = [new Slot((why) => playback.died(0, why), fitTo), new Slot((why) => playback.died(1, why), fitTo)] as const;
let lastProgress = performance.now();

/**
 * Swap to `next`. While it loaded, `next` sat fully drawn underneath `prev`, so the browser has
 * already painted it; revealing it costs nothing. A crossfade fades the old spot out on top of it.
 * `started` is `next`'s `play()`; `done`, the end of the transition.
 */
function show(next: Slot, prev: Slot | undefined, transition: Transition): { started: Promise<void>; done: Promise<void> } {
  if (prev && transition.type === 'fade') {
    // Out to black, then in. The next spot is hidden while the old one fades so only one is
    // ever drawn; it was fully drawn underneath until now, so it appears without a stall.
    const half = transition.ms / 2;
    next.el.style.transition = 'none';
    next.el.style.opacity = '0';
    next.el.style.zIndex = '2';
    prev.el.style.zIndex = '3';
    prev.el.style.transition = `opacity ${half}ms ease-in`;
    prev.el.style.opacity = '0';
    const revealed = sleep(half).then(() => {
      prev.el.style.transition = 'none';
      prev.el.style.zIndex = '1';
      prev.clear();
      next.el.style.transition = `opacity ${half}ms ease-out`;
      next.el.style.opacity = '1';
    });
    return { started: revealed.then(() => next.play()), done: revealed.then(() => sleep(half)) };
  }
  const ms = prev && transition.type === 'crossfade' ? transition.ms : 0;
  const started = next.play();
  if (prev && ms) {
    prev.el.style.transition = `opacity ${ms}ms linear`;
    prev.el.style.opacity = '0';
  }
  const done = sleep(ms).then(() => {
    next.el.style.zIndex = '2';
    if (prev) {
      prev.el.style.transition = 'none';
      prev.el.style.opacity = '0';
      prev.el.style.zIndex = '1';
      prev.clear();
    }
  });
  return { started, done };
}

/** The play the ledger last recorded: only the spot on screen's play can be taken back (`unplayed`). */
let lastRecorded: { at: number; spot: string; ms: number } | undefined;

/** Where the playback loop reports to the CMS, in preview mode. Set in boot. */
let preview: Preview | undefined;

/**
 * Files cache cleanup must keep beyond the active manifest's: the spot on screen (`playing`), the
 * spot loading (`preparing`), either of which may come from a manifest just replaced, the last
 * good manifest's (`last-good`), and feed images referenced by held snapshots (`snapshots`).
 */
const pins = new PinSet();

let lastSnapshotPins = new Set<string>();
const heldSnapshotHashes = (): Set<string> => manifestSnapshotFiles([playback.manifest, playback.lastGood], liveData);
/** Keep `pins`'s `snapshots` holder in step with held snapshots. Returns true if any previously pinned hash was dropped. */
function refreshSnapshotPins(): boolean {
  const next = heldSnapshotHashes();
  let dropped = false;
  for (const sha of lastSnapshotPins) if (!next.has(sha)) dropped = true;
  lastSnapshotPins = next;
  pins.hold('snapshots', next);
  return dropped;
}

/**
 * The last manifest adopted: the snapshots refused for the one before it offered again, then its sources restored. Pins
 * are refreshed only after it, or a second pending snapshot not yet stored would lose its photos to the next cleanup (#460).
 */
let adoption: Promise<void> = Promise.resolve();

const playback = new Playback({
  clock: {
    mono: () => performance.now(),
    now,
    trust: () => clock.trust(),
    after: (ms, fn) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    },
  },
  slots: {
    async prepare(i, spot, manifest) {
      // Underneath the spot on screen, fully drawn. It must stay visible to the browser: Chromium
      // stops rendering a frame it considers invisible, so a template loading at opacity 0 never
      // reaches ready.
      const { style } = slots[i].el;
      style.transition = 'none';
      style.zIndex = '1';
      style.opacity = '1';
      await slots[i].prepare(spot, manifest);
    },
    show: (i, prev, transition) => show(slots[i], prev === undefined ? undefined : slots[prev], transition),
    clear(i) {
      slots[i].el.style.opacity = '0';
      slots[i].clear();
    },
    update: (i, spot, manifest) => slots[i].update(spot, manifest),
  },
  pins,
  events: {
    status,
    played(step, manifestId, at) {
      preview?.played(manifestId, step.spot.id);
      state.played++;
      // While it plays, read the bundles still to come, the playlist's next spots first (#232).
      const items = step.playlist.items.map((i) => i.spot);
      if (playback.manifest?.id === manifestId) warmBundles(playback.manifest, [...items.slice(step.index + 1), ...items.slice(0, step.index)]);
      // On a clock it does not trust the screen cannot say which hour a play was in: not counted.
      lastRecorded = undefined;
      if (SOURCE === 'device' && clock.trusted) {
        lastRecorded = { at, spot: step.spot.id, ms: step.spot.durationMs };
        recordPlay(at, step.spot.id, step.spot.durationMs);
      }
      state.log.push({
        spot: step.spot.id,
        playlist: step.playlist.id,
        manifest: manifestId,
        startedAt: new Date(at).toISOString(),
        durationMs: step.spot.durationMs,
      });
      if (state.log.length > 500) state.log.shift();
    },
    unplayed(step, manifestId, at) {
      state.played--;
      // Only what `played` recorded: the clock may have become trusted since, or the spot changed length.
      if (lastRecorded?.at === at && lastRecorded.spot === step.spot.id) retractPlay(at, lastRecorded.spot, lastRecorded.ms);
      lastRecorded = undefined;
      const startedAt = new Date(at).toISOString();
      const i = state.log.findLastIndex((e) => e.spot === step.spot.id && e.manifest === manifestId && e.startedAt === startedAt);
      if (i >= 0) state.log.splice(i, 1);
    },
    skipped(message) {
      state.skipped++;
      state.lastError = message;
      console.warn('[sf] skipped', message);
      preview?.failed(message);
    },
    updateFailed(message) {
      state.lastError = message;
      preview?.failed(message);
    },
    prepared(spot, ms) {
      state.prepares.push({ spot, ms });
      if (state.prepares.length > 50) state.prepares.shift();
    },
    progress: () => (lastProgress = performance.now()),
    adopted(next) {
      wakeData();
      if (API) {
        // After the adoption before it, not instead of it: a cleanup waits for every waiting snapshot to be stored (#464).
        adoption = adoption.catch(() => undefined).then(() => offerPending(next).then(() => restoreSources(next)));
        void adoption.then(() => {
          if (refreshSnapshotPins()) {
            feedBlobsDue = true;
            content.wake();
          }
        });
      } else refreshSnapshotPins();
      socket?.reportApplied(next.id);
    },
    // Its files may have been evicted while another manifest played: the next sync checks them.
    fellBack: () => (lastFileCheck = Number.NEGATIVE_INFINITY),
    good: (m) => void rememberGood(m).catch((err: unknown) => console.warn('[sf] could not store the last good manifest', err)),
  },
  preview: SOURCE === 'preview',
  playing: applyOverrides,
  dataSettled: (sources) => dataSettled(sources, DATA_WAIT_MS),
  extraFiles: (spot, manifest) => spotSnapshotFiles(spot, manifest, liveData),
});

/**
 * Run a loop body again and again, restarting it 5 s after it throws: a bug or a bad value must
 * never end playback. The error is logged and shown as `lastError`.
 */
async function loopRestartingOnError(name: string, body: () => Promise<void>): Promise<never> {
  for (;;) {
    try {
      await body();
    } catch (err) {
      state.lastError = `${name}: ${err instanceof Error ? err.message : String(err)}`;
      console.error(`[sf] ${name} failed`, err);
      await sleep(5000);
    }
  }
}

// ------------------------------------------------------------------- display
/** What the supervisor reported for each power method at the last switch, for the heartbeat. */
let displayMethods: Record<string, string> | undefined;

/** Ask the device supervisor to power the panel; true once it confirms. Without one (a browser, the demo) the player just goes dark. */
async function setPanel(on: boolean): Promise<boolean> {
  if (KIND === 'browser') {
    state.display = 'browser: no panel';
    return true;
  }
  try {
    const res = await supervisorFetch(`/display/${on ? 'on' : 'off'}`, { method: 'POST' });
    if (res.ok) {
      const reply = (await res.json()) as Record<string, unknown>;
      state.display = JSON.stringify(reply);
      displayMethods = Object.fromEntries(Object.entries(reply).filter((e): e is [string, string] => typeof e[1] === 'string'));
      return true;
    }
    state.display = `supervisor ${res.status}`;
  } catch {
    state.display = 'no supervisor';
  }
  return false;
}

/**
 * The panel's video mode as the supervisor last read it (#511), for the heartbeat; undefined from a
 * browser, without a supervisor, or from one that does not read it.
 */
async function displayOutput(): Promise<DisplayOutput | undefined> {
  if (KIND === 'browser') return undefined;
  try {
    const res = await supervisorFetch('/display', {});
    const reply: unknown = res.ok ? await res.json() : undefined;
    // Checked as the server checks it, so a reply it would refuse never fails the sync.
    const output: unknown = typeof reply === 'object' && reply !== null ? Reflect.get(reply, 'output') : undefined;
    return isDisplayOutput(output) ? { mode: output.mode, resets: output.resets } : undefined;
  } catch {
    return undefined;
  }
}

/** A switch the supervisor did not confirm (restarting, busy) is asked for again this soon. */
const PANEL_RETRY_MS = 5000;

/** Follow the screen's display hours. Checked often rather than timed, so clock and DST changes are harmless. */
const display = wakeable();
async function displayLoop(): Promise<never> {
  /** What the loop last decided: playback follows this. */
  let applied: boolean | undefined;
  /** The switch the supervisor last confirmed. */
  let confirmed: boolean | undefined;
  return loopRestartingOnError('display', async () => {
    // An untrusted clock is behind, by any amount: neither the hours nor a saved override can be
    // read against it, and a dark screen in opening hours is the worse mistake, with or without
    // content to show. The first good sync wakes this loop to read them again.
    let on: boolean | undefined;
    if (!clock.trusted) on = true;
    else if (playback.manifest) {
      const { manifest } = playback;
      const at = new Date(now());
      const override = activeOverride(at);
      on = override ? override.state === 'on' : displayOn(manifest.screen.displayHours, manifest.screen.timezone, at);
    }
    if (on !== undefined && on !== applied) {
      applied = on;
      console.info(`[sf] display ${on ? 'on' : 'off'}`);
      if (on) {
        // Never let a slow or missing supervisor keep the screen dark during opening hours.
        confirmed = (await Promise.race([setPanel(true), sleep(6000).then(() => false)])) ? true : undefined;
        // A panel takes a few seconds to lock onto a returning signal or come out of standby;
        // start after that so the first spot's intro is seen and the mode change is not measured.
        await sleep(3000);
        playback.display(true);
      } else {
        playback.display(false);
        await sleep(1500); // let the playback loop clear the slots before the signal goes
        confirmed = (await setPanel(false)) ? false : undefined;
      }
    } else if (applied !== undefined && confirmed !== applied) {
      confirmed = (await setPanel(applied)) ? applied : undefined;
    }
    // A display override from the socket wakes this at once.
    await display.wait(confirmed === applied ? 15_000 : PANEL_RETRY_MS);
  });
}

// ---------------------------------------------------------------------- sync
const poll = wakeable();

let revoking: Promise<void> | undefined;

/**
 * The server refused the credential this screen sent: it was revoked. Delete it from the
 * supervisor and wipe everything the screen was sent, then pair again. A screen that held content
 * reloads, so nothing of it stays in memory either; one that held none pairs where it is.
 */
function revoked(): Promise<void> {
  revoking ??= (async () => {
    console.warn("[sf] the server refused this screen's credential: wiping what it holds and pairing again");
    state.online = true;
    state.auth = 'revoked';
    const held = !!playback.manifest || !!playback.lastGood || pendingPlays() > 0;
    // No content fetch may store or adopt anything after the wipe: stop the one in flight, and any retry.
    contentDue = false;
    feedBlobsDue = false;
    evictDue = false;
    settleAfterBlobs = false;
    pendingFeedBlobs.clear();
    incomingFeedBlobs.clear();
    lastSnapshotPins.clear();
    pins.release('snapshots');
    pins.release('snapshots-incoming');
    contentAbort.abort(new Error('revoked'));
    await contentFetch?.catch(() => undefined);
    contentAbort = new AbortController();
    await credential?.revoke();
    setOverride(null);
    stopKeepingFrames();
    await wipeContent().catch((err: unknown) => console.warn('[sf] could not wipe the cache', err));
    if (held) {
      location.reload();
      await new Promise(() => {}); // the page is going
    }
  })().finally(() => (revoking = undefined));
  return revoking;
}

/** Show a code until it is claimed, or until a credential turns up another way (installed by hand, the supervisor back). */
async function pairScreen(): Promise<void> {
  if (!credential) return;
  for (;;) {
    state.auth = 'pairing';
    status('');
    const got = await pair({
      base: BASE,
      kind: KIND,
      handoff: FROM_SUPERVISOR,
      moveMs: query.get('pairmove') ? Number(query.get('pairmove')) * 1000 : undefined,
      // A credential for another API turning up stops it too: pairing here would replace it.
      stop: async () => ['held', 'elsewhere'].includes(await credential.check()),
      onCode: (code) => (state.pairing = code),
    });
    if (got && got.api !== BASE && deviceCredential) {
      // Handed off: the credential is for the server that claimed the code. It never goes to this one: the supervisor
      // keeps it, and the player starts again on the server its `/server` now names.
      const host = new URL(got.api).host;
      console.info(`[sf] paired with ${host}`);
      state.auth = 'paired elsewhere';
      if (!playback.manifest) status(`SignForge\nPaired with ${host}\nStarting…`);
      let handed: HandOver;
      while ((handed = await deviceCredential.handOver(got)) === 'retry') await sleep(5000);
      if (handed === 'taken') {
        location.reload();
        await new Promise(() => {}); // the page is going
      }
      // The supervisor will never keep it: pair again, with a new code where this one started.
      console.warn(`[sf] the supervisor refused the credential from ${host}: pairing again`);
      continue;
    }
    if (got) {
      console.info(`[sf] paired with ${HOST}`);
      await credential.adopt(got);
    }
    state.auth = '';
    if (!playback.manifest) status(waiting());
    return;
  }
}

/** The status screen while there is nothing to play: from the API, with the host of the server the screen plays. */
const waiting = (why = '') => `SignForge\n${credential?.held ? `Paired with ${HOST}\n` : ''}Waiting for content…${why ? `\n${why}` : ''}`;

/**
 * Whether the supervisor's `/server` now names another server than this player plays: its credential was replaced
 * (a handoff whose reload was lost, or one installed by hand). Then the player starts again on that server.
 */
async function serverMoved(): Promise<boolean> {
  const now = await contentBase({ content: null, supervisor: SUPERVISOR, ask: true });
  return now.fromSupervisor && now.base !== BASE;
}

function command(c: DeviceCommand): void {
  console.info(`[sf] command ${c.type}`);
  if (c.type === 'reload') reload();
  else if (c.type === 'restart') location.reload();
  else if (c.type === 'identify') identify(c.name, c.seconds);
  // A browser tab has no panel to power.
  else if (c.type === 'display' && KIND === 'browser') console.info('[sf] display: ignored on a browser screen');
  else if (c.type === 'display') {
    setOverride(c.override);
    display.wake();
  } else console.warn('[sf] reboot: the supervisor cannot reboot the device yet');
}

/**
 * Reload the player, unless it did so recently: the server sends `reload` on every sync while
 * this build cannot play what it compiles, and a reload only helps once the device has a newer one.
 */
function reload(): void {
  const KEY = 'sf.reloadedAt';
  let last = 0;
  try {
    last = Number(localStorage.getItem(KEY)) || 0;
  } catch {
    // Storage unavailable: reload anyway.
  }
  const t = Date.now();
  if (t >= last && t - last < RELOAD_GAP_MS) return console.warn('[sf] reload: already reloaded in the last 15 minutes');
  try {
    localStorage.setItem(KEY, String(t));
  } catch {
    // As above.
  }
  location.reload();
}

/** Content from the API (on another origin, with a credential): the sync carries everything. */
const API = !!credential && SOURCE === 'device';

/** The nudge socket, when a screen's content comes from the API (never in the preview). */
const socket = API
  ? new NudgeSocket({
      base: BASE,
      ticket: () => nextTicket(),
      onNudge: () => poll.wake(),
      onCommand: command,
      // An untrusted clock's time cannot be ordered against the server's: the report goes by arrival.
      observedAt: () => (clock.trusted ? new Date(now()).toISOString() : undefined),
      // `revoked` on the socket. A refused sync is handled by the sync loop.
      onUnauthorised: () => {
        if (credential?.held) void revoked().then(() => poll.wake());
      },
      onChange: (open) => {
        state.socket = open;
        // Down: sync now for any nudge missed (as often as the socket-down interval allows), then poll.
        if (!open) syncSoon();
      },
    })
  : undefined;

/** Fetch the manifest; adopt it if new. Downloads every file it names that is missing. `signal` stops it, adopting nothing. */
async function fetchManifest(signal?: AbortSignal): Promise<void> {
  // While falling back, the manifest that failed counts as current: the server's answer is
  // 304 until it publishes something newer.
  const result = await sync(BASE, {
    currentId: state.fallback || playback.manifest?.id,
    headers: await deviceHeaders(),
    ...(STALL_OVERRIDE_MS ? { stallMs: STALL_OVERRIDE_MS } : {}),
    pinned: pins,
    ...(signal ? { signal } : {}),
    // Falling back, the last good manifest plays: its files are put back too, since the synced one is not playing.
    ...(state.fallback && playback.manifest ? { fallback: playback.manifest } : {}),
  });
  if (signal?.aborted) return;
  if (result.changed && result.manifest) {
    console.info(`[sf] manifest ${result.manifest.id} active (${result.downloaded} files downloaded)`);
    playback.adopt(result.manifest);
    // The sync that named it has kept its snapshots (apiSync offers them before it asks for content):
    // once the stored copies are read, its sources have had their first load, and spots waiting on
    // them start now rather than at the data wait's end.
    if (API)
      await adoption.then(() => {
        refreshSnapshotPins();
        if (!settleAfterBlobs) settleSources(result.manifest);
      });
  }
}

// ------------------------------------------------------------ sync with the API
/** Callers waiting for the next sync's socket ticket. */
let ticketWaiters: { resolve: (t: string) => void; reject: (e: unknown) => void }[] = [];
/** The last sync's ticket while nobody has used it, and when it came (`performance.now()`). */
let spareTicket: { value: string; at: number } | undefined;

/** A socket ticket: one a sync brought in the last 30 seconds (they last 60), or the next sync's. */
function nextTicket(): Promise<string> {
  if (spareTicket && performance.now() - spareTicket.at < 30_000) {
    const t = spareTicket.value;
    spareTicket = undefined;
    return Promise.resolve(t);
  }
  return new Promise((resolve, reject) => {
    ticketWaiters.push({ resolve, reject });
    // A sync soon, but no sooner than the socket-down interval allows: else it waits for the next one.
    syncSoon();
  });
}

function settleTickets(result: { ticket: string } | { error: unknown }): void {
  const waiting = ticketWaiters;
  ticketWaiters = [];
  if ('ticket' in result) {
    spareTicket = waiting.length ? undefined : { value: result.ticket, at: performance.now() };
    for (const w of waiting) w.resolve(result.ticket);
  } else for (const w of waiting) w.reject(result.error);
}

/** When the manifest was last fetched in full, to put back evicted files (`performance.now()`). */
let lastFileCheck = Number.NEGATIVE_INFINITY;

const content = wakeable();
/** A sync asked for the content, and it has not been fetched since. */
let contentDue = false;
/** A sync brought missing feed image blobs to fetch, or dropped snapshot pins to evict. */
let feedBlobsDue = false;
/** Feed image hashes a sync asked us to fetch. */
const pendingFeedBlobs = new Set<string>();
/**
 * Feed images a sync sent for a manifest the screen may not have adopted yet: pinned (`snapshots-incoming`) until none
 * is pending and no manifest is due, so a manifest fetch that fails for a while cannot let a cleanup delete them before
 * that manifest, whose snapshots name them, is in (review of #240). Every sync's since the last release, as holding
 * replaces the pin; `pendingFeedBlobs` empties as each pass takes its batch.
 */
const incomingFeedBlobs = new Set<string>();
/** True when a prior cleanup kept stale blobs only because a playing/preparing spot still pinned them. */
let evictDue = false;
/** Settle data sources once the initial feed-blob download batch finishes (or on timeout). */
let settleAfterBlobs = false;
/** Stops the content worker's fetch in flight (a revoke), and the fetch itself while it runs. */
let contentAbort = new AbortController();
let contentFetch: Promise<unknown> | undefined;

/**
 * The one worker that fetches content from the API: the manifest the server wants now, its files,
 * and missing feed-image blobs for held snapshots. A sync only asks for it, so a long download or
 * a failure never holds back the next heartbeat. A failure retries on its own, backing off
 * (src/sync-interval.ts); a sync meanwhile makes it try at once, and every attempt fetches the
 * latest desired manifest.
 */
async function contentLoop(): Promise<never> {
  let failures = 0;
  return loopRestartingOnError('content', async () => {
    if (!contentDue && !feedBlobsDue) return content.wait(FILE_CHECK_MS);
    const { signal } = contentAbort;
    let retry = false;
    if (contentDue) {
      contentDue = false;
      try {
        await (contentFetch = fetchManifest(signal));
        lastFileCheck = performance.now();
        failures = 0;
      } catch (err) {
        // Stopped by a revoke, which also cancelled what was due.
        if (signal.aborted) return;
        // Refused: the sync revokes.
        if (err instanceof UnauthorisedError) return poll.wake();
        contentDue = true;
        retry = true;
        const message = err instanceof Error ? err.message : String(err);
        state.lastError = `content: ${message}`;
        console.warn('[sf] could not fetch the content', err);
        if (!playback.manifest) status(waiting(message));
      } finally {
        contentFetch = undefined;
      }
    }
    // Even when the manifest could not be fetched: the spots playing wait for these images
    // (settleAfterBlobs), and a manifest that keeps failing must not make every one wait out the data wait.
    if (feedBlobsDue) {
      const batch = [...pendingFeedBlobs];
      pendingFeedBlobs.clear();
      feedBlobsDue = false;
      refreshSnapshotPins();
      try {
        const pass = syncFeedImages(BASE, batch, {
          headers: await deviceHeaders(),
          ...(STALL_OVERRIDE_MS ? { stallMs: STALL_OVERRIDE_MS } : {}),
          pinned: pins,
          signal,
        });
        contentFetch = pass;
        evictDue = await pass;
      } catch (err) {
        if (signal.aborted) return;
        if (err instanceof UnauthorisedError) return poll.wake();
        console.warn('[sf] could not sync feed images', err);
      } finally {
        contentFetch = undefined;
        if (settleAfterBlobs && !pendingFeedBlobs.size) {
          settleAfterBlobs = false;
          settleSources(playback.manifest);
        }
      }
    }
    // Once nothing is pending and the manifest is in, the images a sync sent need no pin of their own: the manifest's
    // snapshots pin those it names. Any they do not name go on the next pass (review of #240, round 2).
    if (incomingFeedBlobs.size && !pendingFeedBlobs.size && !contentDue) {
      refreshSnapshotPins();
      if ([...incomingFeedBlobs].some((sha) => !lastSnapshotPins.has(sha))) feedBlobsDue = true;
      incomingFeedBlobs.clear();
      pins.release('snapshots-incoming');
    }
    if (retry) await content.wait(contentRetryMs(++failures, timing()));
  });
}

/**
 * What a sync reports of a per-source map: only the sources of the manifests held (playing and last
 * good, the playing one's first), and at most MAX_SYNC_SOURCES, so source turnover cannot grow it.
 */
function ofHeldSources(values: Record<string, number>): Record<string, number> {
  const ids = new Set([...Object.keys(playback.manifest?.dataSources ?? {}), ...Object.keys(playback.lastGood?.dataSources ?? {})]);
  return Object.fromEntries([...ids].flatMap((id) => (values[id] === undefined ? [] : [[id, values[id]] as const])).slice(0, MAX_SYNC_SOURCES));
}

/** The heartbeat and play counts up; manifest, snapshots, server time, ticket and commands down. */
async function apiSync(): Promise<void> {
  const { manifest } = playback;
  const batch = await playBatch(now());
  const heldFeed = await heldBlobs(heldSnapshotHashes());
  const output = await displayOutput();
  const req: SyncRequest = {
    seq: batch.seq,
    epoch: batch.epoch,
    player: { version: __SF_PLAYER_VERSION__, ...RELEASE, ...THIS_PLAYER },
    manifest: {
      ...(manifest ? { active: manifest.id } : {}),
      filesMissing: filesMissing(),
      ...(state.fallback ? { fallbackFrom: state.fallback } : {}),
      ...(state.lastGood ? { lastGood: state.lastGood } : {}),
    },
    display: { on: state.displayOn, ...(displayMethods ? { methods: displayMethods } : {}), ...withOverride(), ...(output ? { output } : {}) },
    deviceTime: new Date().toISOString(),
    clock: { offsetMs: clock.offsetMs, trusted: clock.trusted },
    playCounts: batch.counts,
    snapshots: ofHeldSources(heldVersions()),
    dataRejected: ofHeldSources(dataRejections()),
    ...(heldFeed.length ? { blobs: heldFeed.slice(0, MAX_SYNC_BLOBS) } : {}),
    ...(failedRelease ? { failedRelease } : {}),
  };
  const sentAt = Date.now();
  const res = await fetch(`${BASE}/sync`, {
    method: 'POST',
    cache: 'no-store',
    // Never the session cookie a test screen on the CMS's hostname has: the API refuses it.
    credentials: 'omit',
    headers: { ...(await deviceHeaders()), 'content-type': 'application/json' },
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(20_000),
  });
  const receivedAt = Date.now();
  if (res.status === 401) throw new UnauthorisedError();
  if (!res.ok) throw new Error(`sync: HTTP ${res.status}`);
  const parsed = parseSyncResponse(await res.json());
  if (!parsed.ok) throw new Error(`sync: ${parsed.problems.join('; ')}`);
  const r = parsed.value;
  syncTiming.nextSyncS = r.nextSyncS;
  const wasTrusted = clock.trusted;
  synced(r.serverTime, sentAt, receivedAt);
  if (r.epoch === batch.epoch) acknowledgePlays(r.epoch, r.ackSeq);
  settleTickets({ ticket: r.socketTicket });
  state.online = true;
  state.auth = '';
  state.lastSync = new Date(now()).toISOString();
  // Before anything awaits: a display override in this answer must be in place when the display
  // loop next looks, or the first trusted look could switch the panel off and the override on again.
  for (const c of r.commands) command(c);
  // Display hours and any saved override were set aside while the clock was untrusted.
  if (!wasTrusted) display.wake();
  playback.clockMoved();

  await offerSnapshots(r.snapshots, () => playback.manifest, r.desiredManifest);
  // Fallen back from the manifest the sync names, the screen plays the last good one until a newer publish: only the
  // photos its snapshots name are fetched, as the rest would be evicted again after every sync (#460).
  const held = r.desiredManifest === state.fallback ? heldSnapshotHashes() : undefined;
  const incomingBlobs = (r.blobs ?? []).filter((sha) => !held || held.has(sha));
  // Every source of the manifest playing has had its first load: a spot waiting for its feed starts
  // with what there is. Unless its images are on their way: the content worker settles it once they are in.
  if (!incomingBlobs.length) settleSources(playback.manifest);
  await offerChecked(r.checked ?? {});
  const dropped = refreshSnapshotPins();
  for (const sha of incomingBlobs) incomingFeedBlobs.add(sha);
  let superseded = false;
  if (incomingFeedBlobs.size) {
    // Only photos a snapshot still names: one a newer snapshot dropped is not kept while the manifest is on its way (#464).
    const named = namedImages();
    for (const sha of incomingFeedBlobs) if (!named.has(sha)) superseded = incomingFeedBlobs.delete(sha);
    pins.hold('snapshots-incoming', incomingFeedBlobs);
  }
  if (incomingBlobs.length) {
    for (const sha of incomingBlobs) pendingFeedBlobs.add(sha);
    feedBlobsDue = true;
    settleAfterBlobs = true;
  } else if (dropped || evictDue || superseded) {
    feedBlobsDue = true;
  }
  // After the snapshots are kept, so a manifest the content worker adopts has its data.
  const current = state.fallback || playback.manifest?.id;
  if (r.desiredManifest && (r.desiredManifest !== current || filesMissing() > 0 || performance.now() - lastFileCheck > FILE_CHECK_MS)) {
    contentDue = true;
  }
  if (contentDue || feedBlobsDue) content.wake();
  state.syncs++;
}

// Untrusted, the clock cannot tell whether the saved override has ended: it is reported as saved,
// not expired against that clock, so the first answer can clear one the CMS cleared meanwhile
// (the server ignores one that has ended). The first trusted look at the display expires it.
const withOverride = () => {
  const o = clock.trusted ? activeOverride(new Date(now())) : savedOverride();
  return o ? { override: o } : {};
};

/** The sync loop's timing inputs (src/sync-interval.ts). */
const syncTiming = {
  nextSyncS: SOCKET_POLL_MS / 1000,
  ok: false,
  /** When the last pass started (`performance.now()`). */
  at: Number.NEGATIVE_INFINITY,
};
const timing = (): SyncTiming => ({
  api: API,
  ok: syncTiming.ok,
  socketOpen: !!socket?.open,
  nextSyncS: syncTiming.nextSyncS,
  pollMs: POLL_MS,
  pollOverride: POLL_OVERRIDE,
});

/** Wake the sync loop if the last pass was at least the socket-down interval ago. */
function syncSoon(): void {
  if (performance.now() - syncTiming.at >= syncGapMs(timing())) poll.wake();
}

/** Whether the status screen has named the server since the credential was held. */
let namedServer = false;

async function syncLoop(): Promise<never> {
  return loopRestartingOnError('sync', async () => {
    syncTiming.at = performance.now();
    syncTiming.ok = false;
    try {
      if (API && credential) {
        const has = await credential.check();
        // No supervisor to ask, with content playing: keep playing it rather than cover it with a code.
        if (has === 'none' || (has === 'unknown' && !playback.manifest)) await pairScreen();
        else if (has === 'unknown') state.auth = 'no credential';
        else if (has === 'elsewhere' && FROM_SUPERVISOR && (await serverMoved())) location.reload();
        else if (has === 'elsewhere') {
          // Neither sent nor replaced. What is cached keeps playing.
          state.auth = 'paired with another API';
          if (!playback.manifest) status('SignForge\nThis screen is paired with another API than its address names.');
        }
        if (credential.held) {
          // Once, as the credential is first held: the boot's status screen could not yet say which server it is.
          if (!namedServer && !playback.manifest) status(waiting());
          namedServer = true;
          await apiSync();
          syncTiming.ok = true;
        }
      } else {
        await fetchManifest();
        state.online = true;
        state.auth = '';
        state.lastSync = new Date(now()).toISOString();
      }
    } catch (err) {
      if (API) settleTickets({ error: err instanceof UnauthorisedError ? new UnauthorisedSync('sync: not authorised') : err });
      // The sync's own data has gone as far as it will: spots waiting for feeds start with what is stored.
      if (API) settleSources(playback.manifest);
      if (err instanceof UnauthorisedError) {
        // Refused with a credential: revoked. Refused without one cannot happen (no request goes without).
        if (credential?.held) await revoked();
        return;
      }
      state.online = false;
      if (!playback.manifest) status(waiting(err instanceof Error ? err.message : String(err)));
    }
    // The server says when to look; sooner while the socket is down, or after a failure.
    await poll.wait(syncWaitMs(timing()));
  });
}

/** Testing override: an ad hoc playlist of the given spots, replacing the schedule. */
function applyOverrides(m: ScreenManifest): ScreenManifest {
  const ids = query
    .get('spots')
    ?.split(',')
    .filter((id) => m.spots[id]);
  if (!ids?.length && !TRANSITION_OVERRIDE) return m;
  const playlists = { ...m.playlists };
  if (ids?.length) playlists.__test = { id: '__test', name: 'Test', transition: TRANSITION_OVERRIDE ?? { type: 'cut' }, items: ids.map((spot) => ({ spot })) };
  else if (TRANSITION_OVERRIDE) for (const [id, p] of Object.entries(playlists)) playlists[id] = { ...p, transition: TRANSITION_OVERRIDE };
  return { ...m, playlists, ...(ids?.length ? { schedule: [], defaultPlaylist: '__test' } : {}) };
}

/** Runs a data pass now; set once the data loop starts. */
let wakeData = () => {};

// ---------------------------------------------------------------------- boot
async function boot(): Promise<void> {
  if (query.get('debug')) {
    hudEl.style.display = 'block';
    const beat = document.getElementById('heartbeat')!;
    if (query.get('hb') === '1') beat.style.display = 'block';
    if (query.get('hud') === '0') hudEl.style.display = 'none';
    // Testing happens on an OLED panel: never leave debug pixels in one place.
    const corners = [
      { left: '1vmin', top: '1vmin', right: '', bottom: '' },
      { left: '', top: '1vmin', right: '1vmin', bottom: '' },
      { left: '', top: '', right: '1vmin', bottom: '1vmin' },
      { left: '1vmin', top: '', right: '', bottom: '1vmin' },
    ];
    let corner = 0;
    setInterval(() => {
      corner = (corner + 1) % corners.length;
      Object.assign(hudEl.style, corners[corner]);
      Object.assign(beat.style, corners[(corner + 2) % corners.length]);
    }, 60_000);
    setInterval(renderHud, 500);
  }
  requestAnimationFrame(monitor);
  if (SOURCE === 'preview') {
    // No service worker, storage, sync, data loop, display hours or watchdog reload: the CMS page
    // owns what plays, and a reload would lose the draft.
    preview = startPreview({ adopt: (draft) => playback.adoptDraft(draft), status });
    void loopRestartingOnError('playback', () => playback.pass());
    return;
  }
  // Before anything else: the template renderer starts while the player reads its storage (#232).
  openSpareFrame(document.body);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch((e) => console.warn('[sf] no service worker', e));
  state.persistent = await requestPersistence();
  await loadPlays();

  const stored = await loadManifests().catch((err: unknown) => {
    console.warn('[sf] could not read stored manifests', err);
    return {} as Awaited<ReturnType<typeof loadManifests>>;
  });
  // Its files stay until a newer manifest has played, in case the active one plays nothing.
  if (stored.lastGood) playback.restore(stored.lastGood);
  const cached = stored.active ?? stored.lastGood;
  if (cached) {
    // The last good manifest's snapshots too, before any cleanup: their photos are pinned, though it is not the one adopted (#464).
    if (API) await Promise.all([cached, stored.lastGood].map((m) => m && restoreSources(m).catch(() => undefined)));
    playback.adopt(cached);
    refreshSnapshotPins();
  } else status(waiting());

  // If playback stops advancing for far longer than any spot should take, start over.
  setInterval(() => {
    const longest = Math.max(60_000, ...Object.values(playback.manifest?.spots ?? {}).map((s) => s.durationMs));
    if (!state.displayOn) lastProgress = performance.now();
    else if (playback.manifest && performance.now() - lastProgress > longest + 30_000) location.reload();
  }, 10_000);
  // That watchdog runs in the renderer it watches. The supervisor restarts the kiosk when these
  // beats stop (device/pi/supervisor.py). Without a supervisor (the demo in a browser) nobody hears them.
  // A page whose timers run but that draws no frames is a frozen panel: while it should be drawing
  // (panel on, page visible) it beats only after a frame. Asleep or hidden, the browser may stop
  // producing frames by design, so it beats on.
  if (KIND === 'device')
    setInterval(() => {
      if (state.displayOn && document.visibilityState === 'visible' && performance.now() - drewAt > ALIVE_MS) return;
      void beat().catch(() => undefined);
    }, ALIVE_MS);

  void syncLoop();
  if (API) void contentLoop();
  socket?.start();
  // From the API, snapshots come on the sync; static content has no sync, so each source is fetched.
  // Never with the credential: from the API, data comes on the sync.
  if (!API)
    wakeData = startDataLoop(
      BASE,
      () => playback.manifest,
      async (m) => {
        const dropped = refreshSnapshotPins();
        const wanted = [...manifestSnapshotFiles([m, playback.lastGood], liveData)];
        if (wanted.length || dropped || evictDue) {
          evictDue = await syncFeedImages(BASE, wanted, { ...(STALL_OVERRIDE_MS ? { stallMs: STALL_OVERRIDE_MS } : {}), pinned: pins });
        }
      },
    );
  void loopRestartingOnError('playback', () => playback.pass());
  void displayLoop();
}

void boot();
