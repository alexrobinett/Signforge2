/**
 * Connection tools (docs/backend-plan.md, Connectors). A connection is an account an org
 * connected at a provider, which provider data sources read through. A member connects one with
 * OAuth 2.0: `start_connection` gives the provider's authorize URL, with a `state` that only the
 * URL holds and a PKCE challenge; the provider sends the browser back to the API's callback,
 * which runs `finish_connection` with the state and code. The state finds the authorization in
 * the caller's org only, for the member who started it, once, within 10 minutes. The grant is
 * sealed by the API (`Connectors`) and no tool ever returns it. A connection is shown by its nickname; its account's
 * address (for Google, an email address) only to those who may connect accounts (#726).
 */
import type { OrgScope, Staged } from '@signforge/db';
import { z } from 'zod';
import { sha256Hex } from './dispatch';
import { page } from './paging';
import { type Actor, type Connectors, defineTool, isAgent, notFound, type Role, type Scope, ToolError } from './tool';
import { type connectionOutput, outputs } from './outputs';
import { inputs } from './inputs';

/** How long an authorization waits for its callback. */
const AUTHORIZATION_MS = 10 * 60_000;

type ConnectionRow = NonNullable<Awaited<ReturnType<OrgScope['connections']['get']>>>;

/** Whether the caller sees an account's address: whoever may connect one (`start_connection`), so never an agent. */
const seesAccount = (caller: { actor: Actor; role: Role; scopes: readonly Scope[] }) =>
  !isAgent(caller.actor) && caller.role !== 'viewer' && caller.scopes.includes('content:draft');

const viewOf = (c: ConnectionRow, account: boolean): z.infer<typeof connectionOutput> => ({
  id: c.id,
  provider: c.provider,
  nickname: c.nickname,
  account: account ? c.account : null,
  scopes: z.array(z.string()).parse(JSON.parse(c.scopesJson)),
  status: c.status,
  expiresAt: c.expiresAt,
  lastError: c.lastError,
  createdBy: c.createdBy,
  createdAt: c.createdAt,
  updatedAt: c.updatedAt,
});

/** A new connection's nickname when none was given: its provider and the lowest number no other has, never its account. */
async function defaultNickname(org: OrgScope, provider: string) {
  const taken = new Set((await org.connections.list()).map((c) => c.nickname));
  const name = provider
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  let n = 1;
  while (taken.has(`${name} ${n}`)) n++;
  return `${name} ${n}`;
}

async function requireConnection(org: OrgScope, connectionId: string) {
  const row = await org.connections.get(connectionId);
  if (!row) throw notFound('connection', connectionId);
  return row;
}

/** 32 random bytes, base64url: the `state` of one authorization. */
function newState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

const NOT_PENDING = 'no pending authorization has this state: it was finished already, ran out, or was started by someone else. Start again';

const listConnections = defineTool({
  name: 'list_connections',
  description:
    "List the organization's connected accounts (Google, Square, ...), ordered by id, a page at a time, and the providers this deployment can connect. Credentials are never shown. Returns { connections, providers, next }.",
  scope: 'content:read',
  minRole: 'viewer',
  mutates: false,
  partialAgents: "an agent sees a connection's nickname, never its account's address (#726)",
  needs: ['connectors'],
  input: inputs.list_connections,
  output: outputs.list_connections,
  example: {},
  handler: async ({ org, input, actor, role, scopes, services: { connectors } }) => {
    const { rows, next } = page(await org.connections.list(), (c) => [c.id], input);
    const account = seesAccount({ actor, role, scopes });
    return { connections: rows.map((c) => viewOf(c, account)), providers: [...connectors.providers], next };
  },
});

const startConnection = defineTool({
  name: 'start_connection',
  description:
    'Connect an account at a provider, or reconnect one (connectionId) whose grant the provider refused. Returns { authorizeUrl, expiresAt }: send the person to authorizeUrl to sign in at the provider and approve; the provider brings them back to SignForge, which finishes the connection. Only the person who started it can finish it, once, before expiresAt (10 minutes).',
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  // An account at a provider is a person's choice, and the provider sends a browser back to finish it.
  people: true,
  needs: ['connectors'],
  input: inputs.start_connection,
  output: outputs.start_connection,
  example: { provider: 'google' },
  target: (input, output) =>
    input.connectionId ? { kind: 'connection', id: input.connectionId } : output && { kind: 'connection_authorization', id: output.authorizationId },
  handler: async ({ org, actor, input, write, services: { connectors } }) => {
    if (!connectors.providers.includes(input.provider))
      throw new ToolError(
        'invalid_input',
        `${input.provider} cannot be connected here; this deployment connects: ${connectors.providers.join(', ') || 'none'}`,
      );
    if (input.connectionId) {
      const existing = await requireConnection(org, input.connectionId);
      if (existing.provider !== input.provider) throw new ToolError('invalid_input', `connection ${existing.id} is a ${existing.provider} connection`);
    }
    const now = Date.now();
    write(org.connections.authorizations.stage.deleteExpired(now));
    const state = newState();
    const stateHash = await sha256Hex(state);
    const { authorizeUrl, verifierSealed } = await connectors.begin(input.provider, { orgId: org.orgId, stateHash }, state);
    const row = write(
      await org.connections.authorizations.stage.insert({
        provider: input.provider,
        connectionId: input.connectionId ?? null,
        nickname: input.nickname ?? null,
        stateHash,
        verifierSealed,
        actorKind: actor.kind,
        actorId: actor.id,
        expiresAt: now + AUTHORIZATION_MS,
      }),
    );
    return { authorizationId: row.id, authorizeUrl, expiresAt: row.expiresAt };
  },
});

const finishConnection = defineTool({
  name: 'finish_connection',
  description:
    "Finish an authorization start_connection began, with the state and code the provider sent back (the API's callback route calls this; a person does not). Refused unless the caller started it, in this organization, within 10 minutes, and it was not finished before. Returns { connection }.",
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  // An account at a provider is a person's choice, and the provider sends a browser back to finish it.
  people: true,
  needs: ['connectors'],
  input: inputs.finish_connection,
  output: outputs.finish_connection,
  example: { oauthState: 'example-state-from-the-callback', code: 'example-code' },
  // No output when the provider refused the code: the authorization was used up, with nothing to name.
  target: (_input, output) => (output ? { kind: 'connection', id: output.connection.id } : undefined),
  handler: async ({ org, actor, role, scopes, input, write, onDiscard, services: { connectors } }) => {
    const pending = await org.connections.authorizations.byState(await sha256Hex(input.oauthState), Date.now());
    if (!pending || pending.actorKind !== actor.kind || pending.actorId !== actor.id) throw new ToolError('not_found', NOT_PENDING);
    write(org.connections.authorizations.stage.consume(pending.id));
    // A new connection's id is made when it is staged, for the grant to be sealed to; it is written only once the provider granted it.
    let fresh: Staged<ConnectionRow> | undefined;
    let target: ConnectionRow;
    if (pending.connectionId) target = await requireConnection(org, pending.connectionId);
    else {
      fresh = org.connections.stage.insert({
        provider: pending.provider,
        nickname: pending.nickname ?? (await defaultNickname(org, pending.provider)),
        account: '',
        scopesJson: '[]',
        status: 'active',
        createdBy: actor.id,
      });
      target = fresh.row;
    }
    let grant: Awaited<ReturnType<Connectors['finish']>>;
    try {
      grant = await connectors.finish(pending.provider, pending, input.code, { orgId: org.orgId, id: target.id });
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      // The state works once, refused or not: commit using it up, audited with the refusal.
      // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument.
      throw new ToolError(e.code, e.message, e.details, true, { cause: e });
    }
    // Not stored if this call loses (a twin callback for the same state committed first): revoke it then, its token
    // only, as the account may have granted other connections that same authorization.
    onDiscard(() => connectors.revoke(pending.provider, { orgId: org.orgId, id: target.id, externalId: grant.externalId }, grant.credentialsSealed, 'token'));
    if (fresh) write(fresh);
    // Its sources failed while it needed reconnecting, backing off for hours: poll them now.
    else write(org.dataSources.stage.pollAgain(target.id));
    const connection = write(
      org.connections.stage.update(target, {
        account: grant.account,
        externalId: grant.externalId,
        scopesJson: JSON.stringify(grant.scopes),
        credentialsSealed: grant.credentialsSealed,
        expiresAt: grant.expiresAt,
        status: 'active',
        lastError: null,
        ...(pending.connectionId && pending.nickname ? { nickname: pending.nickname } : {}),
      }),
    );
    return { connection: viewOf(connection, seesAccount({ actor, role, scopes })) };
  },
  // Another finish of the same state committed first.
  refuseFailedCommit: async ({ org, input }) =>
    (await org.connections.authorizations.byState(await sha256Hex(input.oauthState), Date.now())) ? undefined : new ToolError('not_found', NOT_PENDING),
});

const renameConnection = defineTool({
  name: 'rename_connection',
  description: 'Give a connection a new nickname, which everyone sees it as. Returns { connection }.',
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  // Who may rename it is who may see its account's address and connect it: people.
  people: true,
  input: inputs.rename_connection,
  output: outputs.rename_connection,
  example: { connectionId: 'con_example', nickname: 'Front desk calendar' },
  target: (input) => ({ kind: 'connection', id: input.connectionId }),
  handler: async ({ org, actor, role, scopes, input, write }) => {
    const row = await requireConnection(org, input.connectionId);
    return { connection: viewOf(write(org.connections.stage.update(row, { nickname: input.nickname })), seesAccount({ actor, role, scopes })) };
  },
});

const disconnect = defineTool({
  name: 'disconnect',
  description: 'Disconnect an account: revoke its grant and delete its credentials (describe(connection)). Returns { deleted, dataSourceIds }.',
  scope: 'content:draft',
  minRole: 'editor',
  mutates: true,
  needs: ['connectors'],
  input: inputs.disconnect,
  output: outputs.disconnect,
  example: { connectionId: 'con_example' },
  target: (input) => ({ kind: 'connection', id: input.connectionId }),
  handler: async ({ org, input, write, onCommit, services: { connectors } }) => {
    const row = await requireConnection(org, input.connectionId);
    // After the batch, once its credentials are deleted: of two connections to one account disconnecting at once, the
    // later sees no other holder and revokes the whole authorization (#733). A failed batch revokes nothing.
    const sealed = row.credentialsSealed;
    if (sealed) onCommit(() => connectors.revoke(row.provider, { orgId: org.orgId, id: row.id, externalId: row.externalId }, sealed, 'account'));
    const dataSourceIds = (await org.dataSources.usingConnection(row.id)).map((d) => d.id);
    if (dataSourceIds.length) write(org.connections.stage.update(row, { status: 'disconnected', credentialsSealed: null, expiresAt: null, lastError: null }));
    else write(org.connections.stage.delete(row.id));
    return { deleted: !dataSourceIds.length, dataSourceIds };
  },
});

const listConnectionResources = defineTool({
  name: 'find_connection_resources',
  description: "What a connection's account can read now, for a provider source's resource (describe(connection)). Returns { resources }.",
  scope: 'content:read',
  minRole: 'editor',
  mutates: false,
  needs: ['connectors', 'rateLimit'],
  input: inputs.find_connection_resources,
  output: outputs.find_connection_resources,
  example: { connectionId: 'con_example' },
  handler: async ({ org, input, scopes, services: { connectors, rateLimit } }) => {
    // What an account can read is as private as what it reads (#122): a shared calendar's id is its owner's email.
    if (!scopes.includes('content:publish'))
      throw new ToolError('forbidden', "Reading through a person's connection needs the right to publish: ask someone who may publish to set the source up");
    if (!(await rateLimit('table_read'))) throw new ToolError('rate_limited', 'too many reads; wait a minute and try again');
    return { resources: await connectors.resources(org, await requireConnection(org, input.connectionId)) };
  },
});

const readConnectionResource = defineTool({
  name: 'read_connection_resource',
  description: 'Test-read a resource through a connection, storing nothing (describe(connection)). Returns { format, data, counts }.',
  scope: 'content:read',
  minRole: 'editor',
  mutates: false,
  needs: ['connectors', 'rateLimit'],
  input: inputs.read_connection_resource,
  output: outputs.read_connection_resource,
  example: { connectionId: 'con_example', resource: 'room-4b@resource.calendar.google.com' },
  handler: async ({ org, input, scopes, services: { connectors, rateLimit } }) => {
    // What it reads through a person's connection, it shows: as adding a provider source, only with the right to publish (#122).
    if (!scopes.includes('content:publish'))
      throw new ToolError('forbidden', "Reading through a person's connection needs the right to publish: ask someone who may publish to set the source up");
    if (!(await rateLimit('table_read'))) throw new ToolError('rate_limited', 'too many reads; wait a minute and try again');
    return connectors.read(org, await requireConnection(org, input.connectionId), input.resource, input.horizonDays);
  },
});

export const connectionTools = [
  listConnections,
  startConnection,
  finishConnection,
  renameConnection,
  disconnect,
  listConnectionResources,
  readConnectionResource,
];
