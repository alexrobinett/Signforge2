/**
 * The model of `drafts-saves.oracle.ts`: two forms of one page that edit one record (the org's
 * settings, say, a form for each of two fields), the server that holds the record, and someone else
 * who saves or deletes it. It is written from GLOSSARY.md (Versioned draft), apps/cms/README.md
 * (State, rule 3), the owner's decision of 2026-12-03 that no draft outlives an org switch, and the
 * comments of `src/state/versioned-draft.ts`, and imports nothing from the
 * CMS. It keeps facts (what was typed, sent, answered and refused) and reads a draft's state from
 * them, rather than stepping a state machine.
 */

export type Form = 'a' | 'b';
export const FORMS: readonly Form[] = ['a', 'b'];

export type Action =
  /** The person types in a form: one token, `${form}${index}`, added to its text; a draft starts from the page if needed. */
  | { kind: 'type'; form: Form }
  /** The person types `!`, which the page knows the server would refuse: the draft is invalid until typed in again. */
  | { kind: 'bad'; form: Form }
  /** A token added to the form's draft only if it has one (`update`). */
  | { kind: 'update'; form: Form }
  /** A dialog opened afresh on the form: a new draft from the page, nothing changed (`open`). */
  | { kind: 'open'; form: Form }
  /** Save, as the button or autosave asks for it. */
  | { kind: 'save'; form: Form }
  /** The server answers the save it holds: applies it; refuses it as stale when the record moved on, or as not found once deleted. */
  | { kind: 'answer' }
  /** The server applies the held save's versioned write, and a later step of that save is refused. */
  | { kind: 'partial' }
  /** The server refuses the save it holds for another reason. */
  | { kind: 'refuse' }
  /** Someone else saves the record, changing form a's field. */
  | { kind: 'theirs' }
  /** Someone else deletes the record. */
  | { kind: 'delete' }
  /** The page reads the record again (a refetch). */
  | { kind: 'read' }
  /** Reload after a conflict: the form's draft is dropped and the page reads the record. */
  | { kind: 'reload'; form: Form }
  /** The tab shows another org, without dropping the drafts. */
  | { kind: 'leave' }
  /** The tab shows this org again, and the page reads the record. */
  | { kind: 'back' }
  /** The person switches the tab to another org: every draft is forgotten. A history ends with it. */
  | { kind: 'switch' };

export interface History {
  actions: Action[];
}

/** The words of each refusal, as the fake server and the module say them. */
export const REFUSED = 'Too long.';
export const LATER_STEP = 'The name could not be saved.';
export const DELETED = 'This record was deleted.';
const STALE = 'This changed since you opened it.';

/** Whether the page would have the server refuse this text as it is. */
export const invalid = (text: string) => text.endsWith('!');

/** What one form shows after an action. */
export interface FormView {
  kind: 'opened' | 'editing' | 'invalid' | 'saving' | 'saved' | 'refused' | 'stale' | 'gone' | null;
  text: string | null;
  version: number | null;
  error: string | null;
  /** What the form shows: the draft's text, or the record's field once the page has read past a saved draft. */
  shown: string;
}

export interface View {
  a: FormView;
  b: FormView;
  /** Whether closing the tab now could lose an edit. */
  waiting: boolean;
}

/** A save the server received: which form, the `ifVersion` it carried and the text. */
export interface Sent {
  form: Form;
  ifVersion: number;
  text: string;
}

export interface Expected {
  /** By action index, the saves the server received while that action settled, in order. */
  sends: Sent[][];
  views: View[];
  reach: Set<string>;
}

/**
 * The legal run: while the tab shows another org, the person does nothing on this org's page but Save (an autosave
 * firing). A switch is made from this org's page, and ends the history: the page and its drafts are gone.
 */
export function resolve(h: History): History {
  let away = false;
  const actions: Action[] = [];
  for (const a of h.actions) {
    if (a.kind === 'switch') {
      if (away) continue;
      actions.push(a);
      break;
    }
    if (a.kind === 'leave' || a.kind === 'back') {
      if (away === (a.kind === 'back')) actions.push(a);
      away = a.kind === 'leave';
      continue;
    }
    if (away && ['type', 'bad', 'update', 'open', 'read', 'reload'].includes(a.kind)) continue;
    actions.push(a);
  }
  return { actions };
}

type Fields = Record<Form, string>;

/** One form's draft. `gen` tells a draft dropped and started again at the same form from the one before. */
interface Draft {
  gen: number;
  text: string;
  /** The version the edit builds on: the page's when it started, moved on by each save of the record answered since. */
  version: number;
  /** Changed since it started and not sent. */
  changed: boolean;
  /** Its last save found it invalid, and nothing was typed since. */
  invalid: boolean;
  /** Its save was answered, and nothing was typed since. */
  saved: boolean;
  /** Why its last save was refused, until it is sent again. */
  refusal: string | null;
  /** A save of it was refused as stale: kept, never sent again. */
  stale: boolean;
  /** A save of it found the record deleted: nothing more is saved. */
  gone: boolean;
  /** Saving: `sent` is the text on its way (null while it waits its turn), `followUp` when a save with newer text was asked for. */
  flight: { sent: string | null; followUp: boolean } | null;
}

const kindOf = (d: Draft): NonNullable<FormView['kind']> =>
  d.gone
    ? 'gone'
    : d.stale
      ? 'stale'
      : d.flight
        ? 'saving'
        : d.invalid
          ? 'invalid'
          : d.refusal !== null
            ? 'refused'
            : d.saved
              ? 'saved'
              : d.changed
                ? 'editing'
                : 'opened';

export function model(plan: History): Expected {
  const server = { version: 1, fields: { a: '', b: '' } satisfies Fields, deleted: false };
  let page = { version: 1, fields: { a: '', b: '' } satisfies Fields };
  const read = () => (page = { version: server.version, fields: { ...server.fields } });
  const drafts: Partial<Record<Form, Draft>> = {};
  let away = false;
  /** The save the server holds; one at a time, as the record's saves run one at a time. */
  let held: (Sent & { gen: number }) | null = null;
  /** The record's saves in the order they were asked for: the first sends; each waits for the one before to end. */
  const lane: { form: Form; gen: number }[] = [];
  let gens = 0;
  const reach = new Set<string>();
  const sends: Sent[][] = [];
  const views: View[] = [];
  let sent: Sent[] = [];

  const mine = (form: Form, gen: number) => (drafts[form]?.gen === gen ? drafts[form] : undefined);
  const fresh = (form: Form): Draft => ({
    gen: ++gens,
    text: page.fields[form],
    version: page.version,
    changed: false,
    invalid: false,
    saved: false,
    refusal: null,
    stale: false,
    gone: false,
    flight: null,
  });

  /** The draft's run of saves is over: the record is free for the next one. */
  const land = (d: Draft | undefined) => {
    if (d) d.flight = null;
    lane.shift();
    pump();
  };
  /** Ended in an org the tab has left: not saved, nor shown as refused, there. */
  const landAway = (d: Draft | undefined) => {
    reach.add('ended while away');
    if (d) d.changed = true;
    land(d);
  };

  /** The next save goes once the record is free: the latest text of its draft, at the version the draft is on now. */
  function pump() {
    for (let front = lane[0]; held === null && front; front = lane[0]) {
      const d = mine(front.form, front.gen);
      if (!d?.flight) {
        // Dropped before its turn: it is never sent.
        reach.add('dropped before its turn');
        lane.shift();
      } else if (away) {
        landAway(d);
        return;
      } else if (invalid(d.text)) {
        reach.add('invalid at its turn');
        d.invalid = true;
        land(d);
        return;
      } else {
        if (d.flight.sent !== null) reach.add('follow-up');
        held = { form: front.form, gen: front.gen, ifVersion: d.version, text: d.text };
        sent.push({ form: front.form, ifVersion: d.version, text: d.text });
        d.flight = { sent: d.text, followUp: false };
      }
    }
  }

  /** The held save's versioned write lands: the server takes it, and every draft of the record on the old version moves on. */
  function apply(h: Sent & { gen: number }) {
    server.fields[h.form] = h.text;
    server.version += 1;
    if (away) return;
    for (const f of FORMS) {
      // The saving draft (not one started again at its form, which read the record before), and the other form's.
      const x = drafts[f];
      if (!x || x.version !== h.ifVersion || (f === h.form && x.gen !== h.gen)) continue;
      if (f !== h.form) reach.add('moved on by the other form');
      x.version = server.version;
    }
  }

  /** Where the held save ends, after the server's verdict, its versioned write and, for `partial`, a later step refused. */
  function answer(laterStepRefused: boolean) {
    if (!held) return;
    const h = held;
    held = null;
    const d = mine(h.form, h.gen);
    const verdict = server.deleted ? 'deleted' : h.ifVersion !== server.version ? 'stale' : 'ok';
    if (verdict === 'ok') apply(h);
    // Every store's save reads the record as saved before it is answered, so the page holds it; a save refused at a
    // later step, or answered in an org the tab has left, reads nothing.
    if (verdict === 'ok' && !laterStepRefused && !away) read();
    if (!d) {
      if (verdict === 'ok') reach.add('answered after Reload');
      land(d);
    } else if (away) {
      if (verdict === 'ok' && laterStepRefused) reach.add('later step refused while away');
      landAway(d);
    } else if (verdict === 'deleted') {
      reach.add('gone');
      d.gone = true;
      land(d);
    } else if (verdict === 'stale') {
      reach.add('conflict');
      d.stale = true;
      land(d);
    } else if (laterStepRefused) {
      reach.add('later step refused');
      d.refusal = LATER_STEP;
      land(d);
    } else {
      if (d.text === h.text) {
        d.saved = true;
        land(d);
      } else if (d.flight?.followUp) {
        d.flight.followUp = false;
        pump();
      } else land(d);
    }
  }

  plan.actions.forEach((a, i) => {
    sent = [];
    switch (a.kind) {
      case 'type':
      case 'bad': {
        const d = drafts[a.form];
        // A saved draft stands for the record only while the page holds the version it saved.
        const base = d && (!d.saved || d.version === page.version) ? d : fresh(a.form);
        if (d && base !== d) reach.add('typed past a saved draft');
        base.text += a.kind === 'bad' ? '!' : `${a.form}${i}`;
        Object.assign(base, { changed: true, saved: false, invalid: false });
        drafts[a.form] = base;
        break;
      }
      case 'update': {
        const d = drafts[a.form];
        if (!d) break;
        d.text += `${a.form}${i}`;
        Object.assign(d, { changed: true, saved: false, invalid: false });
        break;
      }
      case 'open':
        drafts[a.form] = fresh(a.form);
        break;
      case 'save': {
        const d = drafts[a.form];
        if (!d || away || d.stale || d.gone || d.saved) break;
        if (d.flight) {
          // Its turn not come yet, it sends the latest when it goes; on its way, newer valid text is one follow-up.
          if (d.flight.sent !== null && d.flight.sent !== d.text && !invalid(d.text)) d.flight.followUp = true;
          break;
        }
        if (d.refusal !== null) reach.add('saved again after a refusal');
        d.refusal = null;
        if (invalid(d.text)) {
          reach.add('invalid not sent');
          d.invalid = true;
          break;
        }
        if (!d.changed) reach.add('opened and saved unchanged');
        d.flight = { sent: null, followUp: false };
        lane.push({ form: a.form, gen: d.gen });
        pump();
        break;
      }
      case 'answer':
        answer(false);
        break;
      case 'partial':
        answer(true);
        break;
      case 'refuse': {
        if (!held) break;
        const d = mine(held.form, held.gen);
        held = null;
        if (d && away) landAway(d);
        else {
          if (d) d.refusal = REFUSED;
          land(d);
        }
        break;
      }
      case 'theirs':
        if (server.deleted) break;
        server.fields.a += 'T';
        server.version += 1;
        break;
      case 'delete':
        server.deleted = true;
        break;
      case 'read':
        read();
        break;
      case 'reload':
        delete drafts[a.form];
        read();
        break;
      case 'leave':
        away = true;
        break;
      case 'back':
        away = false;
        read();
        break;
      case 'switch':
        reach.add('switched org');
        delete drafts.a;
        delete drafts.b;
        away = true;
        break;
    }
    sends.push(sent);
    const view = (form: Form): FormView => {
      const d = drafts[form];
      if (!d) return { kind: null, text: null, version: null, error: null, shown: page.fields[form] };
      const kind = kindOf(d);
      return {
        kind,
        text: d.text,
        version: d.version,
        error: kind === 'gone' ? DELETED : kind === 'stale' ? STALE : kind === 'refused' ? d.refusal : null,
        shown: kind === 'saved' && d.version !== page.version ? page.fields[form] : d.text,
      };
    };
    const va = view('a');
    const vb = view('b');
    const lost = (v: FormView) => v.kind !== null && v.kind !== 'opened' && v.kind !== 'saved' && v.kind !== 'gone';
    views.push({ a: va, b: vb, waiting: !away && (lost(va) || lost(vb)) });
  });
  return { sends, views, reach };
}
