import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { screenFrame, useTemplate } from '@signforge/template-test';
import { record } from './record-706';

// #706 prototype: RECORD_706=<dir> records each motion variant in each orientation.
const OUT = process.env.RECORD_706;
const t = useTemplate(new URL('..', import.meta.url), {
  a: { promo: 'Buy any 3', product: 'Energy', price: '6' },
  b: { detail: 'All sizes' },
  assetsA: { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' },
  assetsB: { imageLeft: '#ff0', imageCenter: '#0ff', imageRight: '#f0f' },
});
const svg = (name: string) =>
  `data:image/svg+xml;base64,${readFileSync(new URL(`../../../examples/stress/media/bottle-${name}.svg`, import.meta.url)).toString('base64')}`;

for (const orientation of ['landscape', 'portrait'] as const)
  for (const motion of ['d', 'swing', 'stage', 'weighty', 'swing-rot'])
    it.skipIf(!OUT)(
      `records ${motion}, ${orientation}`,
      async () => {
        const k = await screenFrame(t(), orientation, { imageLeft: '#f00', imageCenter: '#0f0', imageRight: '#00f' });
        await k.play({ motion, disclaimer: 'Limited time offer. See store for details.' }, undefined, 8000);
        await record(k, `${OUT}/cstore-${orientation}-${motion}.mp4`, 8000, {
          '[data-sf-src="imageLeft"]': svg('blue'),
          '[data-sf-src="imageCenter"]': svg('green'),
          '[data-sf-src="imageRight"]': svg('red'),
        });
      },
      900_000,
    );
