import { expect, it } from 'vitest';
import { brandColourTests, DEMO_KIT, largestImageBox, layoutFaults, motionContract, screenFrame, useTemplate } from '@signforge/template-test';

const t = useTemplate(new URL('..', import.meta.url), {
  a: { promo: 'Buy any 3', product: 'Energy', price: '6' },
  b: { detail: 'All sizes' },
  assetsA: { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' },
  assetsB: { imageLeft: '#ff0', imageCenter: '#0ff', imageRight: '#f0f' },
});

// Text on a fill: 4.5:1 as axe checks it, 3:1 for the large points figure.
brandColourTests(t, {
  spots: () => [[{}]],
  onFill: [
    ['.badge small', '.badge .disc', 4.5],
    ['.badge b', '.badge .disc', 3],
  ],
  onBackdrop: ['.l1'],
});

// Stage (#706, docs/template-spec.md, Motion), read by seeking: the copy behind its edges, the stamp and its rule, the
// three products rising as heroes, the badge and the fine print.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`moves as Stage does, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
    const durationMs = 11_000;
    const f = await k.play({ disclaimer: 'While stocks last' }, undefined, durationMs);
    expect(await motionContract(f, durationMs, { heroes: '.product' })).toEqual([]);
  });

// The longest price the fields allow fits the copy at rest, its figures inside the payoff the rule spans, and stamped
// down from 1.35 stays on the screen.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`fits the longest price at rest and as it stamps, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
    const durationMs = 11_000;
    const f = await k.play({ quantity: '10', price: '99.99' }, undefined, durationMs);
    expect(await layoutFaults(f, '', '', '.payoff')).toEqual([]);
    expect(await motionContract(f, durationMs, { heroes: '.product' })).toEqual([]);
  });

it('with reduced motion, shows the final frame with nothing animating', async () => {
  const k = await screenFrame(t(), 'landscape', { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
  await k.hst.page.emulateMedia({ reducedMotion: 'reduce' });
  const f = await k.play({ disclaimer: 'While stocks last' });
  await k.hst.post('fresh', 'play');
  const still = await f.evaluate(() => ({
    animations: document.getAnimations().length,
    moved: [...document.querySelectorAll<HTMLElement>('.stage *')]
      .filter((el) => !el.matches('.slash, .legal') && (getComputedStyle(el).opacity !== '1' || getComputedStyle(el).transform !== 'none'))
      .map((el) => el.className),
  }));
  expect(still).toEqual({ animations: 0, moved: [] });
});

// #224: with it, a portrait screen gets the landscape rendition, which must never be drawn larger than it is.
it('draws each product within the portraitBox it declares, over the whole spot', async () => {
  const { manifest } = t();
  const k = await screenFrame(t(), 'portrait', { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
  const found: string[] = [];
  for (const data of [{}, { disclaimer: 'While stocks last', detail: 'All sizes' }]) {
    const f = await k.play(data);
    for (const field of ['imageLeft', 'imageCenter', 'imageRight']) {
      const def = manifest.fields[field];
      const box = def?.type === 'image' ? def.portraitBox : undefined;
      const drawn = await largestImageBox(f, `[data-sf-src="${field}"]`, manifest.duration.defaultMs);
      if (!box || drawn.w > box.w || drawn.h > box.h) found.push(`${field} drawn up to ${drawn.w}x${drawn.h}`);
    }
  }
  expect(found).toEqual([]);
}, 120_000);

// The board's c-store promo (#news-design): no glass panel, no gradient text, no spinning ring, still bottles once they
// have arrived, and the points disc in the kit's accent, the one accent.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`has no panel, gradient text or ring, and still bottles; the disc is the accent, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
    const seen = await (await k.play({}, { colors: { ...DEMO_KIT, accent: '#ffd84a' }, shape: 'soft', fonts: {} })).evaluate(() => {
      for (const a of document.getAnimations()) a.currentTime = 3000;
      const style = (sel: string, pseudo?: string) => getComputedStyle(document.querySelector(sel)!, pseudo);
      return {
        panel: style('.copy', '::before').content,
        product: style('.l2').webkitTextFillColor === style('.l2').color && style('.l2').backgroundImage === 'none',
        ring: document.querySelectorAll('.badge svg').length,
        disc: [style('.badge .disc').backgroundColor, style('.badge .disc').boxShadow],
        moving: document.getAnimations().filter((a) => a.playState === 'running' && a.effect!.getComputedTiming().progress !== null).length,
      };
    });
    expect(seen).toEqual({ panel: 'none', product: true, ring: 0, disc: ['rgb(255, 216, 74)', 'none'], moving: 0 });
  });
