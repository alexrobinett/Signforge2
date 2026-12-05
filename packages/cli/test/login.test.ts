// `sf login`, `sf logout` and `sf template push --org` (M4-13) against a fake SignForge: its OAuth
// endpoints as the API's provider answers them, and /mcp's two template tools. The browser is a
// fetch of the loopback callback, so the run waits only on requests, never on a clock.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TemplateManifest } from '@signforge/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { CredentialStore, type Login } from '../src/credentials';
import { accessToken, login, logout } from '../src/login';
import { pushOrgTemplate, SignedOutError, TemplatePushError } from '../src/template-push';

const API = 'http://cms.test';
const NOW = 1_800_000_000_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const store = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-login-'));
  dirs.push(dir);
  return new CredentialStore(join(dir, 'signforge', 'credentials.json'));
};
const kept = (n: number, expiresAt = NOW + 3_600_000): Login => ({ orgName: `Org ${n}`, accessToken: `at-${n}`, refreshToken: `rt-${n}`, expiresAt });

type Call = { url: string; method: string; body: URLSearchParams };

/** What the provider answers a revoke of a token it no longer holds. */
const TOKEN_NOT_FOUND = { error: 'invalid_request', error_description: 'token not found' };

/**
 * The API's OAuth side: metadata, a code for the PKCE challenge it was shown, tokens naming org
 * `org_1`, refresh and revoke. `revoke` answers by refresh token: a status, a response, or no answer at all.
 */
function fakeApi(opts: { refresh?: number; revoke?: Record<string, number | Response | 'no answer'>; authorize?: string; tokenAfter?: Promise<unknown> } = {}) {
  const calls: Call[] = [];
  let challenge = '';
  let issued = 0;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const tokens = () => {
    issued++;
    return json({ access_token: `at-new-${issued}`, refresh_token: `rt-new-${issued}`, expires_in: 3600, organization: { id: 'org_1', name: 'Harbour Co' } });
  };
  const fetch = async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const body = new URLSearchParams(typeof init?.body === 'string' || init?.body instanceof URLSearchParams ? init.body : undefined);
    calls.push({ url: url.pathname, method: init?.method ?? 'GET', body });
    switch (url.pathname) {
      case '/.well-known/oauth-protected-resource/mcp':
        return json({ resource: `${API}/mcp`, authorization_servers: [`${API}/api/auth`] });
      case '/.well-known/oauth-authorization-server/api/auth':
        return json({
          issuer: `${API}/api/auth`,
          authorization_endpoint: opts.authorize ?? `${API}/api/auth/oauth2/authorize`,
          token_endpoint: `${API}/api/auth/oauth2/token`,
          revocation_endpoint: `${API}/api/auth/oauth2/revoke`,
        });
      case '/api/auth/oauth2/token':
        if (body.get('grant_type') === 'refresh_token') return opts.refresh ? json({ error: 'invalid_grant' }, opts.refresh) : tokens();
        await opts.tokenAfter;
        if (createHash('sha256').update(body.get('code_verifier')!).digest('base64url') !== challenge) return json({ error: 'invalid_grant' }, 400);
        return tokens();
      case '/api/auth/oauth2/revoke': {
        const answer = opts.revoke?.[body.get('token')!] ?? 200;
        if (answer === 'no answer') throw new TypeError('fetch failed');
        if (answer instanceof Response) return answer;
        return answer === 400 ? json(TOKEN_NOT_FOUND, 400) : new Response(null, { status: answer });
      }
      default:
        return new Response('not found', { status: 404 });
    }
  };
  /**
   * The person's browser: shown the consent page, they allow, and it follows the redirect to the
   * CLI's loopback. `differ` changes the redirect, as another page or process on the machine might.
   */
  const browser = async (authorizeUrl: string, differ: { path?: string; state?: string; iss?: string } = {}) => {
    const q = new URL(authorizeUrl).searchParams;
    challenge = q.get('code_challenge')!;
    const back = new URL(q.get('redirect_uri')!);
    if (differ.path) back.pathname = differ.path;
    back.search = new URLSearchParams({ code: 'the-code', state: differ.state ?? q.get('state')!, iss: differ.iss ?? `${API}/api/auth` }).toString();
    return globalThis.fetch(back);
  };
  return { fetch, calls, browser };
}

describe('the token store', () => {
  it('is mode 0600 in a 0700 folder, and keeps a login per API and org', () => {
    const s = store();
    s.set(API, 'org_1', kept(1));
    s.set(`${API}/`, 'org_2', kept(2));
    s.set('http://other.test', 'org_1', kept(3));
    expect(statSync(s.path).mode & 0o777).toBe(0o600);
    expect(statSync(join(s.path, '..')).mode & 0o777).toBe(0o700);
    expect(s.list(API)).toEqual({ org_1: kept(1), org_2: kept(2) });
    expect(s.get('http://other.test', 'org_1')).toEqual(kept(3));
    s.delete(API, 'org_1');
    expect(s.list(API)).toEqual({ org_2: kept(2) });
    expect(s.get('http://other.test', 'org_1')).toEqual(kept(3));
  });

  it('makes a folder already open to others 0700 on the next write', () => {
    const s = store();
    mkdirSync(join(s.path, '..'));
    chmodSync(join(s.path, '..'), 0o755);
    s.set(API, 'org_1', kept(1));
    expect(statSync(join(s.path, '..')).mode & 0o777).toBe(0o700);
  });

  it('makes a file left readable by others 0600 again on the next write', () => {
    const s = store();
    s.set(API, 'org_1', kept(1));
    writeFileSync(s.path, readFileSync(s.path), { mode: 0o644 });
    s.set(API, 'org_2', kept(2));
    expect(statSync(s.path).mode & 0o777).toBe(0o600);
  });
});

describe('sf login', () => {
  it('signs in with PKCE on a loopback port, and keeps the tokens under the org the person chose', async () => {
    const api = fakeApi();
    const s = store();
    const lines: string[] = [];
    let opened = '';
    const browsed: Promise<Response>[] = [];
    const signedIn = await login({
      api: API,
      store: s,
      fetch: api.fetch,
      now: () => NOW,
      log: (l) => lines.push(l),
      open: (url) => {
        opened = url;
        browsed.push(api.browser(url));
      },
    });
    expect(signedIn).toEqual({ orgId: 'org_1', orgName: 'Harbour Co' });
    expect((await browsed[0]!).status).toBe(200);
    const q = new URL(opened).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      client_id: 'sf-cli',
      response_type: 'code',
      code_challenge_method: 'S256',
      scope: 'content:read content:draft offline_access',
      resource: `${API}/mcp`,
    });
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(s.get(API, 'org_1')).toEqual({ orgName: 'Harbour Co', accessToken: 'at-new-1', refreshToken: 'rt-new-1', expiresAt: NOW + 3_600_000 });
    // No token in anything it says.
    expect(lines.join('\n')).not.toMatch(/at-new|rt-new/);
  });

  it('answers the browser each time it comes back, until the code is exchanged', async () => {
    let both!: (statuses: number[]) => void;
    const answered = new Promise<number[]>((resolve) => {
      both = resolve;
    });
    // The token endpoint answers only once the browser's second visit has been answered.
    const api = fakeApi({ tokenAfter: answered });
    const twice = async (url: string) => {
      const first = await api.browser(url);
      const again = await fetch(first.url);
      both([first.status, again.status]);
    };
    await login({ api: API, store: store(), fetch: api.fetch, now: () => NOW, open: (url) => void twice(url) });
    expect(await answered).toEqual([200, 200]);
  });

  it('revokes the sign-in it replaces for the same org', async () => {
    const api = fakeApi();
    const s = store();
    s.set(API, 'org_1', kept(1));
    await login({ api: API, store: s, fetch: api.fetch, now: () => NOW, open: (url) => void api.browser(url) });
    const revoked = api.calls.filter((c) => c.url === '/api/auth/oauth2/revoke');
    expect(revoked.map((c) => Object.fromEntries(c.body))).toEqual([{ token: 'rt-1', token_type_hint: 'refresh_token', client_id: 'sf-cli' }]);
    expect(s.get(API, 'org_1')?.refreshToken).toBe('rt-new-1');
  });

  it.each([
    ['another state', { state: 'not-the-state' }],
    ['another path', { path: '/elsewhere' }],
  ])('answers a callback with %s 404, and signs in on the real one', async (_, differ) => {
    const api = fakeApi();
    const s = store();
    const answers: Promise<number>[] = [];
    await login({
      api: API,
      store: s,
      fetch: api.fetch,
      now: () => NOW,
      open: (url) => {
        answers.push(
          api.browser(url, differ).then(async (stray) => {
            await api.browser(url);
            return stray.status;
          }),
        );
      },
    });
    expect(await answers[0]).toBe(404);
    expect(s.get(API, 'org_1')?.refreshToken).toBe('rt-new-1');
  });

  it('refuses a callback from another issuer, and asks for no token', async () => {
    const api = fakeApi();
    const s = store();
    const signIn = login({ api: API, store: s, fetch: api.fetch, now: () => NOW, open: (url) => void api.browser(url, { iss: 'https://evil.test' }) });
    await expect(signIn).rejects.toThrow('the sign-in came back from https://evil.test, not http://cms.test/api/auth');
    expect(api.calls.filter((c) => c.url === '/api/auth/oauth2/token')).toEqual([]);
    expect(s.list(API)).toEqual({});
  });

  it('opens no authorize URL that is not http or https', async () => {
    const api = fakeApi({ authorize: 'file:///etc/passwd' });
    let opened = false;
    const signIn = login({ api: API, store: store(), fetch: api.fetch, now: () => NOW, open: () => (opened = true) });
    await expect(signIn).rejects.toThrow();
    expect(opened).toBe(false);
  });

  it('ends with the reason when the person cancels on the consent page', async () => {
    const api = fakeApi();
    const cancel = (url: string) => {
      const q = new URL(url).searchParams;
      const back = new URL(q.get('redirect_uri')!);
      back.search = new URLSearchParams({ error: 'access_denied', state: q.get('state')! }).toString();
      void fetch(back);
    };
    await expect(login({ api: API, store: store(), fetch: api.fetch, now: () => NOW, open: cancel })).rejects.toThrow('the sign-in was cancelled');
  });
});

describe('a push’s access token', () => {
  it('is the kept one while it has more than a minute left', async () => {
    const api = fakeApi();
    const s = store();
    s.set(API, 'org_1', kept(1, NOW + 61_000));
    expect(await accessToken({ api: API, orgId: 'org_1', store: s, now: () => NOW, fetch: api.fetch })).toBe('at-1');
    expect(api.calls).toEqual([]);
  });

  it('is refreshed, and the new tokens kept, within a minute of its end', async () => {
    const api = fakeApi();
    const s = store();
    s.set(API, 'org_1', kept(1, NOW + 60_000));
    expect(await accessToken({ api: API, orgId: 'org_1', store: s, now: () => NOW, fetch: api.fetch })).toBe('at-new-1');
    const refresh = api.calls.find((c) => c.url === '/api/auth/oauth2/token')!;
    expect(Object.fromEntries(refresh.body)).toEqual({ grant_type: 'refresh_token', refresh_token: 'rt-1', client_id: 'sf-cli', resource: `${API}/mcp` });
    expect(s.get(API, 'org_1')).toMatchObject({ refreshToken: 'rt-new-1', expiresAt: NOW + 3_600_000 });
  });

  it('says to sign in again when the refresh is refused, and forgets the dead sign-in', async () => {
    const api = fakeApi({ refresh: 400 });
    const s = store();
    s.set(API, 'org_1', kept(1, NOW - 1));
    const refused = accessToken({ api: API, orgId: 'org_1', store: s, now: () => NOW, fetch: api.fetch });
    await expect(refused).rejects.toBeInstanceOf(SignedOutError);
    await expect(refused).rejects.toThrow('the sign-in to Org 1 has ended: sign in again with `sf login --api http://cms.test`');
    expect(s.get(API, 'org_1')).toBeUndefined();
  });
});

describe('sf logout', () => {
  it('revokes each refresh token at the API, forgets the sign-in, and the next push says to sign in again', async () => {
    const api = fakeApi();
    const s = store();
    s.set(API, 'org_1', kept(1));
    s.set(API, 'org_2', kept(2));
    s.set('http://other.test', 'org_1', kept(3));
    expect(await logout({ api: API, orgId: 'org_1', store: s, fetch: api.fetch })).toEqual({ signedOut: ['Org 1'], kept: [] });
    expect(await logout({ api: API, store: s, fetch: api.fetch })).toEqual({ signedOut: ['Org 2'], kept: [] });
    expect(api.calls.filter((c) => c.url === '/api/auth/oauth2/revoke').map((c) => c.body.get('token'))).toEqual(['rt-1', 'rt-2']);
    expect(s.list(API)).toEqual({});
    expect(s.get('http://other.test', 'org_1')).toEqual(kept(3));
    await expect(accessToken({ api: API, orgId: 'org_1', store: s, now: () => NOW, fetch: api.fetch })).rejects.toThrow(
      'not signed in to org org_1: sign in again with `sf login --api http://cms.test`',
    );
  });

  it('forgets a sign-in the site had already ended, and signs out of the next org too', async () => {
    // The provider no longer holds rt-1: signed out before, removed from the org, or revoked in Settings.
    const api = fakeApi({ revoke: { 'rt-1': 400 } });
    const s = store();
    s.set(API, 'org_1', kept(1));
    s.set(API, 'org_2', kept(2));
    expect(await logout({ api: API, store: s, fetch: api.fetch })).toEqual({ signedOut: ['Org 1', 'Org 2'], kept: [] });
    expect(api.calls.filter((c) => c.url === '/api/auth/oauth2/revoke').map((c) => c.body.get('token'))).toEqual(['rt-1', 'rt-2']);
    expect(s.list(API)).toEqual({});
  });

  it('keeps, and names, a sign-in the site did not answer for or failed on, and signs out of the rest', async () => {
    const api = fakeApi({ revoke: { 'rt-1': 503, 'rt-2': 'no answer' } });
    const s = store();
    s.set(API, 'org_1', kept(1));
    s.set(API, 'org_2', kept(2));
    s.set(API, 'org_3', kept(3));
    expect(await logout({ api: API, store: s, fetch: api.fetch })).toEqual({
      signedOut: ['Org 3'],
      kept: ['Org 1: the site answered 503', 'Org 2: the site did not answer'],
    });
    expect(s.list(API)).toEqual({ org_1: kept(1), org_2: kept(2) });
  });

  it('keeps, and names, a sign-in the site refused for another reason than an ended token', async () => {
    const api = fakeApi({
      revoke: {
        'rt-1': new Response(JSON.stringify({ error: 'invalid_client', error_description: 'client not found' }), { status: 400 }),
        'rt-2': new Response('<html><body>400 Bad Request</body></html>', { status: 400, headers: { 'content-type': 'text/html' } }),
      },
    });
    const s = store();
    s.set(API, 'org_1', kept(1));
    s.set(API, 'org_2', kept(2));
    s.set(API, 'org_3', kept(3));
    expect(await logout({ api: API, store: s, fetch: api.fetch })).toEqual({
      signedOut: ['Org 3'],
      kept: ['Org 1: the site answered 400 invalid_client', 'Org 2: the site answered 400'],
    });
    expect(s.list(API)).toEqual({ org_1: kept(1), org_2: kept(2) });
  });
});

describe('sf template push --org', () => {
  const manifest = { id: 'card', version: '1.0.0' } as unknown as TemplateManifest;
  const html = '<!doctype html><h1>hi</h1>';
  const sources = { 'main.ts': 'x' };
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const rpc = (result: unknown) => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { headers: { 'content-type': 'application/json' } });

  /** /mcp's template tools, and the bucket the signed PUTs go to; `held` are files the org has already. */
  function fakeMcp(opts: { held?: string[]; status?: number; refusal?: unknown } = {}) {
    const seen: { tool?: string; args?: any; auth?: string | null; put?: string; body?: string }[] = [];
    const fetch = async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      if (url.hostname === 'bucket.test') {
        seen.push({ put: url.pathname.slice(1), body: new TextDecoder().decode(init?.body as Uint8Array) });
        return new Response(null, { status: 200 });
      }
      const { params } = JSON.parse(String(init?.body));
      seen.push({ tool: params.name, args: params.arguments, auth: new Headers(init?.headers).get('authorization') });
      if (opts.status) return new Response('{"error":"invalid_token"}', { status: opts.status });
      if (params.name === 'create_template_upload') {
        const files = [params.arguments.bundle.sha256, params.arguments.sources.sha256].filter((s: string) => !opts.held?.includes(s));
        return rpc({
          structuredContent: {
            uploads: files.map((s: string) => ({ sha256: s, method: 'PUT', url: `http://bucket.test/${s}`, headers: { 'content-type': 'x' } })),
          },
        });
      }
      if (opts.refusal) return rpc({ isError: true, structuredContent: opts.refusal });
      return rpc({
        structuredContent: {
          template: {},
          version: {
            id: 'tpv_1',
            key: 'org_1/card@1.0.0',
            status: 'draft',
            checkReport: { runtime: { ok: true, renders: [{ orientation: 'landscape', readyMs: 140, frames: { count: 60, longestMs: 20 } }] } },
          },
          changed: true,
        },
      });
    };
    return { fetch, seen };
  }

  it('asks for uploads, PUTs the files the org lacks, and registers a draft with its runtime report', async () => {
    const mcp = fakeMcp({ held: [sha(JSON.stringify(sources))] });
    const lines: string[] = [];
    const r = await pushOrgTemplate({ api: `${API}/`, accessToken: 'at-1', manifest, html, sources, fetch: mcp.fetch, log: (l) => lines.push(l) });
    expect(r).toEqual({ key: 'org_1/card@1.0.0', templateVersionId: 'tpv_1', status: 'draft', changed: true });
    expect(mcp.seen).toEqual([
      {
        tool: 'create_template_upload',
        args: { bundle: { sha256: sha(html), size: html.length }, sources: { sha256: sha(JSON.stringify(sources)), size: JSON.stringify(sources).length } },
        auth: 'Bearer at-1',
      },
      { put: sha(html), body: html },
      { tool: 'register_template_version', args: { manifest, bundleId: sha(html), sourcesId: sha(JSON.stringify(sources)) }, auth: 'Bearer at-1' },
    ]);
    expect(lines).toContain('org_1/card@1.0.0 registered, draft');
    expect(lines).toContain('runtime check passed: landscape ready in 140 ms');
  });

  it('says to sign in again when /mcp refuses the token', async () => {
    const mcp = fakeMcp({ status: 401 });
    const push = pushOrgTemplate({ api: API, accessToken: 'at-1', manifest, html, sources, fetch: mcp.fetch });
    await expect(push).rejects.toBeInstanceOf(SignedOutError);
    await expect(push).rejects.toThrow('sign in again with `sf login --api http://cms.test`');
  });

  it("gives a refused registration's code, message and each problem", async () => {
    const refusal = { error: 'invalid_input', message: 'the template failed its checks', details: [{ path: 'runtime', message: 'requested https://x.test' }] };
    const mcp = fakeMcp({ refusal });
    const push = pushOrgTemplate({ api: API, accessToken: 'at-1', manifest, html, sources, fetch: mcp.fetch });
    await expect(push).rejects.toBeInstanceOf(TemplatePushError);
    await expect(push).rejects.toThrow(
      'register_template_version: invalid_input: the template failed its checks\n  - {"path":"runtime","message":"requested https://x.test"}',
    );
  });
});
