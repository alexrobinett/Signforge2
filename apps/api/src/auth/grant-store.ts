/**
 * Where agent grants are written and ended (./agent-grants.ts's `GrantDeps`), through packages/db's
 * scoped repository, each change with its audit row in one batch, the person as the actor.
 */
import { AGENT_GRANT_IDLE_MS, findMembership, grantOfToken, memberships, refreshTokenStored, scoped, StaleVersionError } from '@signforge/db';
import { effectiveScopes, grantOf, ROLES, type Role, shownClient } from '@signforge/tools';
import type { GrantDeps, HeldGrant } from './agent-grants';

/** A grant's changes come from the CMS: consent and membership changes are a person's. */
const CMS_CLIENT_ID = 'cms';

const isRole = (r: string): r is Role => ROLES.some((role) => role === r);

type Org = ReturnType<typeof scoped>;

/** A grant revoked by `by` (with the provider's tokens), and its audit row saying why. */
const revoking = (org: Org, grant: NonNullable<Awaited<ReturnType<Org['agentGrants']['get']>>>, by: string, detail: Record<string, string>) => [
  ...org.agentGrants.stage.revoke(grant, by, Date.now()).writes,
  ...org.auditLog.stage({
    actorKind: 'user',
    actorId: by,
    clientId: CMS_CLIENT_ID,
    action: 'revoke_agent_grant',
    targetKind: 'agent_grant',
    targetId: grant.id,
    detailJson: JSON.stringify(detail),
  }).writes,
];

/** Revokes a grant its client's own request ended, the agent as the actor, as on its calls. */
async function endedByAgent(d1: D1Database, held: HeldGrant, clientId: string, reason: 'client_revoked' | 'refresh_token_reused') {
  const org = scoped(d1, held.orgId);
  // A change between the read and the batch (another request ending it, a scope change) fails the batch: read it
  // again, so it is revoked once, with one audit row, whatever changed.
  for (;;) {
    const grant = await org.agentGrants.get(held.grantId);
    if (!grant || grant.revokedAt !== null) return;
    const audit = org.auditLog.stage({
      actorKind: 'agent',
      actorId: grant.id,
      clientId,
      action: 'revoke_agent_grant',
      targetKind: 'agent_grant',
      targetId: grant.id,
      detailJson: JSON.stringify({ reason }),
    });
    try {
      await org.commit([...org.agentGrants.stage.revoke(grant, grant.id, Date.now()).writes, ...audit.writes]);
      return;
    } catch (err) {
      if (!(err instanceof StaleVersionError)) throw err;
    }
  }
}

export function grantStore(d1: D1Database): GrantDeps {
  return {
    create: async ({ orgId, userId, clientId, clientName, redirectUri, scopes }) => {
      const membership = await findMembership(d1, orgId, userId);
      if (!membership || !isRole(membership.role)) return { ok: false, refused: 'not_a_member' };
      const org = scoped(d1, orgId);
      // Within the member's role as the org has it now (editorsPublish); the dispatcher caps again on every call.
      const granted = effectiveScopes(await grantOf({ org, role: membership.role, scopes }));
      if (!granted.length) return { ok: false, refused: 'no_scopes' };
      const made = org.agentGrants.stage.insert({
        userId,
        clientId,
        clientName,
        scopesJson: JSON.stringify(granted),
        expiresAt: Date.now() + AGENT_GRANT_IDLE_MS,
      });
      const client = shownClient(clientId, clientName, redirectUri);
      const named = client.name === null ? { clientName: null, redirect: client.redirect } : { clientName: client.name };
      const audit = org.auditLog.stage({
        actorKind: 'user',
        actorId: userId,
        clientId: CMS_CLIENT_ID,
        action: 'create_agent_grant',
        targetKind: 'agent_grant',
        targetId: made.row.id,
        // The client's name only as a page may show it (`shownClient`): a withheld one is null, with where its code goes.
        detailJson: JSON.stringify({ clientId, ...named, scopes: granted }),
      });
      // Held to the batch: a consent that races the member's removal writes no grant, so none outlives the membership
      // (`revokeMember` may have run already), and no code or token is issued for it (review of #422).
      const still = org.members.stage.stillMay(userId, [membership.role], false);
      try {
        await org.commit([...still.writes, ...made.writes, ...audit.writes]);
      } catch (err) {
        if (err instanceof StaleVersionError && err.id === 'member') return { ok: false, refused: 'not_a_member' };
        throw err;
      }
      return { ok: true, grantId: made.row.id, scopes: granted };
    },
    revokeMember: async (orgId, userId, by) => {
      const org = scoped(d1, orgId);
      // In one batch with no version held (#328, review of #422): the member is already gone, so nothing may keep a grant
      // connected. A grant changed meanwhile is revoked all the same; one revoked meanwhile keeps its own audit row alone.
      const detail = JSON.stringify({ reason: 'membership_ended', userId });
      await org.commit(org.agentGrants.stage.revokeAllOf(userId, by, CMS_CLIENT_ID, Date.now(), detail).writes);
    },
    offers: async (userId, requested) => {
      const orgs = await memberships(d1, userId);
      return Promise.all(
        orgs.flatMap(({ orgId, name, role }) =>
          isRole(role) ? [grantOf({ org: scoped(d1, orgId), role, scopes: requested }).then((g) => ({ orgId, name, role, scopes: effectiveScopes(g) }))] : [],
        ),
      );
    },
    orgOfToken: async (accessTokenHash, clientId) => {
      const found = await grantOfToken(d1, { kind: 'access_token', hash: accessTokenHash, clientId });
      return found && { id: found.orgId, name: found.orgName };
    },
    grantOfRefreshToken: (refreshTokenHash, clientId) => grantOfToken(d1, { kind: 'refresh_token', hash: refreshTokenHash, clientId }),
    revokeByClient: (grant, clientId) => endedByAgent(d1, grant, clientId, 'client_revoked'),
    endIfReused: async (grant, clientId, refreshTokenHash) => {
      if (!(await refreshTokenStored(d1, refreshTokenHash))) await endedByAgent(d1, grant, clientId, 'refresh_token_reused');
    },
    revokeUnissued: async (orgId, grantId, by) => {
      const org = scoped(d1, orgId);
      const grant = await org.agentGrants.get(grantId);
      if (grant) await org.commit(revoking(org, grant, by, { reason: 'no_code_issued' }));
    },
  };
}
