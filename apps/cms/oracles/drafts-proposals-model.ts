/**
 * The model of `drafts-proposals.oracle.ts`: an agent's proposal in a spot or playlist editor, and
 * what Reject, Keep and a Reject's Undo send, say and read again. Written from the opening comment of
 * `src/state/proposals.ts`, its `run` and `once` comments, #410, #415 and test/proposals-store.test.ts;
 * it imports nothing from the CMS.
 */

export type Kind = 'spot' | 'playlist';

export type Action =
  /** Reject or Keep pressed on the proposal shown at `version`. */
  | { kind: 'reject' | 'keep'; on: Kind; version: number }
  /** The tool answers the oldest call on its way: for a revert, whether it rejected, and the draft's version now. */
  | { kind: 'answer'; rejected: boolean; now: number }
  /** The tool refuses the oldest call on its way. */
  | { kind: 'refuse' }
  /** The editor's oldest read of the draft again finishes. */
  | { kind: 'read' }
  /** Undo pressed on the latest "Rejected the agent's draft" toast. */
  | { kind: 'undo' }
  /** The tab shows another org, or this one again. */
  | { kind: 'leave' }
  | { kind: 'back' };

export interface History {
  actions: Action[];
}

export const ORG = 'org_1';
const ID: Record<Kind, string> = { spot: 'spt_1', playlist: 'pls_1' };
export const REFUSAL = 'It changed since.';

interface Call {
  name: string;
  input: Record<string, unknown>;
  orgId: string;
}
interface Said {
  title: string;
  description?: string;
  undo: boolean;
}
export interface Step {
  calls: Call[];
  said: Said[];
  reads: string[];
  pending: string | null;
}

/** A tool on its way: which action sent it, for which proposal. */
interface Flight {
  act: 'reject' | 'keep';
  on: Kind;
}

export function model(plan: History): { steps: Step[]; reach: Set<string> } {
  let onScreen = true;
  let pending: string | null = null;
  /** The action whose call, or read again, is on its way: an Undo waits for it. */
  let running = false;
  const calls: Flight[] = [];
  const reads: Kind[] = [];
  /** Undos pressed while an action ran, in order, each with what it would send. */
  let waiting: { on: Kind; version: number }[] = [];
  /** The latest Reject toast's Undo: the proposal and the version that Reject answered. */
  let undo: { on: Kind; version: number } | null = null;
  const reach = new Set<string>();
  const steps: Step[] = [];
  let step: Step = { calls: [], said: [], reads: [], pending: null };

  const press = (act: 'reject' | 'keep', on: Kind, version: number) => {
    if (pending !== null || !onScreen) return;
    pending = `${on}:${ID[on]}`;
    running = true;
    const name = `${act === 'reject' ? 'revert' : 'keep'}_${on}_draft`;
    step.calls.push({ name, input: { [on === 'spot' ? 'spotId' : 'playlistId']: ID[on], ifVersion: version }, orgId: ORG });
    calls.push({ act, on });
  };
  /** The call ended: the editor reads the draft again while the tab shows the org; otherwise the action ends now. */
  const ended = (on: Kind) => {
    if (onScreen) {
      step.reads.push(`${on}:${ID[on]}`);
      reads.push(on);
    } else finish();
  };
  /** The action is over: the next press may go, and any Undo that waited for it goes now, in the order pressed. */
  const finish = () => {
    pending = null;
    running = false;
    const go = waiting;
    waiting = [];
    for (const w of go) press('reject', w.on, w.version);
  };

  for (const a of plan.actions) {
    step = { calls: [], said: [], reads: [], pending: null };
    switch (a.kind) {
      case 'reject':
      case 'keep':
        if (pending !== null) reach.add('pressed while one runs');
        press(a.kind, a.on, a.version);
        break;
      case 'answer': {
        const f = calls.shift();
        if (!f) break;
        if (onScreen) {
          if (f.act === 'keep')
            step.said.push({ title: "Kept the agent's draft", description: 'It is the draft now. Publish it when you are ready.', undo: false });
          else if (!a.rejected) {
            reach.add("the agent's draft back");
            step.said.push({ title: "The agent's draft is back", undo: false });
          } else {
            step.said.push({ title: "Rejected the agent's draft", description: 'The draft it wrote over is back. Nothing on screens changed.', undo: true });
            undo = { on: f.on, version: a.now };
          }
        } else reach.add('answered after leaving');
        ended(f.on);
        break;
      }
      case 'refuse': {
        const f = calls.shift();
        if (!f) break;
        if (onScreen) step.said.push({ title: f.act === 'reject' ? 'Not rejected' : 'Not kept', description: REFUSAL, undo: false });
        ended(f.on);
        break;
      }
      case 'read':
        if (!reads.shift()) break;
        finish();
        break;
      case 'undo':
        if (!undo) break;
        if (running) {
          reach.add('Undo waits for the read');
          waiting.push(undo);
        } else press('reject', undo.on, undo.version);
        break;
      case 'leave':
        onScreen = false;
        break;
      case 'back':
        onScreen = true;
        break;
    }
    step.pending = pending;
    steps.push(step);
  }
  return { steps, reach };
}
