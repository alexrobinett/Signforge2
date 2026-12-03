/**
 * The model of `drafts-approvals.oracle.ts`: deciding publish requests, one at a time, each call
 * answered in order. Written from #115, #392, #409 and the opening comment of
 * `src/state/approvals.ts` and its `approveRequest` comment; it imports nothing from the CMS.
 */

export interface Sample {
  spotId: string;
  version: number;
  fields: string[];
}
export type Action =
  /** Approve pressed in the confirmation opened for the request, showing these screens, default and samples. */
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
  /** For each toast, whether it offers Undo and whether it says a refusal. */
  said: { undo: boolean; refused: boolean }[];
  rollBacks: unknown[];
  /** The confirmation is open. */
  confirming: boolean;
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
  let confirming = false;
  let step: Step = { calls: [], said: [], rollBacks: [], confirming };
  const decide = (tool: 'approve' | 'decline' | 'reopen', id: string, input: Record<string, unknown>) => {
    if (deciding) {
      reach.add('pressed while one runs');
      return;
    }
    deciding = true;
    // The confirmation closes as its approval goes.
    if (tool === 'approve') confirming = false;
    step.calls.push({ name: `${tool}_publish_request`, input: { publishRequestId: id, ...input } });
    waiting.push({ tool, request: id });
  };
  let revision = 1;
  for (const a of plan.actions) {
    step = { calls: [], said: [], rollBacks: [], confirming };
    if (a.kind === 'approve') {
      confirming = true;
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
        if (a.kind === 'refuse') step.said.push({ undo: false, refused: true });
        else if (w.tool === 'approve') {
          revision += 1;
          const made = { id: `pub_${revision}`, revision };
          const offered = a.published && a.previous && a.screens > 0;
          if (offered) reach.add('an approval with Undo');
          // Every screen already plays what it asked for: approved all the same.
          if (!a.published) reach.add('an approval that publishes nothing');
          step.said.push({ undo: offered, refused: false });
          if (offered) undo = () => step.rollBacks.push({ publish: { id: 'pub_before', revision: made.revision - 1 }, undoing: made.id });
        } else if (w.tool === 'decline') {
          reach.add('a decline with Undo');
          step.said.push({ undo: true, refused: false });
          undo = () => decide('reopen', w.request, {});
        } else step.said.push({ undo: false, refused: false });
      }
    } else undo?.();
    step.confirming = confirming;
    steps.push(step);
  }
  return { steps, reach };
}
