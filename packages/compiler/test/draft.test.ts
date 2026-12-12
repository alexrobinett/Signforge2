import type { FieldDef, TemplateManifest } from '@signforge/contract';
import { describe, expect, it } from 'vitest';
import {
  compileProbe,
  chosenImagesOn,
  draftCheck,
  emptyImagesOff,
  planMove,
  sampleAfterEdit,
  sampleFieldsOf,
  sampleShown,
  spotFromDraft,
  type DraftAsset,
  type DraftReads,
  type Probe,
  type SpotDraft,
} from '../src/draft';
import { opts, promo } from './fixtures';

const sha = (c: string) => c.repeat(64);

const photo: DraftAsset = {
  kind: 'image',
  status: 'verified',
  sha256: sha('b'),
  type: 'image/jpeg',
  size: 2000,
  renditions: [
    { orientation: 'landscape', sha256: sha('b'), type: 'image/jpeg', size: 2000, width: 1920, height: 1080, sample: null },
    { orientation: 'portrait', sha256: sha('c'), type: 'image/jpeg', size: 1500, width: 3413, height: 1920, sample: null },
  ],
};
const clip: DraftAsset = { kind: 'video', status: 'verified', sha256: sha('d'), type: 'video/mp4', size: 9000, renditions: [] };

/** An org with the promo template (approved), a photo and a clip; `assets` overrides them by id, `manifest` the template's. */
function reads(assets: Record<string, DraftAsset | undefined> = {}, manifest = promo): DraftReads {
  const all: Record<string, DraftAsset | undefined> = { photo, clip, ...assets };
  return {
    asset: (id) => all[id],
    templateVersion: (id) => (id === 'tpv_promo' ? { key: 'base/promo@1.0.0', manifest, html: sha('a'), size: 1000, status: 'approved' } : undefined),
  };
}

const draft = (d: Partial<SpotDraft> & Pick<SpotDraft, 'kind'>): SpotDraft => ({
  id: 'deal',
  name: 'Deal',
  durationMs: 8000,
  templateVersionId: null,
  data: null,
  assets: null,
  bindings: null,
  assetId: null,
  fit: null,
  url: null,
  ...d,
});

describe('draftCheck', () => {
  const fields: Record<string, FieldDef> = {
    photo: { type: 'image', label: 'Photo' },
    logo: { type: 'image', label: 'Logo' },
    target: { type: 'datetime', label: 'Target' },
    opens: { type: 'date', label: 'Opens', default: '2026-12-01' },
    closes: { type: 'date', label: 'Closes', default: '2026-12-31' },
    title: { type: 'text', label: 'Title' },
    events: {
      type: 'list',
      label: 'Events',
      item: { name: { type: 'text', label: 'Name' }, at: { type: 'datetime', label: 'At', min: '2026-01-01T00:00' }, day: { type: 'date', label: 'Day' } },
    },
  };

  it('leaves out an image with no asset and a date or datetime not picked: what a draft may save without, and a publish holds back for', () => {
    // A default stands in for a value left out; a value cleared to '' is not picked.
    const draft = { data: { target: '', closes: '', title: '', extra: 1 }, assets: { logo: 'ast_1' }, bindings: {} };
    const checked = draftCheck(fields, draft);
    expect(Object.keys(checked.fields)).toEqual(['logo', 'opens', 'title', 'events']);
    expect(checked.data).toEqual({ extra: 1, title: '' });
    expect(Object.keys(draftCheck(fields, { ...draft, data: { target: '2026-12-24T18:00' } }).fields)).toEqual([
      'logo',
      'target',
      'opens',
      'closes',
      'title',
      'events',
    ]);
  });

  it('keeps a bound date, unpicked or not, as it keeps a bound image: a bound field needs its fallback', () => {
    const checked = draftCheck(fields, { data: { target: '' }, assets: {}, bindings: { target: {}, photo: {} } });
    expect(Object.keys(checked.fields)).toEqual(['photo', 'target', 'opens', 'closes', 'title', 'events']);
    expect(checked.data).toEqual({ target: '' });
  });

  it("checks a list row with a value its field takes in an unpicked date's place, and the rest of the row as it is", () => {
    const events = [{ name: 'Doors', at: '', day: '' }, { name: 'Talk', at: '2026-11-27T18:00', day: '2026-11-27' }, { name: 'Late' }];
    expect(draftCheck(fields, { data: { events }, assets: {}, bindings: {} }).data).toEqual({
      events: [
        { name: 'Doors', at: '2026-01-01T00:00', day: '1900-01-01' },
        { name: 'Talk', at: '2026-11-27T18:00', day: '2026-11-27' },
        { name: 'Late', at: '2026-01-01T00:00', day: '1900-01-01' },
      ],
    });
  });
});

describe('spotFromDraft', () => {
  it("turns a template draft into the contract's spot: the rendition for the orientation, the template and its bundle, bindings as a screen reads them", () => {
    const into = { templates: {}, files: {} };
    const { spot, problems } = spotFromDraft(
      draft({
        kind: 'template',
        templateVersionId: 'tpv_promo',
        data: { title: 'Two for $4' },
        assets: { photo: 'photo' },
        bindings: { title: { dataSourceId: 'src_menu', path: 'items.0.name' } },
      }),
      'portrait',
      reads(),
      into,
    );
    expect(problems).toEqual([]);
    expect(spot).toEqual({
      id: 'deal',
      name: 'Deal',
      durationMs: 8000,
      kind: 'template',
      template: 'base/promo@1.0.0',
      data: { title: 'Two for $4' },
      assets: { photo: sha('c') },
      bindings: { title: { source: 'src_menu', path: 'items.0.name' } },
    });
    expect(into).toEqual({
      templates: { 'base/promo@1.0.0': { manifest: promo, html: sha('a') } },
      files: { [sha('a')]: { size: 1000, type: 'text/html' }, [sha('c')]: { size: 1500, type: 'image/jpeg' } },
    });
  });

  it("lists a rendition's sample in its file entry, and the sample among the files", () => {
    const sampled: DraftAsset = {
      ...photo,
      renditions: [
        photo.renditions[0]!,
        { orientation: 'portrait', sha256: sha('c'), type: 'image/jpeg', size: 1500, width: 3413, height: 1920, sample: { sha256: sha('e'), size: 300 } },
      ],
    };
    const into = { templates: {}, files: {} };
    const { spot } = spotFromDraft(draft({ kind: 'image', assetId: 'photo' }), 'portrait', reads({ photo: sampled }), into);
    expect(spot).toMatchObject({ file: sha('c') });
    expect(into.files).toEqual({ [sha('c')]: { size: 1500, type: 'image/jpeg', sample: sha('e') }, [sha('e')]: { size: 300, type: 'image/png' } });
  });

  describe("a portrait screen's rendition, by the box the field declares (#224)", () => {
    const boxed = (portraitBox: { w: number; h: number }) => ({
      ...promo,
      fields: { ...promo.fields, photo: { type: 'image' as const, label: 'Photo', portraitBox } },
    });
    /** The file a portrait screen gets for the template's photo. */
    const portraitFile = (manifest = promo, asset = photo) => {
      const { spot } = spotFromDraft(
        draft({ kind: 'template', templateVersionId: 'tpv_promo', assets: { photo: 'photo' } }),
        'portrait',
        reads({ photo: asset }, manifest),
        { templates: {}, files: {} },
      );
      return spot?.kind === 'template' ? spot.assets.photo : undefined;
    };

    it('is the landscape one when it covers the box with fewer pixels', () => {
      expect(portraitFile(boxed({ w: 1120, h: 910 }))).toBe(sha('b'));
    });

    it('is the landscape one drawn at most 1.25 times its size', () => {
      expect(portraitFile(boxed({ w: 1120, h: 1230 }))).toBe(sha('b'));
      expect(portraitFile(boxed({ w: 1120, h: 1350 }))).toBe(sha('b'));
    });

    // Announcement 1.1.2's box: Night grows the photo into what the rest leaves (review of #537).
    it("is Announcement's: the portrait one for a 16:9 photo, the landscape one for a 4:3", () => {
      const box = boxed({ w: 1120, h: 1750 });
      expect(portraitFile(box)).toBe(sha('c'));
      const fourThree: DraftAsset = {
        ...photo,
        renditions: [
          { ...photo.renditions[0]!, width: 1920, height: 1440 },
          { ...photo.renditions[1]!, width: 2560, height: 1920 },
        ],
      };
      expect(portraitFile(box, fourThree)).toBe(sha('b'));
    });

    it('is the portrait one with no box, or a box the landscape one covers only past 1.25 times', () => {
      expect(portraitFile()).toBe(sha('c'));
      expect(portraitFile(boxed({ w: 1080, h: 1351 }))).toBe(sha('c'));
    });

    it('is the portrait one for a tall photo, whose landscape rendition is the larger', () => {
      const tall: DraftAsset = {
        ...photo,
        renditions: [
          { ...photo.renditions[0]!, width: 1920, height: 2560 },
          { ...photo.renditions[1]!, width: 1440, height: 1920 },
        ],
      };
      expect(portraitFile(boxed({ w: 1120, h: 910 }), tall)).toBe(sha('c'));
    });

    it('is its own for an SVG, which has no pixel size', () => {
      const svg: DraftAsset = { ...photo, renditions: photo.renditions.map((r) => ({ ...r, width: null, height: null })) };
      expect(portraitFile(boxed({ w: 1120, h: 910 }), svg)).toBe(sha('c'));
    });
  });

  it('gives a spot with no bindings none at all', () => {
    const { spot } = spotFromDraft(draft({ kind: 'template', templateVersionId: 'tpv_promo', bindings: {} }), 'landscape', reads(), {
      templates: {},
      files: {},
    });
    expect(spot).not.toHaveProperty('bindings');
  });

  it('refuses an image or video draft with no asset, and draws nothing', () => {
    for (const kind of ['image', 'video'] as const) {
      expect(spotFromDraft(draft({ kind }), 'landscape', reads(), { templates: {}, files: {} })).toEqual({ problems: ['no asset'] });
    }
  });

  it('plays a video as its own file, and an image fitted to cover unless the draft says otherwise', () => {
    const files = {};
    expect(spotFromDraft(draft({ kind: 'video', assetId: 'clip' }), 'portrait', reads(), { templates: {}, files }).spot).toMatchObject({
      file: sha('d'),
      fit: 'cover',
    });
    expect(files).toEqual({ [sha('d')]: { size: 9000, type: 'video/mp4' } });
    expect(spotFromDraft(draft({ kind: 'image', assetId: 'photo', fit: 'contain' }), 'landscape', reads(), { templates: {}, files }).spot).toMatchObject({
      file: sha('b'),
      fit: 'contain',
    });
  });

  it('gives only a verified asset a file: one still being checked, rejected or missing is refused, and adds no file', () => {
    const into = { templates: {}, files: {} };
    expect(spotFromDraft(draft({ kind: 'image', assetId: 'photo' }), 'landscape', reads({ photo: { ...photo, status: 'pending' } }), into)).toEqual({
      problems: ['asset photo is still being checked'],
    });
    expect(
      spotFromDraft(
        draft({ kind: 'template', templateVersionId: 'tpv_promo', assets: { photo: 'clip' } }),
        'landscape',
        reads({ clip: { ...clip, status: 'rejected' } }),
        { templates: {}, files: {} },
      ),
    ).toEqual({ problems: ['asset clip was rejected'] });
    expect(spotFromDraft(draft({ kind: 'image', assetId: 'gone' }), 'landscape', reads(), into)).toEqual({ problems: ['asset gone does not exist'] });
    expect(
      spotFromDraft(draft({ kind: 'image', assetId: 'photo' }), 'portrait', reads({ photo: { ...photo, renditions: photo.renditions.slice(0, 1) } }), into),
    ).toEqual({ problems: ['asset photo has no portrait rendition'] });
    expect(into).toEqual({ templates: {}, files: {} });
  });

  it('refuses a template version the org does not have, or a draft version, in the words the publish uses', () => {
    expect(spotFromDraft(draft({ kind: 'template', templateVersionId: 'tpv_gone' }), 'landscape', reads(), { templates: {}, files: {} })).toEqual({
      problems: ['template version tpv_gone does not exist'],
    });
    const drafted: DraftReads = { ...reads(), templateVersion: (id) => ({ ...reads().templateVersion(id)!, status: 'draft' }) };
    const into = { templates: {}, files: {} };
    expect(spotFromDraft(draft({ kind: 'template', templateVersionId: 'tpv_promo' }), 'landscape', drafted, into)).toEqual({
      problems: ['template base/promo@1.0.0 is draft; only an approved version can be published'],
    });
    expect(into).toEqual({ templates: {}, files: {} });
  });
});

describe('compileProbe', () => {
  const probe: Pick<Probe, 'orientation' | 'timezone' | 'dataSources'> = { orientation: 'landscape', timezone: 'Europe/London', dataSources: [] };

  it('compiles a probe screen playing the drafts, each once, in a playlist of its own', async () => {
    const { manifest, problems } = await compileProbe(
      { ...probe, spots: [draft({ kind: 'image', assetId: 'photo' }), draft({ id: 'page', kind: 'url', url: 'https://example.com/' })] },
      reads(),
      opts(),
    );
    expect(problems).toEqual([]);
    expect(manifest!.screen).toEqual({ id: 'draft-check', name: 'Draft check', timezone: 'Europe/London', orientation: 'landscape' });
    expect(manifest!.playlists[manifest!.defaultPlaylist]!.items).toEqual([{ spot: 'deal' }, { spot: 'page' }]);
  });

  it('compiles nothing when a draft cannot be a spot, and says why once', async () => {
    expect(await compileProbe({ ...probe, spots: [draft({ kind: 'image' })] }, reads(), opts())).toEqual({ problems: ['spot deal: no asset'], refused: true });
    const pending = { ...draft({ kind: 'template', templateVersionId: 'tpv_promo', assets: { photo: 'photo' } }), durationMs: 1 };
    expect(await compileProbe({ ...probe, spots: [pending] }, reads({ photo: { ...photo, status: 'pending' } }), opts())).toEqual({
      problems: ['spot deal: asset photo is still being checked'],
      refused: true,
    });
  });

  it("adds the compiler's own problems, such as data the template refuses", async () => {
    const { manifest, problems, refused } = await compileProbe(
      { ...probe, spots: [draft({ kind: 'template', templateVersionId: 'tpv_promo', data: { title: 'x'.repeat(41) }, assets: { photo: 'photo' } })] },
      reads(),
      opts(),
    );
    expect(manifest).toBeUndefined();
    expect(problems).toEqual(['spot deal: field "title" is longer than 40']);
    expect(refused).toBe(false);
  });
});

describe('a spot’s sample fields (#360)', () => {
  const rows = [
    { label: 'A', value: '1' },
    { label: 'B', value: '2' },
    { label: 'C', value: '3' },
  ];
  // The facts' default is the sample rows, as New spot starts a list from its template's default.
  const fields: Record<string, FieldDef> = {
    headline: { type: 'text', label: 'Headline', default: 'Doors open' },
    greeting: { type: 'text', label: 'Greeting', default: '' },
    facts: { type: 'list', label: 'Facts', item: { label: { type: 'text', label: 'Label' }, value: { type: 'text', label: 'Value' } }, default: rows },
  };
  const data = { headline: 'Doors open', greeting: '', facts: rows };
  const sample = sampleFieldsOf({ fields }, data) ?? { texts: [], lists: {} };

  it('are the texts holding words and every cell of every list row', () => {
    expect(sample).toEqual({
      texts: ['headline'],
      lists: {
        facts: [
          ['label', 'value'],
          ['label', 'value'],
          ['label', 'value'],
        ],
      },
    });
    expect(sampleFieldsOf({ fields }, { headline: '', facts: [] })).toBeNull();
  });

  // A row's image is a feed's photo, which the form cannot edit: marked, it would hold the spot in sample text for good.
  it('leave out a row image, which no edit could clear', () => {
    const stories: Record<string, FieldDef> = {
      items: { type: 'list', label: 'Stories', item: { title: { type: 'text', label: 'Title' }, image: { type: 'image', label: 'Photo' } } },
    };
    const sampleRows = [{ title: 'One' }, { title: 'Two' }];
    const marked = sampleFieldsOf({ fields: stories }, { items: sampleRows });
    expect(marked).toEqual({ texts: [], lists: { items: [['title'], ['title']] } });
    // Rewriting each title clears the spot of sample text.
    const after = { data: { items: [{ title: 'Real one' }, { title: 'Real two' }] }, bindings: {} };
    expect(sampleAfterEdit(marked!, stories, { data: { items: sampleRows } }, after)).toBeNull();
  });

  it('lose a text whose saved value changed, or that is bound, and keep one saved unchanged', () => {
    expect(sampleAfterEdit(sample, fields, { data }, { data, bindings: {} })).toEqual(sample);
    expect(sampleAfterEdit(sample, fields, { data }, { data: { ...data, headline: 'Closed' }, bindings: {} })?.texts).toEqual([]);
    expect(sampleAfterEdit(sample, fields, { data }, { data, bindings: { headline: {} } })?.texts).toEqual([]);
  });

  it('lose a list cell by cell, a row once every cell is edited, and a bound list whole', () => {
    const one = sampleAfterEdit(sample, fields, { data }, { data: { ...data, facts: [{ label: 'X', value: '1' }, rows[1], rows[2]] }, bindings: {} });
    expect(one?.lists.facts).toEqual([['value'], ['label', 'value'], ['label', 'value']]);
    expect(sampleAfterEdit(sample, fields, { data }, { data, bindings: { facts: {} } })).toEqual({ texts: ['headline'], lists: {} });
  });

  it('drop a removed row, the rows after it moving up, and mark nothing on an added one', () => {
    expect(sampleAfterEdit(sample, fields, { data }, { data: { ...data, facts: [rows[0], rows[2]] }, bindings: {} })?.lists.facts).toEqual([
      ['label', 'value'],
      ['label', 'value'],
    ]);
    expect(sampleAfterEdit(sample, fields, { data }, { data: { ...data, facts: [...rows, { label: 'D', value: '4' }] }, bindings: {} })?.lists.facts).toEqual([
      ['label', 'value'],
      ['label', 'value'],
      ['label', 'value'],
      [],
    ]);
  });

  it('keep a text or list left out, which screens show as its template default, sample still', () => {
    expect(sampleAfterEdit(sample, fields, { data }, { data: { greeting: '' }, bindings: {} })).toEqual(sample);
  });

  it('follow rows that moved, by what they hold, not where they are', () => {
    const swapped = [{ ...rows[2], value: 'Three' }, rows[1], rows[0]];
    expect(sampleAfterEdit(sample, fields, { data }, { data: { ...data, facts: swapped }, bindings: {} })?.lists.facts).toEqual([
      ['label'],
      ['label', 'value'],
      ['label', 'value'],
    ]);
  });

  it('keep a sample row’s marks when a row sharing a cell with it is added before it', () => {
    const where = { label: 'A', value: 'Lobby' };
    expect(sampleAfterEdit(sample, fields, { data }, { data: { ...data, facts: [where, ...rows] }, bindings: {} })?.lists.facts).toEqual([
      [],
      ['label', 'value'],
      ['label', 'value'],
      ['label', 'value'],
    ]);
  });

  it('pair rows sharing a cell by the most cells held, not left to right, when they are reordered', () => {
    const shared = [
      { label: 'Where', value: 'Pier' },
      { label: 'Where', value: 'Dock' },
    ];
    const two = {
      lists: {
        facts: [
          ['label', 'value'],
          ['label', 'value'],
        ],
      },
      texts: [],
    };
    const before = { data: { facts: shared } };
    // The second row edited and moved first: left to right it would take the first row's marks.
    const after = { data: { facts: [{ label: 'Where', value: 'Lobby' }, shared[0]] }, bindings: {} };
    expect(sampleAfterEdit(two, fields, before, after)?.lists.facts).toEqual([['label'], ['label', 'value']]);
  });

  it('keep a list cell left out, which screens show as its item default, sample still', () => {
    const withItemDefault: Record<string, FieldDef> = {
      facts: { type: 'list', label: 'Facts', item: { label: { type: 'text', label: 'Label', default: 'Opening hours' } } },
    };
    const one = { texts: [], lists: { facts: [['label']] } };
    expect(sampleAfterEdit(one, withItemDefault, { data: { facts: [{ label: 'Opening hours' }] } }, { data: { facts: [{}] }, bindings: {} })).toEqual(one);
  });

  it('are none once every piece is edited', () => {
    const edited = { headline: 'Closed', greeting: '', facts: rows.map((r) => ({ label: `${r.label}!`, value: `${r.value}!` })) };
    expect(sampleAfterEdit(sample, fields, { data }, { data: edited, bindings: {} })).toBeNull();
  });
});

describe('what a toggle switches off (#850, #851)', () => {
  const fields: Record<string, FieldDef> = {
    headline: { type: 'text', label: 'Headline', default: 'Pier 9' },
    qrLabel: { type: 'text', label: 'QR code label', default: 'Scan' },
    facts: { type: 'list', label: 'Facts', item: { value: { type: 'text', label: 'Value' } }, default: [] },
    photo: { type: 'image', label: 'Photo' },
    logo: { type: 'image', label: 'Logo' },
    showQr: { type: 'boolean', label: 'Show the QR code', default: true },
    showFacts: { type: 'boolean', label: 'Show the facts', default: true },
    showPhoto: { type: 'boolean', label: 'Show the photo', default: true },
  };
  const sample = { texts: ['headline', 'qrLabel'], lists: { facts: [['value']] } };

  it('asks about the sample fields a screen would show, not those switched off, and again once ticked on', () => {
    expect(sampleShown(fields, sample, { data: {}, bindings: {} })).toEqual(['headline', 'qrLabel', 'facts']);
    expect(sampleShown(fields, sample, { data: { showQr: false, showFacts: false }, bindings: {} })).toEqual(['headline']);
    expect(sampleShown(fields, sample, { data: { showQr: true }, bindings: {} })).toEqual(['headline', 'qrLabel', 'facts']);
    // A bound toggle may turn on with the next snapshot.
    expect(sampleShown(fields, sample, { data: { showQr: false }, bindings: { showQr: { dataSourceId: 'ds_1', path: 'qr' } } })).toContain('qrLabel');
    expect(sampleShown(fields, null, { data: {}, bindings: {} })).toEqual([]);
  });

  it("starts New spot's images it has no asset for switched off; one given, one with no toggle, or a bound toggle stand", () => {
    expect(emptyImagesOff(fields, { headline: 'Pier 9' }, {}, {})).toEqual({ headline: 'Pier 9', showPhoto: false });
    expect(emptyImagesOff(fields, {}, { photo: 'ast_1' }, {})).toEqual({});
    expect(emptyImagesOff(fields, {}, {}, { showPhoto: { dataSourceId: 'ds_1', path: 'p' } })).toEqual({});
  });

  it('ticks an image on when a change chooses it while its toggle is off, unless the change sets the toggle itself', () => {
    const off = { data: { showPhoto: false }, assets: { photo: 'ast_1' }, bindings: {} };
    expect(chosenImagesOn(fields, {}, off)).toEqual({ showPhoto: true });
    expect(chosenImagesOn(fields, { photo: 'ast_0' }, off)).toEqual({ showPhoto: true });
    // Given in the same change, the toggle says what is meant.
    expect(chosenImagesOn(fields, {}, off, { showPhoto: false })).toEqual({ showPhoto: false });
    // Not chosen by this change (kept, or removed), or its toggle bound: left as it is.
    expect(chosenImagesOn(fields, { photo: 'ast_1' }, off)).toEqual({ showPhoto: false });
    expect(chosenImagesOn(fields, { photo: 'ast_1' }, { ...off, assets: {} })).toEqual({ showPhoto: false });
    expect(chosenImagesOn(fields, {}, { ...off, bindings: { showPhoto: { dataSourceId: 'ds_1', path: 'p' } } })).toEqual({ showPhoto: false });
  });
});

describe('planMove (#451)', () => {
  const v1: TemplateManifest = {
    ...promo,
    fields: {
      title: { type: 'text', label: 'Title', default: 'Hello' },
      note: { type: 'text', label: 'Note' },
      photo: { type: 'image', label: 'Photo' },
      items: { type: 'list', label: 'Items', item: { name: { type: 'text', label: 'Name' }, hot: { type: 'boolean', label: 'Hot', default: false } } },
    },
  };
  const v2: TemplateManifest = {
    ...promo,
    version: '1.1.0',
    fields: {
      title: { type: 'text', label: 'Title', default: 'Hello there' },
      items: { type: 'list', label: 'Items', item: { name: { type: 'text', label: 'Name' } } },
      badge: { type: 'text', label: 'Badge', default: 'New' },
      count: { type: 'number', label: 'Count', min: 3 },
      lines: { type: 'list', label: 'Lines', item: { line: { type: 'text', label: 'Line' } }, default: [{ line: 'One' }] },
    },
  };
  const empty = { data: {}, assets: {}, bindings: {}, sample: null };

  it('drops and names each value whose field the target lacks, at the top and in list rows, and carries the rest', () => {
    const plan = planMove(
      {
        data: { title: 'Mine', note: 'Gone', items: [{ name: 'Tea', hot: true }] },
        assets: { photo: 'ast_1' },
        bindings: { note: { dataSourceId: 'ds_1', path: 'x' } },
        sample: null,
      },
      v1,
      v2,
    );
    expect(plan.dropped.sort()).toEqual(['items.hot', 'note', 'photo']);
    expect(plan.data).toEqual({ title: 'Mine', items: [{ name: 'Tea' }], badge: '', count: 3, lines: [] });
    expect(plan.assets).toEqual({});
    expect(plan.bindings).toEqual({});
    expect(plan.sample).toBeNull();
  });

  it("starts a field new in the target as a new spot's start data starts it: text and lists empty, a default left to stand", () => {
    expect(planMove(empty, v1, v2).data).toEqual({ badge: '', count: 3, lines: [] });
  });

  it("gives sample copy still as the old version gave it the new version's, still marked, and new text and lists theirs", () => {
    const plan = planMove({ ...empty, sample: { texts: ['title'], lists: {} } }, v1, v2);
    expect(plan.data).toEqual({ title: 'Hello there', badge: 'New', count: 3, lines: [{ line: 'One' }] });
    expect(plan.sample).toEqual({ texts: ['title', 'badge'], lists: { lines: [['line']] } });
  });

  it('leaves a sample-marked text that shows other words alone, and keeps no mark for a dropped field or row cell', () => {
    const plan = planMove(
      {
        data: { title: 'Typed', note: 'x', items: [{ name: 'Tea', hot: true }] },
        assets: {},
        bindings: {},
        sample: { texts: ['note'], lists: { items: [['name', 'hot']] } },
      },
      v1,
      v2,
    );
    expect(plan.data.title).toBe('Typed');
    expect(plan.sample).toEqual({ texts: ['badge'], lists: { items: [['name']], lines: [['line']] } });
  });
});
