// Agent grants and the OAuth provider (M4-04, #109), against the real plugin through the API's routes:
// register, authorize with PKCE, consent with an org, token, refresh, revoke; the grant's org, its
// scopes capped by role and editorsPublish, a removed member's grants ending, and open registration
// kept to public clients. The per-call check is packages/db's agentGrantForToken, which /mcp uses (M4-06).
import { scoped } from '@signforge/db';
import { createExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { grantStore } from '../src/auth/grant-store';
import { counted } from './counting';
import { Client, email, nextIp, ORIGIN, testApp } from './client';
import {
  type App,
  agentToken,
  ALL_SCOPES,
  check,
  authorize,
  consentPage,
  exchange,
  form,
  REDIRECT,
  RESOURCE,
  register,
  registration,
  sha256Base64Url,
  team,
} from './oauth';

afterEach(() => {
  vi.useRealTimers();
});

describe('the OAuth round trip', () => {
  it('registers, authorizes with PKCE, consents with an org, exchanges, refreshes and revokes', async () => {
    const { t, owner, ownerId, org } = await team();
    const clientId = await register(t);
    const { back, verifier } = await authorize(owner, clientId, { organizationId: org.id, scopes: ['content:read', 'content:draft'] });
    expect(back!.origin + back!.pathname).toBe(REDIRECT);
    expect(back!.searchParams.get('iss')).toBe(`${ORIGIN}/api/auth`);
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    expect(tokens.refresh_token).toBeTruthy();

    const live = await check(tokens.access_token);
    expect(live).toMatchObject({ orgId: org.id, userId: ownerId, clientId, clientName: 'Test agent', role: 'owner' });
    expect(JSON.parse(live!.scopesJson)).toEqual(['content:read', 'content:draft']);
    // Created with its audit row, the person as the actor.
    const [created] = (await scoped(env.DB, org.id).auditLog.list({ limit: 50 })).filter((e) => e.action === 'create_agent_grant');
    expect(created).toMatchObject({ actorKind: 'user', actorId: ownerId, clientId: 'cms', targetKind: 'agent_grant', targetId: live!.grantId });
    expect(JSON.parse(created!.detailJson!)).toEqual({ clientId, clientName: 'Test agent', scopes: ['content:read', 'content:draft'] });

    const refreshed = await form(t, '/api/auth/oauth2/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: RESOURCE,
    });
    expect(refreshed.status).toBe(200);
    const next = await refreshed.json<{ access_token: string }>();
    expect(await check(next.access_token)).toMatchObject({ grantId: live!.grantId });

    const revoked = await form(t, '/api/auth/oauth2/revoke', { token: next.access_token, token_type_hint: 'access_token', client_id: clientId });
    expect(revoked.status).toBe(200);
    expect(await check(next.access_token)).toBeUndefined();
  });

  it('stores tokens only as hashes', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { back, verifier } = await authorize(owner, clientId, { organizationId: org.id, scopes: ['content:read'] });
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    const stored = (
      await env.DB.prepare('SELECT token FROM oauthAccessToken UNION ALL SELECT token FROM oauthRefreshToken').all<{ token: string }>()
    ).results.map((r) => r.token);
    expect(stored).not.toContain(tokens.access_token);
    expect(stored).toContain(await sha256Base64Url(tokens.access_token));
  });

  it('Cancel returns access_denied, and writes no grant', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { back } = await authorize(owner, clientId, { accept: false });
    expect(back!.searchParams.get('error')).toBe('access_denied');
    expect(await scoped(env.DB, org.id).agentGrants.list()).toEqual([]);
  });
});

describe('the first-party CLI (sf login, sf logout: M4-13)', () => {
  /** `sf login`'s round trip for sf-cli, on a loopback port of its own (RFC 8252). */
  async function cliLogin() {
    const { t, owner, ownerId, org } = await team();
    const { back, verifier } = await authorize(
      owner,
      'sf-cli',
      { organizationId: org.id, scopes: ['content:read', 'content:draft'] },
      'content:read content:draft offline_access',
    );
    const tokens = await exchange(t, 'sf-cli', back!.searchParams.get('code')!, verifier);
    return { t, ownerId, org, tokens: tokens as typeof tokens & { organization: unknown } };
  }

  it("names the grant's org in each token response, so the CLI keeps its tokens per org", async () => {
    const { t, org, tokens } = await cliLogin();
    expect(tokens.organization).toEqual({ id: org.id, name: 'Grants Co' });
    const refreshed = await form(t, '/api/auth/oauth2/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: 'sf-cli',
      resource: RESOURCE,
    });
    expect(refreshed.status).toBe(200);
    expect(await refreshed.json()).toMatchObject({ organization: { id: org.id, name: 'Grants Co' } });
  });

  it('ends the grant when the client revokes its refresh token, audited as the agent', async () => {
    const { t, org, tokens } = await cliLogin();
    const grant = (await check(tokens.access_token))!;
    const revoked = await form(t, '/api/auth/oauth2/revoke', { token: tokens.refresh_token, token_type_hint: 'refresh_token', client_id: 'sf-cli' });
    expect(revoked.status).toBe(200);
    expect(await check(tokens.access_token)).toBeUndefined();
    expect(await scoped(env.DB, org.id).agentGrants.connected()).toEqual([]);
    const [ended] = (await scoped(env.DB, org.id).auditLog.list({ limit: 50 })).filter((e) => e.action === 'revoke_agent_grant');
    expect(ended).toMatchObject({ actorKind: 'agent', actorId: grant.grantId, clientId: 'sf-cli', targetId: grant.grantId });
    expect(JSON.parse(ended!.detailJson!)).toEqual({ reason: 'client_revoked' });
    // The refresh is refused too.
    const again = await form(t, '/api/auth/oauth2/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: 'sf-cli',
      resource: RESOURCE,
    });
    expect(again.status).toBe(400);
  });

  it('leaves the grant to its owner when another client names the token, or the client revokes only an access token', async () => {
    const { t, org, tokens } = await cliLogin();
    const other = await register(t);
    expect((await form(t, '/api/auth/oauth2/revoke', { token: tokens.refresh_token, token_type_hint: 'refresh_token', client_id: other })).status).toBe(200);
    expect((await form(t, '/api/auth/oauth2/revoke', { token: tokens.access_token, token_type_hint: 'access_token', client_id: 'sf-cli' })).status).toBe(200);
    expect(await scoped(env.DB, org.id).agentGrants.connected()).toHaveLength(1);
  });
});

describe('a reused refresh token (#779, RFC 9700 §4.14.2)', () => {
  const refresh = (t: App, clientId: string, token: string) =>
    form(t, '/api/auth/oauth2/token', { grant_type: 'refresh_token', refresh_token: token, client_id: clientId, resource: RESOURCE });

  /** A grant of `clientId`'s for `c` in `orgId`, and its tokens. */
  async function grantIn(t: App, c: Client, clientId: string, orgId: string) {
    const { back, verifier } = await authorize(c, clientId, { organizationId: orgId, scopes: ['content:read'] });
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    return { tokens, grantId: (await check(tokens.access_token))!.grantId };
  }

  /** One client's grants for the owner in two orgs. */
  async function twoOrgs() {
    const { t, owner, org } = await team();
    const other = await owner.createOrg('Other Co');
    const clientId = await register(t);
    return {
      t,
      owner,
      clientId,
      a: { org, ...(await grantIn(t, owner, clientId, org.id)) },
      b: { org: other, ...(await grantIn(t, owner, clientId, other.id)) },
    };
  }

  const revokeAudit = async (orgId: string) => (await scoped(env.DB, orgId).auditLog.list({ limit: 50 })).filter((e) => e.action === 'revoke_agent_grant');

  /** `grant` ended for the reuse: its tokens refused, gone from Settings, and one audit row as the agent saying why. */
  async function endedForReuse(t: App, clientId: string, orgId: string, grantId: string, latest: { access_token: string; refresh_token: string }) {
    expect(await check(latest.access_token)).toBeUndefined();
    expect((await refresh(t, clientId, latest.refresh_token)).status).toBe(400);
    expect(await scoped(env.DB, orgId).agentGrants.connected()).toEqual([]);
    const audit = await revokeAudit(orgId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorKind: 'agent', actorId: grantId, clientId, targetKind: 'agent_grant', targetId: grantId });
    expect(JSON.parse(audit[0]!.detailJson!)).toEqual({ reason: 'refresh_token_reused' });
  }

  /** `grant` untouched: its access token live, its refresh token refreshing, listed, and no revoke audit row. */
  async function stillConnected(t: App, clientId: string, orgId: string, grantId: string, tokens: { access_token: string; refresh_token: string }) {
    expect(await check(tokens.access_token)).toMatchObject({ grantId });
    expect((await refresh(t, clientId, tokens.refresh_token)).status).toBe(200);
    expect((await scoped(env.DB, orgId).agentGrants.connected()).map((c) => c.grant.id)).toContain(grantId);
    expect(await revokeAudit(orgId)).toEqual([]);
  }

  it("on a refresh ends only that token's grant, and says so; the client's grant in another org keeps working", async () => {
    const { t, clientId, a, b } = await twoOrgs();
    const rotated = await refresh(t, clientId, a.tokens.refresh_token);
    expect(rotated.status).toBe(200);
    const latest = await rotated.json<{ access_token: string; refresh_token: string }>();
    expect((await refresh(t, clientId, a.tokens.refresh_token)).status).toBe(400);
    await endedForReuse(t, clientId, a.org.id, a.grantId, latest);
    await stillConnected(t, clientId, b.org.id, b.grantId, b.tokens);
  });

  it("on a revocation ends only that token's grant, and says so", async () => {
    const { t, clientId, a, b } = await twoOrgs();
    const latest = await (await refresh(t, clientId, a.tokens.refresh_token)).json<{ access_token: string; refresh_token: string }>();
    await form(t, '/api/auth/oauth2/revoke', { token: a.tokens.refresh_token, token_type_hint: 'refresh_token', client_id: clientId });
    await endedForReuse(t, clientId, a.org.id, a.grantId, latest);
    await stillConnected(t, clientId, b.org.id, b.grantId, b.tokens);
  });

  it('on a revocation that names its token with a Bearer scheme, as the provider accepts it', async () => {
    const { t, clientId, a, b } = await twoOrgs();
    const latest = await (await refresh(t, clientId, a.tokens.refresh_token)).json<{ access_token: string; refresh_token: string }>();
    await form(t, '/api/auth/oauth2/revoke', { token: `Bearer ${a.tokens.refresh_token}`, token_type_hint: 'refresh_token', client_id: clientId });
    await endedForReuse(t, clientId, a.org.id, a.grantId, latest);
    await stillConnected(t, clientId, b.org.id, b.grantId, b.tokens);
  });

  it('on a refresh whose grant type the provider reads more loosely than it is spelled', async () => {
    const { t, clientId, a, b } = await twoOrgs();
    const latest = await (await refresh(t, clientId, a.tokens.refresh_token)).json<{ access_token: string; refresh_token: string }>();
    await form(t, '/api/auth/oauth2/token', { grant_type: ' refresh_token ', refresh_token: a.tokens.refresh_token, client_id: clientId, resource: RESOURCE });
    await endedForReuse(t, clientId, a.org.id, a.grantId, latest);
    await stillConnected(t, clientId, b.org.id, b.grantId, b.tokens);
  });

  /** A grant rotated once, and its first refresh token deleted, as the provider deletes a reused token's family. */
  async function familyDeleted() {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { tokens, grantId } = await grantIn(t, owner, clientId, org.id);
    const latest = await (await refresh(t, clientId, tokens.refresh_token)).json<{ access_token: string; refresh_token: string }>();
    const presented = await sha256Base64Url(tokens.refresh_token);
    await env.DB.prepare('DELETE FROM oauthRefreshToken WHERE token = ?').bind(presented).run();
    return { t, org, clientId, grant: { grantId, orgId: org.id }, presented, latest };
  }

  it('ends the grant with a token a rotation issued after the family was deleted', async () => {
    // `latest` stands for a rotation that landed between the provider's delete and the hook: the grant still holds it.
    const { t, org, clientId, grant, presented, latest } = await familyDeleted();
    await grantStore(env.DB).endIfReused(grant, clientId, presented);
    await endedForReuse(t, clientId, org.id, grant.grantId, latest);
  });

  it('ends the grant once, with one audit row, when two presentations of the token end it at once', async () => {
    const { org, clientId, grant, presented } = await familyDeleted();
    // The other presentation revokes the grant between this one's read and its batch.
    const { bindings } = counted(() => grantStore(env.DB).endIfReused(grant, clientId, presented));
    await grantStore(bindings.DB).endIfReused(grant, clientId, presented);
    expect(await revokeAudit(org.id)).toHaveLength(1);
    expect(await scoped(env.DB, org.id).agentGrants.connected()).toEqual([]);
  });

  it('ends the grant once, with one audit row, when its scopes change between the read and the batch', async () => {
    const { org, clientId, grant, presented } = await familyDeleted();
    const scope = scoped(env.DB, org.id);
    const { bindings } = counted(async () => {
      const row = (await scope.agentGrants.get(grant.grantId))!;
      await scope.commit(scope.agentGrants.stage.update(row, { scopesJson: JSON.stringify(['content:read', 'content:draft']) }, row.rowVersion).writes);
    });
    await grantStore(bindings.DB).endIfReused(grant, clientId, presented);
    expect(await revokeAudit(org.id)).toHaveLength(1);
    expect(await scope.agentGrants.connected()).toEqual([]);
  });

  it('on a revocation naming two tokens, acts on the grant of the one the provider revokes', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const named = await grantIn(t, owner, clientId, org.id);
    const other = await grantIn(t, owner, clientId, org.id);
    const revoked = await form(t, '/api/auth/oauth2/revoke', {
      token: named.tokens.refresh_token,
      refresh_token: other.tokens.refresh_token,
      token_type_hint: 'refresh_token',
      client_id: clientId,
    });
    expect(revoked.status).toBe(200);
    expect((await revokeAudit(org.id)).map((e) => e.targetId)).toEqual([named.grantId]);
    expect(await check(other.tokens.access_token)).toMatchObject({ grantId: other.grantId });
    expect((await refresh(t, clientId, other.tokens.refresh_token)).status).toBe(200);
    expect((await scoped(env.DB, org.id).agentGrants.connected()).map((c) => c.grant.id)).toEqual([other.grantId]);
  });

  it("leaves the client's other grant in the same org connected", async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const first = await grantIn(t, owner, clientId, org.id);
    const second = await grantIn(t, owner, clientId, org.id);
    await refresh(t, clientId, first.tokens.refresh_token);
    expect((await refresh(t, clientId, first.tokens.refresh_token)).status).toBe(400);
    expect(await check(second.tokens.access_token)).toMatchObject({ grantId: second.grantId });
    expect((await refresh(t, clientId, second.tokens.refresh_token)).status).toBe(200);
    expect((await scoped(env.DB, org.id).agentGrants.connected()).map((c) => c.grant.id)).toEqual([second.grantId]);
  });

  it('does not end the grant for an expired refresh token', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { tokens, grantId } = await grantIn(t, owner, clientId, org.id);
    // A copy of the grant's refresh token that expired long ago, as one kept past its 30 days.
    const expired = 'expired-refresh-token';
    await env.DB.prepare(
      `INSERT INTO oauthRefreshToken (id, token, clientId, userId, referenceId, resources, scopes, expiresAt, createdAt)
       SELECT 'expired', ?, clientId, userId, referenceId, resources, scopes, '2000-01-01T00:00:00.000Z', createdAt FROM oauthRefreshToken WHERE token = ?`,
    )
      .bind(await sha256Base64Url(expired), await sha256Base64Url(tokens.refresh_token))
      .run();
    expect((await refresh(t, clientId, expired)).status).toBe(400);
    await stillConnected(t, clientId, org.id, grantId, tokens);
  });

  it('changes neither grant when another client presents the token, on a refresh or a revocation', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const otherId = await register(t);
    const mine = await grantIn(t, owner, clientId, org.id);
    const theirs = await grantIn(t, owner, otherId, org.id);
    const latest = await (await refresh(t, clientId, mine.tokens.refresh_token)).json<{ access_token: string; refresh_token: string }>();
    expect((await refresh(t, otherId, mine.tokens.refresh_token)).status).toBe(400);
    expect((await form(t, '/api/auth/oauth2/revoke', { token: mine.tokens.refresh_token, token_type_hint: 'refresh_token', client_id: otherId })).status).toBe(
      200,
    );
    await stillConnected(t, clientId, org.id, mine.grantId, latest);
    await stillConnected(t, otherId, org.id, theirs.grantId, theirs.tokens);
  });
});

describe("a grant's org and scopes", () => {
  it("works in the org chosen at consent only, not the session's active org", async () => {
    const { t, owner, org } = await team();
    // A second org, now the session's active one.
    const other = await owner.createOrg('Other Co');
    expect((await owner.session()).body.organization).toMatchObject({ id: other.id });
    const clientId = await register(t);
    const { back, verifier } = await authorize(owner, clientId, { organizationId: org.id, scopes: ['content:read'] });
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    expect(await check(tokens.access_token)).toMatchObject({ orgId: org.id });
    expect(await scoped(env.DB, other.id).agentGrants.list()).toEqual([]);
  });

  it('is refused for an org the person is not a member of', async () => {
    const { t, editor } = await team();
    const stranger = new Client(t);
    await stranger.signIn(email('stranger'));
    const theirs = await stranger.createOrg('Not Yours');
    const clientId = await register(t);
    expect(await authorize(editor, clientId, { organizationId: theirs.id, scopes: ['content:read'] })).toMatchObject({ status: 403 });
    expect(await scoped(env.DB, theirs.id).agentGrants.list()).toEqual([]);
  });

  it("keeps an owner's content:publish, and stores an editor's without it while editors may not publish", async () => {
    const { t, owner, editor, org } = await team();
    expect((await owner.tool('update_org_settings', { editorsPublish: false })).status).toBe(200);
    const asked = ['content:read', 'content:draft', 'content:publish'];
    /** The grant's scopes, and the scope the provider's token response states: always the same. */
    const scopesOf = async (c: Client) => {
      const clientId = await register(t);
      const { back, verifier } = await authorize(c, clientId, { organizationId: org.id, scopes: asked });
      const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
      return { grant: JSON.parse((await check(tokens.access_token))!.scopesJson), token: tokens.scope.split(' ').sort() };
    };
    expect(await scopesOf(owner)).toEqual({ grant: asked, token: [...asked, 'offline_access'].sort() });
    expect(await scopesOf(editor)).toEqual({ grant: ['content:read', 'content:draft'], token: ['content:draft', 'content:read', 'offline_access'] });
  });

  it('keeps only the scopes the client asked for', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    // The client asked for content:read only; a body naming more gets no more.
    const { back, verifier } = await authorize(
      owner,
      clientId,
      { organizationId: org.id, scopes: ['content:read', 'org:manage'] },
      'content:read offline_access',
    );
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    expect(tokens.scope.split(' ').sort()).toEqual(['content:read', 'offline_access']);
    expect(JSON.parse((await check(tokens.access_token))!.scopesJson)).toEqual(['content:read']);
  });
});

describe('consent that grants nothing', () => {
  it('is refused with 400, writes no grant, and gives the client no code', async () => {
    const { t, owner, editor, org } = await team();
    expect((await owner.tool('update_org_settings', { editorsPublish: false })).status).toBe(200);
    const cases: [Client, string[], string][] = [
      // No scope chosen: the provider would otherwise fall back to everything the client asked for.
      [owner, [], ALL_SCOPES],
      // Only scopes the client did not ask for.
      [owner, ['org:manage'], 'content:read offline_access'],
      // Only one the role does not allow now.
      [editor, ['content:publish'], ALL_SCOPES],
    ];
    for (const [c, scopes, asked] of cases) {
      const clientId = await register(t);
      expect(await authorize(c, clientId, { organizationId: org.id, scopes }, asked), JSON.stringify(scopes)).toMatchObject({ status: 400, back: undefined });
    }
    expect(await scoped(env.DB, org.id).agentGrants.list()).toEqual([]);
  });
});

describe("the provider's own consent route", () => {
  it('is refused, and leaves no consent, code or token behind', async () => {
    const { t, owner } = await team();
    const clientId = await register(t);
    const { oauthQuery } = await consentPage(owner, clientId);
    const res = await owner.post('/api/auth/oauth2/consent', { accept: true, oauth_query: oauthQuery });
    expect(res.status).toBe(404);
    const rows = await env.DB.prepare(
      "SELECT (SELECT count(*) FROM oauthConsent WHERE clientId = ?1) + (SELECT count(*) FROM oauthAccessToken WHERE clientId = ?1) + (SELECT count(*) FROM verification WHERE value LIKE '%authorization_code%' AND value LIKE '%' || ?1 || '%') AS n",
    )
      .bind(clientId)
      .first<{ n: number }>();
    expect(rows!.n).toBe(0);
  });
});

describe("the provider's routes around the grant", () => {
  it("refuses a signed-in person's client management, so no confidential client exists, and writes nothing", async () => {
    const { owner } = await team();
    const clients = async () => (await env.DB.prepare('SELECT count(*) AS n FROM oauthClient').first<{ n: number }>())!.n;
    const before = await clients();
    const confidential = { client_name: 'Secretive', redirect_uris: ['https://evil.test/cb'], token_endpoint_auth_method: 'client_secret_post' };
    for (const [path, body] of [
      ['/api/auth/oauth2/create-client', confidential],
      ['/api/auth/oauth2/update-client', { client_id: 'sf-cli', update: { token_endpoint_auth_method: 'client_secret_post' } }],
      ['/api/auth/oauth2/client/rotate-secret', { client_id: 'sf-cli' }],
      ['/api/auth/oauth2/delete-client', { client_id: 'sf-cli' }],
    ] as const) {
      expect((await owner.post(path, body)).status, path).toBe(404);
    }
    expect(await clients()).toBe(before);
    expect(await env.DB.prepare("SELECT tokenEndpointAuthMethod FROM oauthClient WHERE clientId = 'sf-cli'").first()).toEqual({
      tokenEndpointAuthMethod: 'none',
    });
  });

  it('refuses a person widening their consent past the grant', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    await authorize(owner, clientId, { organizationId: org.id, scopes: ['content:read'] });
    const consent = await env.DB.prepare('SELECT id, scopes FROM oauthConsent WHERE clientId = ?').bind(clientId).first<{ id: string; scopes: string }>();
    const res = await owner.post('/api/auth/oauth2/update-consent', { id: consent!.id, update: { scopes: ['content:read', 'content:publish', 'org:manage'] } });
    expect(res.status).toBe(404);
    expect(await env.DB.prepare('SELECT scopes FROM oauthConsent WHERE id = ?').bind(consent!.id).first()).toEqual({ scopes: consent!.scopes });
  });
});

describe('a consent the provider gives no code for', () => {
  it('revokes the grant it wrote, so no grant without tokens is left (prompt=login, signed in before the query)', async () => {
    const { t, owner, ownerId, org } = await team();
    const clientId = await register(t);
    const verifier = crypto.randomUUID() + crypto.randomUUID();
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: REDIRECT,
      scope: ALL_SCOPES,
      state: 'st',
      code_challenge: await sha256Base64Url(verifier),
      code_challenge_method: 'S256',
      resource: RESOURCE,
      prompt: 'login',
    });
    const res = await owner.get(`/api/auth/oauth2/authorize?${params}`, { accept: 'text/html' });
    const signIn = new URL(res.headers.get('location') ?? (await res.json<{ url: string }>()).url, ORIGIN);
    // The provider's login page is the consent page, which sends a signed-out person through sign-in.
    expect(signIn.pathname).toBe('/connect');
    // The page is skipped and the signed query consented to with the old session.
    const decided = await owner.post('/api/auth/agent-grants/consent', {
      oauth_query: signIn.search.slice(1),
      accept: true,
      organizationId: org.id,
      scopes: ['content:read'],
    });
    const answer = new URL((await decided.json<{ url: string }>()).url, ORIGIN);
    expect(answer.searchParams.has('code')).toBe(false);
    const grants = await scoped(env.DB, org.id).agentGrants.list();
    expect(grants).toHaveLength(1);
    expect(grants[0]).toMatchObject({ revokedBy: ownerId, revokedAt: expect.any(Number) });
    const [audit] = (await scoped(env.DB, org.id).auditLog.list({ limit: 50 })).filter((e) => e.action === 'revoke_agent_grant');
    expect(JSON.parse(audit!.detailJson!)).toEqual({ reason: 'no_code_issued' });
  });
});

describe('consent from another site', () => {
  it('is refused with a foreign Origin or none, and writes no grant (CSRF, limitation 15)', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { oauthQuery } = await consentPage(owner, clientId);
    const body = JSON.stringify({ oauth_query: oauthQuery, accept: true, organizationId: org.id, scopes: ['content:read'] });
    for (const origin of ['https://evil.test', undefined]) {
      const res = await t.app.request(
        `${ORIGIN}/api/auth/agent-grants/consent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: owner.cookie, 'cf-connecting-ip': owner.ip, ...(origin ? { origin } : {}) },
          body,
        },
        env,
        createExecutionContext(),
      );
      expect(res.status, String(origin)).toBe(403);
    }
    expect(await scoped(env.DB, org.id).agentGrants.list()).toEqual([]);
  });
});

describe("the consent page's request", () => {
  it("names the client, the host its code goes to, and each of the person's orgs with the scopes it may offer there", async () => {
    const { t, owner, editor, org } = await team();
    expect((await owner.tool('update_org_settings', { editorsPublish: false })).status).toBe(200);
    const own = await editor.createOrg('Editor Owns This');
    const clientId = await register(t);
    const { oauthQuery } = await consentPage(editor, clientId);
    const res = await editor.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`);
    expect(res.status).toBe(200);
    const body = await res.json<{ client: unknown; user: { email: string }; orgs: { orgId: string; name: string; role: string; scopes: string[] }[] }>();
    expect(body.client).toEqual({ id: clientId, name: 'Test agent', verified: false, redirect: { kind: 'web', host: '127.0.0.1:33418' } });
    // By name. An editor while editors may not publish: no content:publish, and no org:manage.
    expect(body.orgs).toEqual([
      { orgId: own.id, name: 'Editor Owns This', role: 'owner', scopes: ['content:read', 'content:draft', 'content:publish', 'screens:manage', 'org:manage'] },
      { orgId: org.id, name: 'Grants Co', role: 'editor', scopes: ['content:read', 'content:draft', 'screens:manage'] },
    ]);
  });

  it("withholds an unverified app's scheme that reads as SignForge's (the lists: client-names.test.ts)", async () => {
    const { t, owner } = await team();
    const redirect = 'signforge://SignForge-CLI/callback';
    const clientId = await register(t, { client_name: 'Test agent', redirect_uris: [redirect] });
    const { oauthQuery } = await consentPage(owner, clientId, ALL_SCOPES, redirect);
    const body = await (await owner.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`)).json<{
      client: { name: string | null; redirect: unknown };
    }>();
    expect(body.client).toMatchObject({ name: 'Test agent', redirect: { kind: 'app', target: null } });
  });

  it('marks the first-party CLI as verified', async () => {
    const { owner } = await team();
    // sf-cli's registered loopback callback, on the port this run picked (RFC 8252).
    const { oauthQuery } = await consentPage(owner, 'sf-cli', ALL_SCOPES, 'http://127.0.0.1:40123/callback');
    const body = await (await owner.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`)).json<{ client: unknown }>();
    expect(body.client).toEqual({ id: 'sf-cli', name: 'SignForge CLI', verified: true, redirect: { kind: 'web', host: '127.0.0.1:40123' } });
  });

  it('offers only what the client asked for', async () => {
    const { t, owner, org } = await team();
    const clientId = await register(t);
    const { oauthQuery } = await consentPage(owner, clientId, 'content:read offline_access');
    const body = await (await owner.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`)).json<{
      orgs: { orgId: string; scopes: string[] }[];
    }>();
    expect(body.orgs).toEqual([expect.objectContaining({ orgId: org.id, scopes: ['content:read'] })]);
  });

  it('is refused for a query that is not signed, or signed for other parameters, and for no session', async () => {
    const { t, owner } = await team();
    const clientId = await register(t);
    const { oauthQuery } = await consentPage(owner, clientId);
    const forged = new URLSearchParams(oauthQuery);
    forged.set('redirect_uri', 'https://evil.test/cb');
    for (const q of [forged.toString(), `client_id=${clientId}&scope=content%3Aread`]) {
      expect((await owner.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: q })}`)).status, q).toBe(400);
    }
    expect((await new Client(t).get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`)).status).toBe(401);
  });
});

describe("a consent's audit row", () => {
  it('names the client only as a page may: a withheld name is null, with where its code goes', async () => {
    const { t, owner, org } = await team();
    for (const name of ['SI6NFOR6E', 'Claude Code (signforge)']) {
      const clientId = await register(t, { client_name: name });
      expect((await authorize(owner, clientId, { organizationId: org.id, scopes: ['content:read'] })).back?.searchParams.get('code')).toBeTruthy();
    }
    const rows = (await scoped(env.DB, org.id).auditLog.list({ limit: 100 })).filter((e) => e.action === 'create_agent_grant');
    const details = rows.map((e) => JSON.parse(e.detailJson ?? '{}'));
    expect(details).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ clientName: null, redirect: { kind: 'web', host: '127.0.0.1:33418' } }),
        expect.objectContaining({ clientName: 'Claude Code (signforge)' }),
      ]),
    );
    expect(rows.map((e) => e.detailJson).join()).not.toContain('SI6NFOR6E');
  });
});

describe('a membership ending', () => {
  it("revokes the member's grants in that org, with their tokens, audited as the person who removed them", async () => {
    const { t, owner, ownerId, editor, editorMemberId, org } = await team();
    const clientId = await register(t);
    const { back, verifier } = await authorize(editor, clientId, { organizationId: org.id, scopes: ['content:read'] });
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    const live = await check(tokens.access_token);
    expect(live).toBeDefined();

    await owner.ok('/api/auth/organization/remove-member', { memberIdOrEmail: editorMemberId });
    expect(await check(tokens.access_token)).toBeUndefined();
    expect(await scoped(env.DB, org.id).agentGrants.get(live!.grantId)).toMatchObject({ revokedBy: ownerId });
    // The refresh token went with it: the client must ask a person again.
    const refreshed = await form(t, '/api/auth/oauth2/token', {
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: clientId,
      resource: RESOURCE,
    });
    expect(refreshed.status).toBe(400);
    const [audit] = (await scoped(env.DB, org.id).auditLog.list({ limit: 50 })).filter((e) => e.action === 'revoke_agent_grant');
    expect(audit).toMatchObject({ actorKind: 'user', actorId: ownerId, targetKind: 'agent_grant', targetId: live!.grantId });
  });

  it('refuses a code the member was given before the removal, once removed', async () => {
    const { t, owner, editor, editorMemberId, org } = await team();
    const clientId = await register(t);
    const { back, verifier } = await authorize(editor, clientId, { organizationId: org.id, scopes: ['content:read'] });
    await owner.ok('/api/auth/organization/remove-member', { memberIdOrEmail: editorMemberId });
    const res = await form(t, '/api/auth/oauth2/token', {
      grant_type: 'authorization_code',
      code: back!.searchParams.get('code')!,
      code_verifier: verifier,
      redirect_uri: REDIRECT,
      client_id: clientId,
      resource: RESOURCE,
    });
    expect(res.status).toBe(400);
  });

  it('revokes them when the member leaves, too', async () => {
    const { t, editor, editorId, org } = await team();
    const clientId = await register(t);
    const { back, verifier } = await authorize(editor, clientId, { organizationId: org.id, scopes: ['content:read'] });
    const tokens = await exchange(t, clientId, back!.searchParams.get('code')!, verifier);
    const { grantId } = (await check(tokens.access_token))!;
    await editor.ok('/api/auth/organization/leave', { organizationId: org.id });
    expect(await check(tokens.access_token)).toBeUndefined();
    expect(await scoped(env.DB, org.id).agentGrants.get(grantId)).toMatchObject({ revokedBy: editorId, revokedAt: expect.any(Number) });
  });
});

describe('a membership ending while one of its grants changes (#328, review of #422)', () => {
  /** Two grants of the editor's, each with a live token. */
  async function twoGrants() {
    const { t, owner, ownerId, editor, editorId, editorMemberId, org } = await team();
    const tokens = [await agentToken(t, editor, org.id, ['content:read']), await agentToken(t, editor, org.id, ['content:read', 'content:draft'])];
    const grantIds = await Promise.all(tokens.map(async ({ access_token }) => (await check(access_token))!.grantId));
    return { t, owner, ownerId, editorId, editorMemberId, org, tokens, grantIds };
  }
  const revokeAudit = async (orgId: string) =>
    (await scoped(env.DB, orgId).auditLog.list({ limit: 200 })).filter((e) => e.action === 'revoke_agent_grant').map((e) => e.targetId);

  it('revokes a grant changed just before, with every other, one audit row each', async () => {
    const { ownerId, editorId, org, tokens, grantIds } = await twoGrants();
    const scope = scoped(env.DB, org.id);
    // A scope change commits as the revoke's batch is sent: no version is held, so it is revoked all the same.
    const changed = counted(async () => {
      const grant = (await scope.agentGrants.get(grantIds[0]!))!;
      await scope.commit(scope.agentGrants.stage.update(grant, { scopesJson: JSON.stringify(['content:read', 'content:draft']) }, grant.rowVersion).writes);
    });
    await grantStore(changed.bindings.DB).revokeMember(org.id, editorId, ownerId);
    for (const id of grantIds) expect(await scope.agentGrants.get(id)).toMatchObject({ revokedAt: expect.any(Number), revokedBy: ownerId });
    for (const { access_token } of tokens) expect(await check(access_token)).toBeUndefined();
    expect((await revokeAudit(org.id)).toSorted()).toEqual([...grantIds].sort());
  });

  it('leaves a grant revoked just before as it is, with its one audit row, and revokes the rest', async () => {
    const { owner, ownerId, editorId, org, tokens, grantIds } = await twoGrants();
    const scope = scoped(env.DB, org.id);
    const revokedFirst = counted(() => owner.ok('/api/tools/revoke_agent_grant', { grantId: grantIds[0] }));
    await grantStore(revokedFirst.bindings.DB).revokeMember(org.id, editorId, ownerId);
    expect(await scope.agentGrants.get(grantIds[1]!)).toMatchObject({ revokedAt: expect.any(Number), revokedBy: ownerId });
    for (const { access_token } of tokens) expect(await check(access_token)).toBeUndefined();
    // The one the owner revoked keeps its own row; no second.
    expect((await revokeAudit(org.id)).toSorted()).toEqual([...grantIds].sort());
    // Running again finds none connected: it writes nothing more.
    await grantStore(env.DB).revokeMember(org.id, editorId, ownerId);
    expect(await revokeAudit(org.id)).toHaveLength(2);
  });

  it('revokes a member with many grants in one batch of six statements, whatever their number', async () => {
    const { ownerId, editorId, org } = await twoGrants();
    const scope = scoped(env.DB, org.id);
    for (let i = 0; i < 40; i++)
      await scope.commit(
        scope.agentGrants.stage.insert({
          userId: editorId,
          clientId: `many-${i}`,
          clientName: null,
          scopesJson: '["content:read"]',
          expiresAt: Date.now() + 60_000,
        }).writes,
      );
    const many = counted();
    await grantStore(many.bindings.DB).revokeMember(org.id, editorId, ownerId);
    expect(await scope.agentGrants.unrevokedFor(editorId)).toEqual([]);
    expect(await revokeAudit(org.id)).toHaveLength(42);
    // Measured: one batch, the audit rows, four deletes (tokens, refresh tokens, consents, codes) and the marking, each
    // one statement however many grants; no read. A new statement fails this on purpose: look at the budget, then raise it.
    expect(many.result()).toEqual({ statements: 6, queries: 1, rpcs: [] });
  });

  it('writes no grant for a consent that races the removal: refused as not a member, so no code or token is issued', async () => {
    const { t, owner, editorId, editorMemberId, org } = await twoGrants();
    const clientId = await register(t);
    const removed = counted(() => owner.ok('/api/auth/organization/remove-member', { memberIdOrEmail: editorMemberId }));
    expect(
      await grantStore(removed.bindings.DB).create({
        orgId: org.id,
        userId: editorId,
        clientId,
        clientName: 'Test agent',
        redirectUri: REDIRECT,
        scopes: ['content:read'],
      }),
    ).toEqual({ ok: false, refused: 'not_a_member' });
    expect((await scoped(env.DB, org.id).agentGrants.connected({ userId: editorId })).filter((g) => g.grant.clientId === clientId)).toEqual([]);
  });
});

describe('client registration', () => {
  /** Each refusal's words, by why the name is refused. */
  const REFUSED = {
    hides: 'client_name must not contain control, format, bidirectional or invisible characters',
    blank: 'client_name must not be blank',
    long: 'client_name must be at most 80 characters',
  };
  /** What registering under `name` is refused for, or its status if it is not refused. */
  const refusalOf = async (t: App, name: string) => {
    const res = await registration(t, { client_name: name });
    if (res.status !== 400) return res.status;
    const { error, error_description: why } = (await res.json()) as { error: string; error_description: string };
    expect(error, JSON.stringify(name)).toBe('invalid_client_metadata');
    return Object.entries(REFUSED).find(([, words]) => words === why)?.[0] ?? why;
  };

  it('refuses a blank name, one too long for the heading, and characters that hide text (the lists: client-names.test.ts)', async () => {
    const t = testApp();
    for (const [name, why] of [
      ['\u00A0', 'blank'],
      ['A'.repeat(81), 'long'],
      ['Sign\u3164Forge', 'hides'],
    ] as const) {
      expect(await refusalOf(t, name), JSON.stringify(name)).toBe(why);
    }
  });

  it("registers a name that reads as SignForge's: registration is not the place", async () => {
    expect(await refusalOf(testApp(), 'SignForge CLI')).toBe(201);
  });

  it('refuses a confidential client, or one that names no method', async () => {
    const t = testApp();
    for (const method of ['client_secret_post', 'client_secret_basic', undefined]) {
      const res = await t.app.request(
        `${ORIGIN}/api/auth/oauth2/register`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': nextIp() },
          body: JSON.stringify({
            client_name: 'Secretive',
            redirect_uris: ['https://evil.test/cb'],
            ...(method ? { token_endpoint_auth_method: method } : {}),
          }),
        },
        env,
        createExecutionContext(),
      );
      expect(res.status, String(method)).toBe(400);
    }
  });

  it('offers no client_credentials grant, and S256 PKCE only', async () => {
    const t = testApp();
    const meta = await (await t.app.request(`${ORIGIN}/api/auth/.well-known/oauth-authorization-server`, {}, env, createExecutionContext())).json<{
      grant_types_supported: string[];
      code_challenge_methods_supported: string[];
    }>();
    expect(meta.grant_types_supported).toEqual(['authorization_code', 'refresh_token']);
    expect(meta.code_challenge_methods_supported).toEqual(['S256']);
  });

  it('is rate-limited per address', async () => {
    // Better Auth's limiter counts on Date.now: a fixed clock keeps every attempt in one window.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 23, 12) });
    const t = testApp();
    const ip = nextIp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const res = await t.app.request(
        `${ORIGIN}/api/auth/oauth2/register`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'cf-connecting-ip': ip },
          body: JSON.stringify({ client_name: `Flood ${i}`, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' }),
        },
        env,
        createExecutionContext(),
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
  });
});

describe("the consent page's name for a client", () => {
  it('withholds a name that reads as SignForge, and shows Claude Code with its server named after it (the lists: client-names.test.ts)', async () => {
    const { t, owner } = await team();
    for (const [name, shown] of [
      ['SI6NFOR6E', null],
      ['Claude Code (signforge)', 'Claude Code (signforge)'],
    ] as const) {
      const { oauthQuery } = await consentPage(owner, await register(t, { client_name: name }));
      const body = await (await owner.get(`/api/auth/agent-grants/request?${new URLSearchParams({ oauth_query: oauthQuery })}`)).json<{
        client: { name: string | null; verified: boolean };
      }>();
      expect(body.client, name).toMatchObject({ name: shown, verified: false });
    }
  });
});
