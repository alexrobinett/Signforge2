// Template source submissions (M4-14): a submission is stored building and its build queued only once committed, it
// is the org's own to read, each org may send TEMPLATE_SUBMISSIONS_PER_DAY a UTC day, and a caller without template
// builds (the public demo) is refused. The build and its registration are the API's (apps/api/test/template-builds.test.ts).
import { scoped } from '@signforge/db';
import { seedOrg, type SeededOrg } from '@signforge/db/testing';
import { TEMPLATE_SOURCE } from '@signforge/contract';
import { env } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { type Caller, dispatch, registry, SCOPES, TEMPLATE_SUBMISSIONS_PER_DAY } from '../src';
import { unlimited } from './calls';
import { fakeServices } from './services';

const files = {
  'template.json': '{"id":"promo","version":"1.0.0"}',
  'index.html': '<!doctype html>',
  'style.css': 'body {}',
  'main.ts': "import { defineTemplate } from '@signforge/template-sdk';\n",
};

let a: SeededOrg;
let b: SeededOrg;
const queued: { orgId: string; submissionId: string }[] = [];
beforeAll(async () => {
  a = await seedOrg(env.DB, 'submit-a');
  b = await seedOrg(env.DB, 'submit-b');
});

const agentOf = (orgId: string, services = {}): Caller => ({
  org: scoped(env.DB, orgId),
  role: 'editor',
  scopes: [...SCOPES],
  actor: { kind: 'agent', id: `agt_${orgId}`, clientId: 'some-agent' },
  blobs: env.BLOBS,
  services: { ...fakeServices, templateBuilds: async (job) => void queued.push(job), ...services },
  agentLimiter: unlimited,
});

describe('submit_template_source', () => {
  it('stores the submission building, as its sender, and queues its build once committed', async () => {
    const r = await dispatch(registry, 'submit_template_source', { files }, agentOf(a.orgId));
    if (!r.ok) throw new Error(r.message);
    const { submission } = r.output as { submission: { id: string } };
    expect(r.output).toEqual({
      submission: {
        id: submission.id,
        status: 'building',
        problems: [],
        templateVersionId: null,
        cost: null,
        createdAt: expect.any(Number),
        updatedAt: expect.any(Number),
      },
    });
    expect(queued.at(-1)).toEqual({ orgId: a.orgId, submissionId: submission.id });
    expect(await scoped(env.DB, a.orgId).templateSubmissions.get(submission.id)).toMatchObject({
      actorKind: 'agent',
      actorId: `agt_${a.orgId}`,
      clientId: 'some-agent',
      sourcesJson: JSON.stringify(files),
    });
  });

  it('queues nothing when the call is refused', async () => {
    const before = queued.length;
    const r = await dispatch(registry, 'submit_template_source', { files: { ...files, 'extra.ts': '' } }, agentOf(a.orgId));
    expect(r).toMatchObject({ ok: false, error: 'invalid_input' });
    const big = await dispatch(registry, 'submit_template_source', { files: { ...files, 'main.ts': 'x'.repeat(TEMPLATE_SOURCE.maxBytes) } }, agentOf(a.orgId));
    expect(big).toMatchObject({ ok: false, error: 'invalid_input', message: expect.stringContaining('128 kB in all') });
    expect(queued.length).toBe(before);
  });

  it('is refused where there are no template builds, as on the public demo', async () => {
    const r = await dispatch(registry, 'submit_template_source', { files }, agentOf(a.orgId, { templateBuilds: undefined }));
    expect(r).toMatchObject({ ok: false, error: 'forbidden', message: expect.stringContaining('template builds') });
  });

  describe('the daily cap', () => {
    // Noon UTC, so the cap's day cannot turn between the rows the test stores and the calls it makes.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.UTC(2026, 11, 3, 12));
    });
    afterEach(() => vi.useRealTimers());

    /** A fresh org with `n` submissions sent today, the one its seed sends included. */
    async function sentToday(name: string, n: number) {
      const c = await seedOrg(env.DB, name);
      const org = scoped(env.DB, c.orgId);
      const rows = Array.from({ length: n - (await org.templateSubmissions.countSince(0)) }, () =>
        org.templateSubmissions.stage.insert({ actorKind: 'user', actorId: 'u', sourcesJson: '{}' }),
      );
      await org.commit(rows.flatMap((r) => r.writes));
      return c;
    }

    it(`takes ${TEMPLATE_SUBMISSIONS_PER_DAY} a UTC day from an org, then refuses until midnight; another org is not counted`, async () => {
      const c = await sentToday('submit-cap', TEMPLATE_SUBMISSIONS_PER_DAY);
      const before = queued.length;
      const r = await dispatch(registry, 'submit_template_source', { files }, agentOf(c.orgId));
      expect(r).toMatchObject({ ok: false, error: 'rate_limited', details: { retryAfterSeconds: 12 * 60 * 60 } });
      expect(queued.length).toBe(before);
      expect(await scoped(env.DB, c.orgId).templateSubmissions.countSince(0)).toBe(TEMPLATE_SUBMISSIONS_PER_DAY);
      expect(await dispatch(registry, 'submit_template_source', { files }, agentOf(b.orgId))).toMatchObject({ ok: true });
      // The next UTC day starts a new count.
      vi.setSystemTime(Date.UTC(2026, 11, 4));
      expect(await dispatch(registry, 'submit_template_source', { files }, agentOf(c.orgId))).toMatchObject({ ok: true });
    });

    it('lets one of two submissions racing for the last place through', async () => {
      const c = await sentToday('submit-race', TEMPLATE_SUBMISSIONS_PER_DAY - 1);
      const results = await Promise.all([0, 1].map(() => dispatch(registry, 'submit_template_source', { files }, agentOf(c.orgId))));
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.find((r) => !r.ok)).toMatchObject({ error: 'rate_limited' });
      expect(await scoped(env.DB, c.orgId).templateSubmissions.countSince(0)).toBe(TEMPLATE_SUBMISSIONS_PER_DAY);
    });
  });
});

describe('a template submission', () => {
  it('is read by its org, with get_template_submission or read, and by no other', async () => {
    const r = await dispatch(registry, 'submit_template_source', { files }, agentOf(a.orgId));
    if (!r.ok) throw new Error(r.message);
    const { id } = (r.output as { submission: { id: string } }).submission;
    expect(await dispatch(registry, 'get_template_submission', { submissionId: id }, agentOf(a.orgId))).toMatchObject({
      ok: true,
      output: { submission: { id, status: 'building' } },
    });
    expect(await dispatch(registry, 'read', { type: 'template_submission', ids: [id] }, agentOf(a.orgId))).toMatchObject({
      ok: true,
      output: { items: [{ id, status: 'building', problems: [], templateVersionId: null }] },
    });
    expect(await dispatch(registry, 'get_template_submission', { submissionId: id }, agentOf(b.orgId))).toMatchObject({ ok: false, error: 'not_found' });
  });
});
