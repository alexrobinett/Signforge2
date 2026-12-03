import { describe, expect, it } from 'vitest';
import type { BrandColors, Orientation } from '@signforge/contract';
import { host, motionContract, noDemoAndLight, NOW, paintedContrast, screenFrame, spotData, useTemplate, type Data } from '@signforge/template-test';

const t = useTemplate(new URL('..', import.meta.url), {
  a: { code: 61, isDay: 1, sunrise: NOW / 1000 - 3600, sunset: NOW / 1000 + 7200 },
  b: { code: 71, isDay: 0, temp: 30, sunrise: NOW / 1000 - 11 * 3600, sunset: NOW / 1000 - 3600 },
});

describe('weather: the sun and moon follow sunrise, sunset and the screen clock (#70)', () => {
  // Sunrise 12:00 UTC, sunset 22:00 UTC (Unix seconds, as Open-Meteo sends them with timeformat=unixtime).
  const sunrise = Date.parse('2026-11-17T12:00:00Z') / 1000;
  const sunset = Date.parse('2026-11-17T22:00:00Z') / 1000;
  const clock = (iso: string) => Date.parse(iso);

  /**
   * One weather frame; `scene(data, at)` inits it with the clock at `at` and returns what it draws once
   * its intro is over: the orb's centre as a fraction of the frame, and the stage's scene classes.
   */
  async function weather() {
    const hst = await host();
    await hst.open('fresh', t().html);
    let inits = 0;
    return async (data: Data, at: number) => {
      await hst.init('fresh', spotData(t().manifest, data), {}, at);
      await hst.waitFor('fresh', 'ready', ++inits);
      return hst.frame('fresh').evaluate(() => {
        // Every animation to just after the intro: the orb at rest, before the outro.
        for (const a of document.getAnimations()) a.currentTime = 1500;
        const r = document.querySelector('.orb')!.getBoundingClientRect();
        const stage = document.getElementById('stage')!;
        return {
          x: (r.left + r.width / 2) / innerWidth,
          y: (r.top + r.height / 2) / innerHeight,
          classes: [...stage.classList].filter((c) => ['day', 'night', 'dawn', 'dusk'].includes(c)).sort(),
          sun: getComputedStyle(document.querySelector('.orb .rays')!).display !== 'none',
          glow: getComputedStyle(document.querySelector('.glow')!).backgroundImage !== 'none',
        };
      });
    };
  }

  it('places the sun low at sunrise, high at midday and low at sunset, with dawn and dusk skies around them', async () => {
    const scene = await weather();
    const data = { code: 0, sunrise, sunset };
    const rise = await scene(data, clock('2026-11-17T12:05:00Z'));
    const noon = await scene(data, clock('2026-11-17T17:00:00Z'));
    const set = await scene(data, clock('2026-11-17T21:55:00Z'));

    for (const s of [rise, noon, set]) expect(s.sun).toBe(true);
    expect(rise.y).toBeGreaterThan(0.8);
    expect(set.y).toBeGreaterThan(0.8);
    expect(noon.y).toBeLessThan(0.35);
    // East to west: rises on the left, sets on the right.
    expect(rise.x).toBeLessThan(noon.x);
    expect(noon.x).toBeLessThan(set.x);
    expect(rise.classes).toEqual(['dawn', 'day']);
    expect(noon.classes).toEqual(['day']);
    expect(set.classes).toEqual(['day', 'dusk']);
    expect(rise.glow).toBe(true);
    expect(set.glow).toBe(true);
    expect(noon.glow).toBe(false);
  });

  it('carries the moon across the night, from sunset to the next sunrise', async () => {
    const scene = await weather();
    const data = { code: 0, sunrise, sunset };
    const early = await scene(data, clock('2026-11-17T22:30:00Z'));
    const middle = await scene(data, clock('2026-11-18T05:00:00Z'));
    // Before the next sunrise, with the same (yesterday's) data: the times repeat a day later.
    const late = await scene(data, clock('2026-11-18T11:40:00Z'));

    for (const s of [early, middle, late]) {
      expect(s.sun).toBe(false);
      expect(s.classes).toContain('night');
    }
    expect(early.y).toBeGreaterThan(0.7);
    expect(late.y).toBeGreaterThan(0.7);
    expect(middle.y).toBeLessThan(0.35);
    expect(early.x).toBeLessThan(middle.x);
    expect(middle.x).toBeLessThan(late.x);
    expect(middle.classes).toEqual(['night']);
    expect(late.classes).toEqual(['dawn', 'night']);
  });

  it('a spot left playing across sunset goes from day to dusk to night with no new data', async () => {
    const scene = await weather();
    const data = { code: 2, sunrise, sunset };
    const seen = [];
    // The player prepares every play afresh with the screen's time, from the same snapshot.
    for (const at of ['2026-11-17T20:30:00Z', '2026-11-17T21:50:00Z', '2026-11-17T22:15:00Z', '2026-11-17T23:30:00Z'])
      seen.push((await scene(data, clock(at))).classes);
    expect(seen).toEqual([['day'], ['day', 'dusk'], ['dusk', 'night'], ['night']]);
  });

  it('every text in the forecast card reads (AA) as painted, at every time of day, in every condition, with and without a kit', async () => {
    const hst = await host();
    await hst.open('fresh', t().html);
    const light: BrandColors = {
      primary: '#0f766e',
      onPrimary: '#ffffff',
      accent: '#b45309',
      onAccent: '#ffffff',
      background: '#f8fafc',
      surface: '#ffffff',
      text: '#0f172a',
      muted: '#475569',
    };
    const kits = noDemoAndLight(light);
    const phases: [string, Data, string][] = [
      ['day', { isDay: 1 }, '2026-11-17T17:00:00Z'],
      ['night', { isDay: 0 }, '2026-11-17T17:00:00Z'],
      ['dawn', { sunrise, sunset }, '2026-11-17T11:50:00Z'],
      ['midday', { sunrise, sunset }, '2026-11-17T17:00:00Z'],
      ['dusk', { sunrise, sunset }, '2026-11-17T22:10:00Z'],
      ['midnight', { sunrise, sunset }, '2026-11-18T05:00:00Z'],
    ];
    const codes = [0, 2, 3, 45, 63, 71, 95];
    const found: string[] = [];
    let inits = 0;
    for (const [kit, theme] of kits)
      for (const [phase, data, at] of phases)
        for (const code of codes) {
          await hst.init('fresh', spotData(t().manifest, { ...data, code }), {}, clock(at), theme);
          await hst.waitFor('fresh', 'ready', ++inits);
          const low = await paintedContrast(hst.page, hst.frame('fresh'));
          for (const l of low) found.push(`${kit}, ${phase}, code ${code}: ${l}`);
        }
    expect(found).toEqual([]);
    // 252 screenshots, each kit, time of day and condition painting the card differently: 17 s on a laptop, 84 s on
    // CI's runner (run 45109076539).
  }, 240_000);

  it('without sunrise and sunset, follows isDay as before, whatever the clock says', async () => {
    const scene = await weather();
    const day = await scene({ code: 0, isDay: 1 }, clock('2026-11-18T03:00:00Z'));
    const day2 = await scene({ code: 0, isDay: 1 }, clock('2026-11-17T21:55:00Z'));
    const night = await scene({ code: 0, isDay: 0 }, clock('2026-11-17T17:00:00Z'));
    expect(day.classes).toEqual(['day']);
    expect(day.sun).toBe(true);
    expect(night.classes).toEqual(['night']);
    expect(night.sun).toBe(false);
    expect(day2).toEqual(day);
    expect(day.glow).toBe(false);
    // The sun's old fixed place: right of centre, halfway down.
    expect(day.x).toBeCloseTo(0.765, 2);
    expect(day.y).toBeCloseTo(0.5, 2);
  });
});

// Rain's slant is drawn into its square tile (#96): each layer slides one tile left and four down a turn, which lands the
// pattern on itself, and it covers the frame all the way through, whatever the screen's shape.
describe('rain: its slide and its cover (#96)', () => {
  const shapes: [string, Orientation, { long: number; short: number }][] = [
    ['16:9', 'landscape', { long: 1920, short: 1080 }],
    ['9:16', 'portrait', { long: 1920, short: 1080 }],
    ['8:1', 'landscape', { long: 2880, short: 360 }],
    ['1:8', 'portrait', { long: 2880, short: 360 }],
    ['1:1', 'landscape', { long: 1080, short: 1080 }],
  ];
  for (const [shape, orientation, size] of shapes)
    it(`slides a tile left and four down, and covers a ${shape} frame through its turn`, async () => {
      const hst = await host(orientation, size);
      await hst.open('fresh', t().html);
      await hst.init('fresh', spotData(t().manifest, { code: 63 }));
      await hst.waitFor('fresh', 'ready', 1);
      const found = await hst.frame('fresh').evaluate(() => {
        const out: string[] = [];
        const layers = [...document.querySelectorAll<HTMLElement>('#fx .rain')];
        if (layers.length !== 2) out.push(`${layers.length} rain layers, not 2`);
        for (const [i, el] of layers.entries()) {
          const tile = Number.parseFloat(el.style.getPropertyValue('--tile'));
          const [turn] = el.getAnimations();
          turn!.pause();
          const ms = Number(turn!.effect!.getComputedTiming().duration);
          const at = (part: number) => {
            turn!.currentTime = part * ms;
            return el.getBoundingClientRect();
          };
          const [start, half] = [at(0), at(0.5)];
          const slide = [Math.round((half.left - start.left) * 2), Math.round((half.top - start.top) * 2)];
          if (slide[0] !== -tile || slide[1] !== 4 * tile) out.push(`layer ${i} slides ${slide} a turn, not ${[-tile, 4 * tile]}`);
          if (getComputedStyle(el).backgroundSize !== `${tile}px ${tile}px`) out.push(`layer ${i}'s tile is ${getComputedStyle(el).backgroundSize}`);
          for (const part of [0, 0.25, 0.5, 0.75, 0.999]) {
            const r = at(part);
            if (r.left > 0 || r.top > 0 || r.right < innerWidth || r.bottom < innerHeight)
              out.push(
                `layer ${i} at ${part} of its turn leaves ${[r.left, r.top, r.right, r.bottom].map(Math.round)} of ${innerWidth}x${innerHeight} uncovered`,
              );
          }
        }
        return out;
      });
      expect(found).toEqual([]);
    });
});

// D's motion (docs/template-spec.md, Motion), read by seeking: a clear day with the sun, rain by day and snow by night.
// Falling rain or snow is the weather's own loop.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`moves as D does, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const durationMs = 11_000;
    const found: string[] = [];
    const skies: Data[] = [
      { code: 1, isDay: 1, sunrise: NOW / 1000 - 3600, sunset: NOW / 1000 + 7200 },
      { code: 61, isDay: 1, sunrise: NOW / 1000 - 3600, sunset: NOW / 1000 + 7200 },
      { code: 71, isDay: 0, temp: 30, sunrise: NOW / 1000 - 11 * 3600, sunset: NOW / 1000 - 3600 },
    ];
    for (const sky of skies)
      for (const line of await motionContract(await k.play(sky, undefined, durationMs), durationMs, { loops: '.fall' })) found.push(`${sky.code}: ${line}`);
    expect(found).toEqual([]);
  });

// The board's weather (#news-design): the glass card kept, lighter, with a hairline edge and no shadow; no clouds parked
// on the top edge; the city in title case, its descenders clear of the figures (Sydney); the unit at the figures' cap
// height; two rows of tabular figures.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`keeps a lighter glass card with no edge clouds, the city in title case and the unit at cap height, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const f = await k.play({ city: 'Sydney', code: 2, isDay: 1, sunrise: NOW / 1000 - 3600, sunset: NOW / 1000 + 7200 });
    const seen = await f.evaluate(() => {
      for (const a of document.getAnimations()) a.currentTime = 3000;
      const style = (sel: string) => getComputedStyle(document.querySelector(sel)!);
      const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
      const vmin = Math.min(innerWidth, innerHeight) / 100;
      // The alpha as computed: `rgba(r, g, b, a)` or `color(srgb r g b / a)`; with none it is opaque.
      const bg = style('.info').backgroundColor;
      const alpha = Number((bg.match(/\/\s*([\d.]+)\)$/) ?? bg.match(/^rgba\(.*,\s*([\d.]+)\)$/))?.[1] ?? 1);
      return {
        clouds: document.querySelectorAll('.cloud:not(.hero)').length,
        glass: alpha < 1,
        edge: style('.info').boxShadow.includes('inset'),
        city: style('.city').textTransform,
        // The city's line box holds its descenders; the figures' box starts at their cap top.
        clear: (box('#temp').top - box('.city').bottom) / vmin >= 1,
        // Both boxes trimmed to cap height, which the row then aligns: their box tops match whether trimmed or not.
        unit: [style('#temp').getPropertyValue('text-box'), style('.temp .unit').getPropertyValue('text-box')].every((v) => v.includes('cap')),
        rows: [
          style('.range').gridTemplateColumns.split(' ').length,
          style('.extra').gridTemplateColumns.split(' ').length,
          style('.range').fontVariantNumeric,
        ],
      };
    });
    expect(seen).toEqual({ clouds: 0, glass: true, edge: true, city: 'none', clear: true, unit: true, rows: [2, 2, 'tabular-nums'] });
  });

// #617: a three-digit temperature pushed the unit past the portrait card's right edge. The figures and the unit stay
// inside the card's padding for any temperature a forecast gives, in °F or °C; two figures keep their size.
for (const orientation of ['landscape', 'portrait'] as const)
  it(`keeps three-figure temperatures and their unit inside the card, ${orientation}`, async () => {
    const k = await screenFrame(t(), orientation, {});
    const found: string[] = [];
    const sizes: Record<string, number> = {};
    for (const unit of ['°F', '°C'])
      for (const temp of [72, -8, 100, 104, 128, -40, -45]) {
        const f = await k.play({ temp, unit, code: 2, isDay: 1 });
        const seen = await f.evaluate(() => {
          for (const a of document.getAnimations()) a.currentTime = 3000;
          const card = document.querySelector('.info')!;
          const pad = Number.parseFloat(getComputedStyle(card).paddingRight);
          const right = card.getBoundingClientRect().right - pad;
          const ends = ['#temp', '.temp .unit'].map((sel) => document.querySelector(sel)!.getBoundingClientRect().right);
          return { past: Math.round(Math.max(...ends) - right), size: Number.parseFloat(getComputedStyle(document.querySelector('.temp')!).fontSize) };
        });
        if (seen.past > 1) found.push(`${temp}${unit} runs ${seen.past}px past the card's padding`);
        sizes[`${temp}${unit}`] = seen.size;
      }
    expect(found).toEqual([]);
    // At 1080p, 1vmin is 10.8px: 40vmin in portrait, 34vmin in landscape.
    const size = orientation === 'portrait' ? 432 : 367;
    expect([Math.round(sizes['72°F']!), Math.round(sizes['-8°C']!)]).toEqual([size, size]);
  });

// The SDK restores the document and inits again on new data, while the old prepare may still be waiting for the faces
// to measure its figures in (docs/template-spec.md). Here the first prepare is held there until the new data has played
// its own prepare: resuming must stop there, changing nothing in the new document.
it('a prepare that new data replaced, resuming after the faces load, leaves the new document as a fresh load', async () => {
  const hst = await host('portrait', true);
  const a = spotData(t().manifest, { temp: 72, code: 2, isDay: 1 });
  const b = spotData(t().manifest, { temp: 104, code: 2, isDay: 1 });
  await hst.open('fresh', t().html);
  await hst.init('fresh', b, {}, NOW);
  await hst.waitFor('fresh', 'ready', 1);
  const fresh = await hst.dom('fresh');
  // The new data's figures are ones the fit scales down.
  expect(fresh).toMatch(/class="temp"[^>]*style="font-size: \d+px;"/);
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
