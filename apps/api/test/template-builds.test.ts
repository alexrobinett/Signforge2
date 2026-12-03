// Agent-submitted templates (M4-14): over /mcp an agent sends templates/clock's sources; the build queue has the org's
// container build them (the stand-in runs the container's own build, vitest.config.ts) and registers them as the agent,
// through register_template_version's lint and runtime check, as a draft; the agent cannot approve it and an owner does.
// A build or check that could not run is tried again, then refused; a grant revoked meanwhile refuses it; one whose queue
// send failed is refused by the cron once no delivery could still be running.
import type { TemplateManifest } from '@signforge/contract';
import { scoped, SUBMISSION_BUILD_MS } from '@signforge/db';
import { createExecutionContext, createScheduledController, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../src/index';
import { buildSubmissions, type TemplateSubmissionJob } from '../src/template-builds';
import { agentToken, mcpTool, team } from './oauth';

interface Built {
  dir: string;
  manifest: TemplateManifest;
  html: string;
  sources: Record<string, string>;
}
const clock = (JSON.parse(env.TEMPLATE_BUILDS) as Built[]).find((b) => b.dir === 'clock')!;
/** templates/clock as an author wrote it: the build adds the protocol to template.json. */
const { protocol: _, ...authored } = clock.manifest;
const clockFiles = (over: Record<string, string> = {}) => ({ 'template.json': JSON.stringify(authored), ...clock.sources, ...over });

/** The queue, recorded: the test delivers each job to the consumer itself. */
const queued: TemplateSubmissionJob[] = [];
const bindings = { ...env, TEMPLATE_SUBMISSIONS: { send: async (job: TemplateSubmissionJob) => void queued.push(job) } } as unknown as Env;

/** Deliver `job` to the consumer as its `attempts`th delivery; what it did with the message. */
async function deliver(job: TemplateSubmissionJob, attempts = 1) {
  const seen = { acked: false, retried: false };
  const message = { id: 'm', timestamp: new Date(), attempts, body: job, ack: () => void (seen.acked = true), retry: () => void (seen.retried = true) };
  await buildSubmissions(
    { queue: 'signforge-template-submissions', messages: [message], ackAll() {}, retryAll() {} } as unknown as MessageBatch<TemplateSubmissionJob>,
    env,
  );
  return seen;
}

/** An editor's agent with content:draft, and its submission of `files`, queued. */
async function submitted(files: Record<string, string>) {
  const { t, owner, editor, org } = await team();
  const { access_token: token } = await agentToken(t, editor, org.id, ['content:read', 'content:draft']);
  const r = await mcpTool(token, 'submit_template_source', { files }, bindings);
  expect(r.isError, JSON.stringify(r)).toBeFalsy();
  const submission: { id: string; status: string } = r.structuredContent.submission;
  expect(submission.status).toBe('building');
  expect(queued.at(-1)).toEqual({ orgId: org.id, submissionId: submission.id });
  return { t, owner, org, token, job: { orgId: org.id, submissionId: submission.id } };
}

const readSubmission = async (token: string, id: string) =>
  (await mcpTool(token, 'read', { type: 'template_submission', ids: [id] }, bindings)).structuredContent.items[0];

describe('an agent submitting template source over /mcp', () => {
  it('gets templates/clock built, checked and registered as a draft, which only a person approves', async () => {
    const { t, owner, org, token, job } = await submitted(clockFiles());
    expect(await deliver(job)).toEqual({ acked: true, retried: false });
    const submission = await readSubmission(token, job.submissionId);
    expect(submission).toMatchObject({ status: 'registered', problems: [], templateVersionId: expect.stringMatching(/^tpv_/) });

    const version = await scoped(env.DB, org.id).templates.versions.get(submission.templateVersionId);
    expect(version).toMatchObject({ status: 'draft', version: clock.manifest.version });
    const report = JSON.parse(version!.checkReportJson!);
    expect(report).toMatchObject({ ok: true, runtime: { ok: true, runner: { image: `stand-in /check/org/${org.id}` } } });
    // Built in the container as sf build builds them: the same bundle, byte for byte.
    const local = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(clock.html)))];
    expect(version!.bundleSha256).toBe(local.map((b) => b.toString(16).padStart(2, '0')).join(''));
    const full = await mcpTool(token, 'get_template_submission', { submissionId: job.submissionId }, bindings);
    expect(full.structuredContent.submission.cost).toEqual({ startMs: 0, buildMs: 40, checkMs: 2800 });

    // Registered as the agent, in the audit log.
    const audit = await scoped(env.DB, org.id).auditLog.list({ limit: 50 });
    expect(audit.find((a) => a.action === 'register_template_version')).toMatchObject({ actorKind: 'agent' });

    // An owner's agent with every scope cannot approve it.
    const { access_token: ownersAgent } = await agentToken(t, owner, org.id, ['content:read', 'content:draft', 'content:publish']);
    const refused = await mcpTool(ownersAgent, 'set_template_version_status', { templateVersionId: version!.id, status: 'approved' }, bindings);
    expect(refused.isError).toBe(true);
    expect((await scoped(env.DB, org.id).templates.versions.get(version!.id))?.status).toBe('draft');
    // The owner does, in the CMS.
    const approved = await owner.tool('set_template_version_status', { templateVersionId: version!.id, status: 'approved' });
    expect(approved.status).toBe(200);
    expect((await scoped(env.DB, org.id).templates.versions.get(version!.id))?.status).toBe('approved');
  });

  it('is refused at build for an import outside the SDK and the frame contract, with the problem', async () => {
    const { token, job } = await submitted(clockFiles({ 'main.ts': `import '@signforge/template-looks';\n${clock.sources['main.ts']}` }));
    expect(await deliver(job)).toEqual({ acked: true, retried: false });
    expect(await readSubmission(token, job.submissionId)).toMatchObject({
      status: 'refused',
      problems: [
        'main.ts:1: @signforge/template-looks is not allowed: a submitted template imports only @signforge/template-sdk and @signforge/contract/frame',
      ],
      templateVersionId: null,
    });
  });

  it('is refused with what its runtime check saw, and registers nothing', async () => {
    const { org, token, job } = await submitted(clockFiles({ 'index.html': clock.sources['index.html']!.replace('</body>', '<p>sf-runtime-fail</p></body>') }));
    await deliver(job);
    expect(await readSubmission(token, job.submissionId)).toMatchObject({ status: 'refused', problems: ['requested https://example.com/leak (blocked)'] });
    expect(await scoped(env.DB, org.id).templates.list()).toEqual(expect.not.arrayContaining([expect.objectContaining({ orgId: org.id })]));
  });

  it('is tried again while its build cannot run, then refused with why once the attempts run out', async () => {
    const { token, job } = await submitted(clockFiles({ 'main.ts': `// sf-build-down\n${clock.sources['main.ts']}` }));
    expect(await deliver(job, 1)).toEqual({ acked: false, retried: true });
    expect(await readSubmission(token, job.submissionId)).toMatchObject({ status: 'building' });
    expect(await deliver(job, 4)).toEqual({ acked: true, retried: false });
    expect(await readSubmission(token, job.submissionId)).toMatchObject({
      status: 'refused',
      problems: ['the template build is not available (it answered 503); submit it again'],
    });
    // Delivered again once settled: acked, nothing changes.
    expect(await deliver(job, 1)).toEqual({ acked: true, retried: false });
    expect(await readSubmission(token, job.submissionId)).toMatchObject({ status: 'refused' });
  });

  it('is refused when the grant that sent it is revoked before it is built', async () => {
    const { org, job } = await submitted(clockFiles());
    const row = await scoped(env.DB, org.id).templateSubmissions.get(job.submissionId);
    await env.DB.prepare('UPDATE agent_grants SET revoked_at = ? WHERE id = ?').bind(Date.now(), row!.actorId).run();
    await deliver(job);
    expect(await scoped(env.DB, org.id).templateSubmissions.get(job.submissionId)).toMatchObject({
      status: 'refused',
      problemsJson: JSON.stringify(['whoever sent it may no longer act in this organization']),
    });
  });

  it('is refused by the five-minute cron, past its time, when its queue send failed after the commit', async () => {
    const { t, editor, org } = await team();
    const { access_token: token } = await agentToken(t, editor, org.id, ['content:read', 'content:draft']);
    const down = { ...bindings, TEMPLATE_SUBMISSIONS: { send: async () => Promise.reject(new Error('queue down')) } } as unknown as Env;
    const r = await mcpTool(token, 'submit_template_source', { files: clockFiles() }, down);
    expect(r.isError, JSON.stringify(r)).toBeFalsy();
    const id: string = r.structuredContent.submission.id;
    // Sent at noon UTC, so no run below is the midnight one, which leaves the sweep out.
    const sent = Date.UTC(2026, 11, 3, 12);
    await env.DB.prepare('UPDATE template_submissions SET created_at = ? WHERE id = ?').bind(sent, id).run();

    const cron = async (at: number) => {
      const ctx = createExecutionContext();
      await worker.scheduled(createScheduledController({ scheduledTime: at, cron: '*/5 * * * *' }), env, ctx);
      await waitOnExecutionContext(ctx);
    };
    await cron(sent + SUBMISSION_BUILD_MS);
    expect(await readSubmission(token, id)).toMatchObject({ status: 'building' });
    await cron(sent + SUBMISSION_BUILD_MS + 1);
    expect(await readSubmission(token, id)).toMatchObject({ status: 'refused', problems: ['its build did not finish; submit it again'] });
  });
});
