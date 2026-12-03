// Template submissions' rows (M4-14): the day's count is the org's own, and only a submission still building is
// settled, once, and only by its own org.
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { scoped } from '../src';
import { type Seeded, seedTwoOrgs } from '../src/testing';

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
    const before = Date.now() - 1;
    await submit(s.a.orgId);
    await submit(s.a.orgId);
    await submit(s.b.orgId);
    expect(await scoped(env.DB, s.a.orgId).templateSubmissions.countSince(before)).toBe(2);
    expect(await scoped(env.DB, s.a.orgId).templateSubmissions.countSince(Date.now() + 1000)).toBe(0);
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
});
