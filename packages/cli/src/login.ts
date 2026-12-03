/**
 * `sf login` and `sf logout` (M4-13): the CLI as the first-party public client `sf-cli`, with no
 * secret, a loopback redirect on a port of its own and PKCE (RFC 8252). The person picks the org and
 * the scopes on the consent page; the token response names the org (apps/api's agent grants), and
 * the tokens are kept per API and org (./credentials.ts). An access token is refreshed when it is
 * about to end; `sf logout` revokes the refresh token, which ends the grant. Tokens are never printed.
 *
 * Everything is found from the API's origin, as an MCP client finds it: the resource's metadata
 * (RFC 9728) names the issuer, and the issuer's metadata (RFC 8414) its endpoints.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { z } from 'zod';
import { apiKey, type CredentialStore, type Login } from './credentials';
import { SignedOutError } from './template-push';

const CLIENT_ID = 'sf-cli';
/** Reading, drafting (templates are drafts) and a refresh token; the person may narrow them. */
const SCOPE = 'content:read content:draft offline_access';
/** An access token this close to its end is refreshed before use, so it cannot end mid-push. */
const REFRESH_MARGIN_MS = 60_000;

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const resourceMetadata = z.object({ resource: z.string(), authorization_servers: z.array(z.string()).min(1) });
const serverMetadata = z.object({
  issuer: z.string(),
  // Handed to the person's browser, so a site cannot have it open a file or another app.
  authorization_endpoint: z.url({ protocol: /^https?$/ }),
  token_endpoint: z.string(),
  revocation_endpoint: z.string(),
});
const tokenResponse = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  expires_in: z.number(),
  organization: z.object({ id: z.string(), name: z.string() }),
});

type Endpoints = z.infer<typeof serverMetadata> & { resource: string };

const base64url = (bytes: Buffer) => bytes.toString('base64url');

async function getJson(doFetch: Fetch, url: string): Promise<unknown> {
  const res = await doFetch(url);
  if (!res.ok) throw new Error(`GET ${url}: ${res.status}`);
  return res.json();
}

async function discover(doFetch: Fetch, api: string): Promise<Endpoints> {
  const { resource, authorization_servers } = resourceMetadata.parse(await getJson(doFetch, `${apiKey(api)}/.well-known/oauth-protected-resource/mcp`));
  const issuer = new URL(authorization_servers[0]!);
  const meta = serverMetadata.parse(await getJson(doFetch, `${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`));
  return { ...meta, resource };
}

const form = (doFetch: Fetch, url: string, params: Record<string, string>) =>
  doFetch(url, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) });

/** An OAuth error answer (RFC 6749 §5.2), as far as `revoke` reads it. */
const OAuthError = z.object({ error: z.string() });

/**
 * RFC 7009: revoking the refresh token ends its grant (apps/api's agent grants). The provider answers
 * 400 `invalid_request` (`token not found`, `refresh token revoked`) for a token it no longer holds or
 * has revoked (a revoke sent twice, a member removed, a connection revoked in Settings): that sign-in
 * had already ended. Any other 400, an `invalid_client` or a proxy's, says nothing about the token.
 * Gives why the sign-in may still be live, or nothing once it has ended.
 */
async function revoke(doFetch: Fetch, endpoints: Endpoints, refreshToken: string): Promise<string | undefined> {
  let res: Response;
  try {
    res = await form(doFetch, endpoints.revocation_endpoint, { token: refreshToken, token_type_hint: 'refresh_token', client_id: CLIENT_ID });
  } catch {
    return 'the site did not answer';
  }
  if (res.ok) return undefined;
  // A proxy's or a failing site's answer need not be JSON: then it names no error.
  const error = OAuthError.safeParse(await res.json().catch(() => undefined)).data?.error;
  if (res.status === 400 && error === 'invalid_request') return undefined;
  return `the site answered ${res.status}${error ? ` ${error}` : ''}`;
}

const loginOf = (body: unknown, now: number): { orgId: string; login: Login } => {
  const t = tokenResponse.parse(body);
  return {
    orgId: t.organization.id,
    login: { orgName: t.organization.name, accessToken: t.access_token, refreshToken: t.refresh_token, expiresAt: now + t.expires_in * 1000 },
  };
};

/**
 * Waits on 127.0.0.1, on a port the system picks, for the browser to come back to `/callback` with
 * `state`: the code, once the issuer it names is `issuer` (RFC 9207). Anything else on the port is
 * answered 404 and the wait goes on; a refusal on the consent page ends it. The browser may come
 * back more than once (the CMS's consent page and Better Auth's client each follow the answer), so
 * every callback is answered until `close`.
 */
async function loopback(state: string, issuer: string) {
  let settle!: { resolve: (code: string) => void; reject: (err: Error) => void };
  const code = new Promise<string>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const q = url.searchParams;
    if (url.pathname !== '/callback' || q.get('state') !== state) {
      res.writeHead(404).end();
      return;
    }
    const error = q.get('error');
    const got = q.get('code');
    const signedIn = !error && q.get('iss') === issuer && got;
    res
      .writeHead(signedIn ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', connection: 'close' })
      .end(signedIn ? 'Signed in to SignForge. You can close this tab and go back to the terminal.' : 'Not signed in. You can close this tab.');
    if (signedIn) settle.resolve(got);
    else if (error) settle.reject(new Error(error === 'access_denied' ? 'the sign-in was cancelled' : `the sign-in failed: ${error}`));
    else settle.reject(new Error(`the sign-in came back from ${q.get('iss') ?? 'no issuer'}, not ${issuer}`));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('the sign-in callback is not listening');
  return { redirectUri: `http://127.0.0.1:${address.port}/callback`, code, close: () => server.close() };
}

export interface LoginOptions {
  api: string;
  store: CredentialStore;
  /** Opens the consent page in the person's browser. */
  open: (url: string) => void;
  now: () => number;
  fetch?: Fetch;
  log?: (line: string) => void;
}

/** Signs in to one org at `api` and keeps its tokens, replacing (and revoking) a sign-in to that org already kept. */
export async function login(opts: LoginOptions): Promise<{ orgId: string; orgName: string }> {
  const doFetch = opts.fetch ?? fetch;
  const log = opts.log ?? (() => {});
  const endpoints = await discover(doFetch, opts.api);
  const verifier = base64url(randomBytes(32));
  const state = base64url(randomBytes(16));
  const { redirectUri, code, close } = await loopback(state, endpoints.issuer);
  const authorize = new URL(endpoints.authorization_endpoint);
  authorize.search = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: redirectUri,
    scope: SCOPE,
    state,
    code_challenge: base64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
    resource: endpoints.resource,
  }).toString();
  log(`Opening your browser to sign in. If it does not open, go to:\n  ${authorize}`);
  opts.open(authorize.toString());
  let res: Response;
  try {
    res = await form(doFetch, endpoints.token_endpoint, {
      grant_type: 'authorization_code',
      code: await code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
      client_id: CLIENT_ID,
      resource: endpoints.resource,
    });
  } finally {
    close();
  }
  if (!res.ok) throw new Error(`the sign-in failed: ${res.status} ${await res.text()}`);
  const { orgId, login: signedIn } = loginOf(await res.json(), opts.now());
  const before = opts.store.get(opts.api, orgId);
  opts.store.set(opts.api, orgId, signedIn);
  // Its grant would otherwise stay connected, unused, until it ends idle.
  const notRevoked = before && (await revoke(doFetch, endpoints, before.refreshToken));
  if (notRevoked) log(`note: the previous sign-in to ${before.orgName} could not be revoked: ${notRevoked}`);
  return { orgId, orgName: signedIn.orgName };
}

/**
 * Signs out of `orgId` at `api`, or of every org there: each refresh token revoked, which ends its
 * grant, then forgotten. One the site may still hold (it did not answer, or failed) is kept, with
 * why, so the sign-out can be run again; the other orgs are signed out all the same.
 */
export async function logout(opts: { api: string; orgId?: string; store: CredentialStore; fetch?: Fetch }): Promise<{ signedOut: string[]; kept: string[] }> {
  const doFetch = opts.fetch ?? fetch;
  const logins = Object.entries(opts.store.list(opts.api)).filter(([id]) => opts.orgId === undefined || id === opts.orgId);
  const signedOut: string[] = [];
  const kept: string[] = [];
  if (!logins.length) return { signedOut, kept };
  const endpoints = await discover(doFetch, opts.api);
  for (const [orgId, l] of logins) {
    const notRevoked = await revoke(doFetch, endpoints, l.refreshToken);
    if (notRevoked) {
      kept.push(`${l.orgName}: ${notRevoked}`);
      continue;
    }
    opts.store.delete(opts.api, orgId);
    signedOut.push(l.orgName);
  }
  return { signedOut, kept };
}

/**
 * A live access token for `orgId` at `api`, refreshed (and the new tokens kept) when it is about to
 * end. A sign-in that is gone or no longer refreshes is a `SignedOutError`.
 */
export async function accessToken(opts: { api: string; orgId: string; store: CredentialStore; now: () => number; fetch?: Fetch }): Promise<string> {
  const doFetch = opts.fetch ?? fetch;
  const kept = opts.store.get(opts.api, opts.orgId);
  if (!kept) throw new SignedOutError(opts.api, `not signed in to org ${opts.orgId}`);
  if (kept.expiresAt - opts.now() > REFRESH_MARGIN_MS) return kept.accessToken;
  const endpoints = await discover(doFetch, opts.api);
  const res = await form(doFetch, endpoints.token_endpoint, {
    grant_type: 'refresh_token',
    refresh_token: kept.refreshToken,
    client_id: CLIENT_ID,
    resource: endpoints.resource,
  });
  // The provider refuses a revoked, expired or replayed refresh token with 400 or 401 (RFC 6749 §5.2).
  if (res.status === 400 || res.status === 401) {
    opts.store.delete(opts.api, opts.orgId);
    throw new SignedOutError(opts.api, `the sign-in to ${kept.orgName} has ended`);
  }
  if (!res.ok) throw new Error(`refreshing the sign-in failed: ${res.status} ${await res.text()}`);
  const { login: refreshed } = loginOf(await res.json(), opts.now());
  opts.store.set(opts.api, opts.orgId, refreshed);
  return refreshed.accessToken;
}
