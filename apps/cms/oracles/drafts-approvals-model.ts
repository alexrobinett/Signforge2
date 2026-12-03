/**
 * The model of `drafts-approvals.oracle.ts`: deciding publish requests, one at a time, each call
 * answered in order. Written from the opening comment of `src/state/approvals.ts`, its
 * `approveRequest` comment, #392 and test/approvals-store.test.ts; it imports nothing from the CMS.
 */

export interface Sample {
  spotId: string;
  version: number;
  fields: string[];
}
export type Action =
  | { kind: 'approve'; request: string; screens: string[]; defaultPlaylistId: string | null; samples: Sample[] }
  | { kind: 'decline'; request: string }
  /** The tool answers the oldest call: an approval's publish reaching `screens` screens after `previous`, or none. */
  | { kind: 'answer'; screens: number; previous: boolean; published: boolean }
  | { kind: 'refuse' }
  | { kind: 'undo' };
export interface History {
  actions: Action[];
}

export interface Step {
  calls: { name: string; input: unknown }[];
  /** For each toast, whether it offers Undo. */
  said: boolean[];
  rollBacks: unknown[];
}

/**
 * The model: one decision at a time, each call answered in order. An approval's answer offers a roll back to the
 * publish before when it reached a screen after one; a decline's offers to put the request back.
 */
export function model(plan: History): { steps: Step[]; reach: Set<string> } {
  let deciding = false;
  const waiting: { tool: 'approve' | 'decline' | 'reopen'; request: string }[] = [];
  let undo: (() => void) | null = null;
  const reach = new Set<string>();
  const steps: Step[] = [];
  let step: Step = { calls: [], said: [], rollBacks: [] };
  const decide = (tool: 'approve' | 'decline' | 'reopen', id: string, input: Record<string, unknown>) => {
    if (deciding) {
      reach.add('pressed while one runs');
      return;
    }
    deciding = true;
    step.calls.push({ name: `${tool}_publish_request`, input: { publishRequestId: id, ...input } });
    waiting.push({ tool, request: id });
  };
  let revision = 1;
  for (const a of plan.actions) {
    step = { calls: [], said: [], rollBacks: [] };
    if (a.kind === 'approve') {
      if (a.samples.length) reach.add('samples acknowledged');
      decide('approve', a.request, {
        ifScreens: a.screens,
        ifDefault: a.defaultPlaylistId,
        ...(a.samples.length ? { allowSample: a.samples.map((x) => ({ spotId: x.spotId, version: x.version, fields: x.fields })) } : {}),
      });
    } else if (a.kind === 'decline') decide('decline', a.request, {});
    else if (a.kind === 'answer' || a.kind === 'refuse') {
      const w = waiting.shift();
      if (w) {
        deciding = false;
        if (a.kind === 'refuse') step.said.push(false);
        else if (w.tool === 'approve') {
          revision += 1;
          const made = { id: `pub_${revision}`, revision };
          const offered = a.published && a.previous && a.screens > 0;
          if (offered) reach.add('an approval with Undo');
          step.said.push(offered);
          if (offered) undo = () => step.rollBacks.push({ publish: { id: 'pub_before', revision: made.revision - 1 }, undoing: made.id });
        } else if (w.tool === 'decline') {
          reach.add('a decline with Undo');
          step.said.push(true);
          undo = () => decide('reopen', w.request, {});
        } else step.said.push(false);
      }
    } else undo?.();
    steps.push(step);
  }
  return { steps, reach };
}
