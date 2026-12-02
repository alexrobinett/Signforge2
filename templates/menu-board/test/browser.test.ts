import { expect, it } from 'vitest';
import { brandColourTests, DEMO_KIT, host, layoutFaults, motionContract, NOW, screenFrame, spotData, useTemplate } from '@signforge/template-test';

const t = useTemplate(new URL('..', import.meta.url), {
  a: { theme: 'light', items: Array.from({ length: 7 }, (_, i) => ({ name: `Dish ${i}`, description: 'Good', price: `$${i}`, tag: i ? '' : 'New' })) },
  b: {
    theme: 'dark',
    items: [
      { name: 'Soup', description: 'Hot', price: '$4', tag: '' },
      { name: 'Bread', description: '', price: '$2', tag: 'V' },
    ],
  },
});

const menu = { items: [{ name: 'Soup', description: 'Hot', price: '$4', tag: 'New' }] };
brandColourTests(t, {
  spots: (accent) => [[{ accent, ...menu }], [{ accent, ...menu, theme: 'light' }]],
  onBackdrop: ['.items .tag'],
});

// D's motion (docs/template-spec.md, Motion), read by seeking: a header, seven dishes, one tagged, and a footnote.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`moves as D does, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const durationMs = 11_000;
    const items = Array.from({ length: 7 }, (_, i) => ({ name: `Dish ${i}`, description: 'Good', price: `$${i}`, tag: i ? '' : 'New' }));
    const f = await k.play({ subtitle: 'Lunch', items, footnote: 'Ask about allergens' }, undefined, durationMs);
    expect(await motionContract(f, durationMs)).toEqual([]);
  });

// The board's menu board (#news-design): the header hangs top-left on one baseline, rows are ruled, not cards, prices
// take the text colour and tags are accent words, not pills.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`hangs the header, rules the rows and keeps the accent to the tags, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const items = Array.from({ length: 7 }, (_, i) => ({ name: `Dish ${i}`, description: 'Good', price: `$${i}`, tag: i ? '' : 'New' }));
    const f = await k.play({ title: 'Coffee bar', subtitle: 'Made to order', items }, { colors: DEMO_KIT, shape: 'soft', fonts: {} });
    const seen = await f.evaluate(() => {
      for (const a of document.getAnimations()) a.currentTime = 3000;
      const style = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      const [title, subtitle] = [document.querySelector('h1')!.getBoundingClientRect(), document.querySelector('.subtitle')!.getBoundingClientRect()];
      return {
        left: Math.round(title.left) === Math.round(document.querySelector('.items')!.getBoundingClientRect().left),
        beside: subtitle.left > title.right,
        card: style('.item').backgroundColor,
        rule: style('.item').borderBottomStyle,
        price: style('.price').color === style('.name').color,
        pill: [style('.tag').backgroundColor, style('.tag').textTransform],
      };
    });
    expect(seen).toEqual({ left: true, beside: true, card: 'rgba(0, 0, 0, 0)', rule: 'solid', price: true, pill: ['rgba(0, 0, 0, 0)', 'none'] });
  });

/** Ten rows, each name at its field's 36 characters. */
const longRows = Array.from({ length: 10 }, (_, i) => ({
  name: 'Slow-roasted heirloom tomato tartine',
  description: 'Basil, ricotta and sourdough',
  price: `$${12 + i}.50`,
  tag: i % 3 ? '' : 'Popular',
}));

// #616: ten rows of long names ran past a portrait screen's foot. Every row sits on screen.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`keeps ten rows of 36-character names on screen, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const f = await k.play({ title: 'Lunch menu', subtitle: 'Served until three', items: longRows, footnote: 'Ask about allergens' });
    const seen = await f.evaluate(() => {
      for (const a of document.getAnimations()) a.currentTime = 3000;
      const rows = [...document.querySelectorAll('.item')].map((li) => li.getBoundingClientRect());
      return { rows: rows.length, off: rows.filter((r) => r.top < 0 || r.bottom > innerHeight).length };
    });
    expect(seen).toEqual({ rows: 10, off: 0 });
    expect(await layoutFaults(f)).toEqual([]);
  });

// #89: a till's sold-out items, as a Square source fills them. Marked, each keeps its row with "Sold out" for a price; hidden, it is not drawn.
const tillRows = [
  { name: 'Latte', description: '', price: '$4.50', tag: '', soldOut: false },
  { name: 'Croissant', description: 'Butter', price: '$3.25', tag: '', soldOut: true },
  { name: 'Mocha', description: '', price: '$5.00', tag: '', soldOut: false },
];
for (const soldOut of ['mark', 'hide'] as const)
  it(`${soldOut === 'mark' ? 'marks' : 'hides'} sold-out items`, async () => {
    const k = await screenFrame(t(), 'landscape', {});
    const f = await k.play({ soldOut, items: tillRows });
    const rows = await f.evaluate(() =>
      [...document.querySelectorAll('.item')].map((li) => ({
        name: li.querySelector('.name')!.textContent,
        price: li.querySelector('.price')!.textContent,
        muted: getComputedStyle(li.querySelector('.name')!).color !== getComputedStyle(document.querySelector('h1')!).color,
      })),
    );
    expect(rows).toEqual(
      soldOut === 'mark'
        ? [
            { name: 'Latte', price: '$4.50', muted: false },
            { name: 'Croissant', price: 'Sold out', muted: true },
            { name: 'Mocha', price: '$5.00', muted: false },
          ]
        : [
            { name: 'Latte', price: '$4.50', muted: false },
            { name: 'Mocha', price: '$5.00', muted: false },
          ],
    );
    expect(await layoutFaults(f)).toEqual([]);
  });

it('plays a board with no rows yet, as a spot the agent made starts', async () => {
  const k = await screenFrame(t(), 'portrait', {});
  const f = await k.play({ items: [] });
  expect(await f.evaluate(() => document.querySelectorAll('.item').length)).toBe(0);
});

// The SDK restores the document and inits again on new data, while the old prepare may still be waiting for the faces
// to measure its rows in (docs/template-spec.md). Here the first prepare is held there until the new data has played its
// own prepare: resuming must stop there, changing nothing in the new document.
it('a prepare that new data replaced, resuming after the faces load, leaves the new document as a fresh load', async () => {
  const hst = await host('portrait', true);
  const a = spotData(t().manifest, { theme: 'light', accent: '#22c55e', items: [{ name: 'Soup', description: 'Hot', price: '$4', tag: '' }] });
  const b = spotData(t().manifest, { items: longRows });
  await hst.open('fresh', t().html);
  await hst.init('fresh', b, {}, NOW);
  await hst.waitFor('fresh', 'ready', 1);
  const fresh = await hst.dom('fresh');
  // The new data's board is one the fit steps down.
  expect(fresh).toMatch(/--fit: 0\.\d+/);
  for (const name of ['reset', 'again'] as const) {
    // The first read of `document.fonts.ready` is the first prepare's: it waits there until the
    // test lets it go, and says when it has got there.
    await hst.open(name, t().html, () => {
      const w = window as unknown as { held: Promise<void>; release: () => void };
      const ready = Object.getOwnPropertyDescriptor(FontFaceSet.prototype, 'ready')!.get!;
      const gate = new Promise<void>((r) => (w.release = r));
      let arrived: () => void = () => {};
      w.held = new Promise((r) => (arrived = r));
      let reads = 0;
      Object.defineProperty(document.fonts, 'ready', {
        get(this: FontFaceSet) {
          if (reads++) return ready.call(this);
          arrived();
          return gate.then(() => ready.call(this));
        },
      });
    });
    await hst.init(name, a, {}, NOW);
    await hst.waitFor(name, 'loaded', 1);
    const f = hst.frame(name);
    await f.evaluate(() => (window as unknown as { held: Promise<void> }).held);
    // With a reset between, as the editor sends new data; and with none, which the SDK takes the same way.
    await (name === 'reset' ? hst.init : hst.initAgain)(name, b, {}, NOW);
    await hst.waitFor(name, 'ready', 1);
    // Let the first prepare go, then wait a task: what it does next runs in microtasks before it. What shows that it
    // stopped is that it changes nothing at all in the new document.
    const changes = await f.evaluate(async () => {
      const seen: MutationRecord[] = [];
      const watch = new MutationObserver((records) => seen.push(...records));
      watch.observe(document, { subtree: true, attributes: true, childList: true, characterData: true });
      (window as unknown as { release: () => void }).release();
      await new Promise((r) => setTimeout(r));
      seen.push(...watch.takeRecords());
      watch.disconnect();
      return seen.map((m) => `${m.type} ${(m.target as Element).nodeName ?? ''} ${m.attributeName ?? ''}`);
    });
    expect(changes, name).toEqual([]);
    expect(await hst.dom(name), name).toBe(fresh);
  }
});
