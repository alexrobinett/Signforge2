/**
 * The runner's HTTP API, inside the container. Only the check Worker's Durable Object reaches it.
 *
 *   GET  /health  { image, browser, network, canary }; it listens only once the browser is up
 *   POST /check   { manifest, html } -> TemplateRuntimeReport; `?startMs=` is the container's start, which the Worker timed
 *   POST /build   { files } -> TemplateBuildResult: submitted source built against the image's toolchain (./build.ts)
 *
 * Every answer has `x-runner-boot`, this process's id: two orgs' checks never share one.
 *
 * Checks and builds wait in one queue and run one at a time. Two things must hold or every one is refused (503), so a broken container never passes a template:
 * - the network is closed: it probes outside hosts, by name and by address, at start and again every
 *   minute, and none may answer;
 * - the check still sees a blocked request: its canary (./check.ts) must be reported, at start.
 */
import { parseTemplateManifest, TEMPLATE_BUDGET, TEMPLATE_SOURCE, type TemplateBuildResult, type TemplateRuntimeReport } from '@signforge/contract';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { launchBrowser } from './browser';
import { buildSource } from './build';
import { canary, checkTemplate } from './check';

export interface RunnerOptions {
  port: number;
  /** The image this runs in, for the report: the Worker passes its digest-pinned reference. */
  image: string;
  /** Outside URLs the container must not reach: one by name, one by IP address (no DNS needed). */
  probeUrls: string[];
  /** How often the network is probed again. Default a minute. */
  probeEveryMs?: number;
  /** Checks and builds it holds at once, running and waiting; one more is refused to retry. Default 4. */
  maxPending?: number;
  /** The node_modules directory submitted source is built against (toolchain.ts). */
  toolchain: string;
}

/** Room for a bundle at its budget, JSON-escaped, and its manifest. */
const MAX_BODY_BYTES = 4 * TEMPLATE_BUDGET.maxBundleBytes;

/** The starter's four files as text, within the size cap: what `/build` takes. Undefined for anything else. */
function sourceFiles(body: unknown): Record<string, string> | undefined {
  const files: unknown = Reflect.get(Object(body), 'files');
  if (typeof files !== 'object' || files === null) return undefined;
  const entries = Object.entries(files);
  const texts = entries.filter((e): e is [string, string] => typeof e[1] === 'string');
  if (texts.length !== TEMPLATE_SOURCE.files.length || !TEMPLATE_SOURCE.files.every((f) => Object.hasOwn(files, f)) || texts.length !== entries.length)
    return undefined;
  return texts.reduce((n, [, t]) => n + Buffer.byteLength(t), 0) <= TEMPLATE_SOURCE.maxBytes ? Object.fromEntries(texts) : undefined;
}

/** Whether `url` answers. Any failure (no DNS, no route, a timeout) is a closed network. */
async function probe(url: string): Promise<{ closed: boolean; detail: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return { closed: false, detail: `${url} answered ${res.status}` };
  } catch (e) {
    const cause = e instanceof Error && e.cause instanceof Error ? `: ${e.cause.message}` : '';
    return { closed: true, detail: `${url} could not be reached (${e instanceof Error ? e.message : String(e)}${cause})` };
  }
}

/** Closed only when no probe answers: a name that does not resolve must not hide an address that does. */
async function probeAll(urls: string[]): Promise<{ closed: boolean; detail: string }> {
  const results = await Promise.all(urls.map(probe));
  const open = results.filter((r) => !r.closed);
  return { closed: !open.length, detail: (open.length ? open : results).map((r) => r.detail).join('; ') };
}

async function readBody(req: IncomingMessage): Promise<string | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const b = Buffer.from(chunk);
    size += b.byteLength;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(b);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
};

export async function startRunner(opts: RunnerOptions): Promise<Server> {
  const browser = await launchBrowser();
  let [network, canaryResult] = await Promise.all([probeAll(opts.probeUrls), canary(browser)]);
  // A network that comes up after start is found within a minute.
  const reprobe = setInterval(() => void probeAll(opts.probeUrls).then((r) => (network = r)), opts.probeEveryMs ?? 60_000);
  reprobe.unref();
  const runner = { image: opts.image, browser: `Chromium ${browser.version()}` };
  const unavailable = () => [
    ...(network.closed ? [] : [`the check container can reach the network (${network.detail}); it must not`]),
    ...(canaryResult.ok ? [] : [`the check did not see its canary's blocked request (it saw: ${canaryResult.problems.join('; ') || 'nothing'})`]),
  ];
  // One job at a time: two 1080p renders at once would slow both past the ready limit, and a build beside a render slows it.
  let queue: Promise<unknown> = Promise.resolve();
  // This container is one org's, so only that org's pushes wait here; a few is plenty.
  const maxPending = opts.maxPending ?? 4;
  let pending = 0;

  /**
   * Read the body, then run `work` on it in the queue, refused while the container must not run it. `work` gets the
   * parsed body and the container's start; undefined from it is a 400 with `wrong`.
   */
  async function queued<T>(req: IncomingMessage, res: ServerResponse, wrong: string, work: (body: unknown, startMs: number) => (() => Promise<T>) | undefined) {
    const reasons = unavailable();
    if (reasons.length) return send(res, 503, { error: reasons.join('; ') });
    const text = await readBody(req);
    if (text === undefined) return send(res, 413, { error: `the body is over ${MAX_BODY_BYTES} bytes` });
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      return send(res, 400, { error: 'the body is not JSON' });
    }
    const startParam = Number(new URL(req.url ?? '/', 'http://runner').searchParams.get('startMs') ?? 0);
    const job = work(body, Number.isFinite(startParam) && startParam > 0 ? startParam : 0);
    if (!job) return send(res, 400, { error: wrong });
    if (pending >= maxPending) {
      res.setHeader('retry-after', '30');
      return send(res, 503, { error: `${maxPending} checks are already queued in this org's container; try again shortly` });
    }
    pending++;
    // Read again when the job starts and when it ends: a probe that answered while it waited or ran means this
    // container must not pass it.
    const run = queue.then(async (): Promise<T | undefined> => {
      if (unavailable().length) return undefined;
      const answer = await job();
      return unavailable().length ? undefined : answer;
    });
    queue = run.catch(() => undefined);
    try {
      const answer = await run;
      if (answer) send(res, 200, answer);
      else send(res, 503, { error: unavailable().join('; ') });
    } finally {
      pending--;
    }
  }

  const check = (req: IncomingMessage, res: ServerResponse) =>
    queued(req, res, 'send { manifest, html }: a template manifest and its built HTML', (body, startMs) => {
      const manifest = parseTemplateManifest(Reflect.get(Object(body), 'manifest'));
      const html: unknown = Reflect.get(Object(body), 'html');
      if (!manifest.ok || typeof html !== 'string') return undefined;
      return async (): Promise<TemplateRuntimeReport> => {
        const started = performance.now();
        const { problems, renders } = await checkTemplate(browser, manifest.value, html);
        return { ok: !problems.length, problems, runner, renders, cost: { startMs, checkMs: Math.round(performance.now() - started) } };
      };
    });

  const build = (req: IncomingMessage, res: ServerResponse) =>
    queued(req, res, `send { files }: ${TEMPLATE_SOURCE.files.join(', ')} as text, at most ${TEMPLATE_SOURCE.maxBytes} bytes in all`, (body, startMs) => {
      const files = sourceFiles(body);
      if (!files) return undefined;
      return async (): Promise<TemplateBuildResult> => {
        const started = performance.now();
        const { problems, built } = await buildSource(files, opts.toolchain);
        return { ok: !problems.length, problems, built, cost: { startMs, buildMs: Math.round(performance.now() - started) } };
      };
    });

  const boot = randomUUID();
  const server = createServer((req, res) => {
    res.setHeader('x-runner-boot', boot);
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { ...runner, network, canary: canaryResult });
    const path = req.method === 'POST' ? req.url?.split('?')[0] : undefined;
    const route = path === '/check' ? check : path === '/build' ? build : undefined;
    if (route) return void route(req, res).catch((e: unknown) => send(res, 500, { error: e instanceof Error ? e.message : String(e) }));
    return send(res, 404, { error: 'GET /health, POST /check or POST /build' });
  });
  let closing = false;
  // A browser that dies (a renderer exploit, the container's memory) fails every later check. Exit,
  // so the container stops and the Worker starts a fresh one for the next check.
  browser.on('disconnected', () => {
    if (closing) return;
    console.error('the browser exited; stopping the runner');
    process.exit(1);
  });
  server.on('close', () => {
    closing = true;
    clearInterval(reprobe);
    void browser.close();
  });
  await new Promise<void>((resolve) => server.listen(opts.port, resolve));
  return server;
}
