// Template submissions' rows (M4-14): the day's count is the org's own, only a submission still building is
// settled, once, and only by its own org, and one still building past its time is refused by the sweep.
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { refuseStuckSubmissions, scoped, SUBMISSION_BUILD_MS } from '../src';
import { type Seeded, seedOrg, seedTwoOrgs } from '../src/testing';

let s: Seeded;
beforeAll(async () => {
  s = await seedTwoOrgs(env.DB);
});

async function submit(orgId: string) {
  const org = scoped(env.DB, orgId);
  const staged = org.templateSubmissions.stage.insert({ actorKind: 'agent', actorId: 'agt_1', clientId: 'c', sourcesJson: '{"main.ts":""}' });
  await org.commit(staged.writes);
  return staged.row;
}

describe('template_submissions', () => {
  it("counts only the org's own, since the time given", async () => {
    // A fresh org, counted from what its seed sent: no other test's rows are in its count.
    const c = await seedOrg(env.DB, 'count-own');
    const count = () => scoped(env.DB, c.orgId).templateSubmissions.countSince(0);
    const before = await count();
    await submit(c.orgId);
    const last = await submit(c.orgId);
    await submit(s.b.orgId);
    expect(await count()).toBe(before + 2);
    expect(await scoped(env.DB, c.orgId).templateSubmissions.countSince(last.createdAt + 1)).toBe(0);
  });

  it('settles one still building once, dropping its sources; another org settles nothing', async () => {
    const row = await submit(s.a.orgId);
    expect(row.status).toBe('building');
    const cost = { startMs: 2000, buildMs: 40, checkMs: 2800 };
    expect(await scoped(env.DB, s.b.orgId).templateSubmissions.settle(row.id, { status: 'refused', problems: ['x'] }, null)).toBe(false);
    const a = scoped(env.DB, s.a.orgId).templateSubmissions;
    expect(await a.settle(row.id, { status: 'registered', templateVersionId: 'tpv_1' }, cost)).toBe(true);
    expect(await a.settle(row.id, { status: 'refused', problems: ['again'] }, null)).toBe(false);
    expect(await a.get(row.id)).toMatchObject({
      status: 'registered',
      templateVersionId: 'tpv_1',
      problemsJson: null,
      sourcesJson: null,
      costJson: JSON.stringify(cost),
    });
  });

  it(`is refused by the sweep once it has been building ${SUBMISSION_BUILD_MS / 60_000} minutes, and one settled is left`, async () => {
    const stuck = await submit(s.a.orgId);
    const settled = await submit(s.a.orgId);
    const a = scoped(env.DB, s.a.orgId).templateSubmissions;
    await a.settle(settled.id, { status: 'registered', templateVersionId: 'tpv_2' }, null);
    const due = stuck.createdAt + SUBMISSION_BUILD_MS;
    await refuseStuckSubmissions(env.DB, due);
    expect(await a.get(stuck.id)).toMatchObject({ status: 'building' });
    await refuseStuckSubmissions(env.DB, due + 1);
    expect(await a.get(stuck.id)).toMatchObject({
      status: 'refused',
      problemsJson: JSON.stringify(['its build did not finish; submit it again']),
      sourcesJson: null,
      updatedAt: due + 1,
    });
    expect(await a.get(settled.id)).toMatchObject({ status: 'registered', templateVersionId: 'tpv_2' });
    // The queue's delivery, if it comes after all, settles nothing.
    expect(await a.settle(stuck.id, { status: 'registered', templateVersionId: 'tpv_3' }, null)).toBe(false);
  });
});
