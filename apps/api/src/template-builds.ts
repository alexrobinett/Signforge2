/**
 * The build of submitted template source (M4-14). `submit_template_source` stores a submission and, once it is
 * committed, queues it on TEMPLATE_SUBMISSIONS. Here the org's own check container builds it (the check Worker's
 * `POST /build/org/<orgId>`, with no network and no install step), and what was built is registered by dispatching
 * `register_template_version` as the submitter: the lint, the runtime check in the same container, the version
 * rules, the audit row and an agent's limits are exactly an upload's. The submission is then settled, registered with
 * its draft version or refused with each problem. A build or a check that could not run is tried again, and refused
 * with why once the attempts run out.
 */
import { findMembership, liveAgentGrant, scoped, type OrgScope, type TemplateSubmission } from '@signforge/db';
import { parseTemplateBuildResult, type TemplateBuildResult } from '@signforge/contract';
import { type Caller, dispatch, outputs, registry, ROLES, SCOPES, type TemplateBuildQueue, templateUploadKey, ToolError } from '@signforge/tools';
import { z } from 'zod';
import { agentLimiter } from './agents/grant-object';
import { templateCheckAllowed, templateChecker } from './template-check';

export interface TemplateSubmissionJob {
  orgId: string;
  submissionId: string;
}

export const templateSubmissionQueue =
  (env: Pick<Env, 'TEMPLATE_SUBMISSIONS'>): TemplateBuildQueue =>
  async (job) => {
    await env.TEMPLATE_SUBMISSIONS.send(job);
  };

/** wrangler.jsonc's `max_retries` for the queue (3), and the first delivery. */
const TEMPLATE_SUBMISSION_ATTEMPTS = 4;
/** As long as a check is given (./template-check.ts): a cold start, then the org's queued jobs and this one. */
const BUILD_TIMEOUT_MS = 120_000;
const sourcesSchema = z.record(z.string(), z.string());

/** Not a verdict on the template: the queue delivers it again after a minute. */
class TryAgain extends Error {}

/** The org's container's build of `files`. A build that could not run throws `unavailable`, as a check does. */
async function buildInContainer(env: Pick<Env, 'TEMPLATE_CHECK'>, orgId: string, files: Record<string, string>): Promise<TemplateBuildResult> {
  const unavailable = (why: string, cause: unknown) => {
    console.error(`template build for ${orgId}: ${why}`, cause);
    return new ToolError('unavailable', `the template build is not available (${why})`, undefined, false, { cause });
  };
  let res: Response;
  try {
    // The org's own container: the org is the submission's, which its scope wrote.
    res = await env.TEMPLATE_CHECK.fetch(`https://template-check/build/org/${orgId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ files }),
      signal: AbortSignal.timeout(BUILD_TIMEOUT_MS),
    });
  } catch (e) {
    throw unavailable('it could not be reached', e);
  }
  if (!res.ok) throw unavailable(`it answered ${res.status}`, (await res.text().catch(() => '')).slice(0, 500));
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch (e) {
    throw unavailable('its answer could not be read', e);
  }
  const result = parseTemplateBuildResult(body);
  if (!result.ok) throw new Error(`the template build sent a result the contract refuses: ${result.problems.join('; ')}`);
  return result.value;
}

/** Who sent it, as a caller of the tools now; undefined once they may not act in the org (a grant revoked, a member gone). */
async function submitter(env: Env, org: OrgScope, s: TemplateSubmission): Promise<Caller | undefined> {
  const services = {
    templateCheck: templateChecker(env),
    // Only the template check's limit is counted here: register_template_version needs no other.
    rateLimit: async (bucket: string) => bucket === 'template_check' && templateCheckAllowed(env, org.orgId),
  };
  const base = { org, blobs: env.BLOBS, services };
  if (s.actorKind === 'user') {
    const membership = await findMembership(env.DB, org.orgId, s.actorId);
    const role = ROLES.find((r) => r === membership?.role);
    return role && { ...base, role, actor: { kind: 'user', id: s.actorId, clientId: s.clientId ?? undefined }, member: s.actorId };
  }
  const grant = await liveAgentGrant(env.DB, org.orgId, s.actorId, Date.now());
  const role = ROLES.find((r) => r === grant?.role);
  if (!grant || !role) return undefined;
  const granted: unknown = JSON.parse(grant.scopesJson);
  return {
    ...base,
    role,
    scopes: SCOPES.filter((scope) => Array.isArray(granted) && granted.includes(scope)),
    actor: { kind: 'agent', id: grant.grantId, clientId: grant.clientId },
    agentLimiter: agentLimiter(env),
    member: grant.userId,
  };
}

const sha256 = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Build, register and settle one submission. Throws TryAgain while a step could not run and attempts are left. */
async function buildOne(env: Env, job: TemplateSubmissionJob, last: boolean): Promise<void> {
  const org = scoped(env.DB, job.orgId);
  const submission = await org.templateSubmissions.get(job.submissionId);
  // Settled already: the message was delivered again.
  if (submission?.status !== 'building' || submission.sourcesJson === null) return;
  const refuse = (problems: readonly string[], cost: { startMs: number; buildMs: number; checkMs: number | null } | null = null) =>
    org.templateSubmissions.settle(submission.id, { status: 'refused', problems }, cost);

  const caller = await submitter(env, org, submission);
  if (!caller) return void (await refuse(['whoever sent it may no longer act in this organization']));

  let build: TemplateBuildResult;
  try {
    build = await buildInContainer(env, org.orgId, sourcesSchema.parse(JSON.parse(submission.sourcesJson)));
  } catch (e) {
    if (!(e instanceof ToolError)) throw e;
    if (!last) throw new TryAgain(e.message, { cause: e });
    return void (await refuse([`${e.message}; submit it again`]));
  }
  const cost = { ...build.cost, checkMs: null };
  if (!build.built) return void (await refuse(build.problems, cost));

  // Uploaded as create_template_upload's PUTs would be: register_template_version hashes them again before use.
  const html = build.built.html;
  const sources = JSON.stringify(build.built.sources);
  const [bundleId, sourcesId] = await Promise.all([sha256(html), sha256(sources)]);
  await Promise.all([
    env.BLOBS.put(templateUploadKey(org.orgId, bundleId), html, { httpMetadata: { contentType: 'text/html' } }),
    env.BLOBS.put(templateUploadKey(org.orgId, sourcesId), sources, { httpMetadata: { contentType: 'application/json' } }),
  ]);
  const r = await dispatch(registry, 'register_template_version', { manifest: build.built.manifest, bundleId, sourcesId }, caller);
  if (r.ok) {
    const { version } = outputs.register_template_version.parse(r.output);
    const checkMs = version.checkReport?.runtime?.cost.checkMs ?? null;
    await org.templateSubmissions.settle(submission.id, { status: 'registered', templateVersionId: version.id }, { ...cost, checkMs });
    return;
  }
  if ((r.error === 'unavailable' || r.error === 'rate_limited') && !last) throw new TryAgain(r.message);
  const listed = z.array(z.object({ message: z.string() })).safeParse(r.details);
  await refuse(listed.success && listed.data.length ? listed.data.map((p) => p.message) : [r.message], cost);
}

/** The consumer: one submission a batch (wrangler.jsonc). */
export async function buildSubmissions(batch: MessageBatch<TemplateSubmissionJob>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    const last = message.attempts >= TEMPLATE_SUBMISSION_ATTEMPTS;
    try {
      await buildOne(env, message.body, last);
      message.ack();
    } catch (e) {
      if (!(e instanceof TryAgain)) console.error(`template submission ${message.body.submissionId} failed`, e);
      if (!last) {
        message.retry({ delaySeconds: 60 });
        continue;
      }
      // Never left building: its sender reads it until it ends.
      await scoped(env.DB, message.body.orgId).templateSubmissions.settle(
        message.body.submissionId,
        { status: 'refused', problems: ['the build failed; submit it again'] },
        null,
      );
      message.ack();
    }
  }
}
