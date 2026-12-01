import { readFileSync } from 'node:fs';
import { it } from 'vitest';
import { screenFrame, useTemplate } from '@signforge/template-test';
import { record } from '../../cstore-promo/test/record-706';

// #706 prototype: RECORD_706=<dir> records each motion variant of Pop, landscape.
const OUT = process.env.RECORD_706;
const t = useTemplate(new URL('..', import.meta.url), {
  a: { look: 'pop', showFacts: false },
  b: { look: 'night', qrUrl: 'https://example.com/plan', facts: [{ label: 'When', value: 'Monday' }] },
  assetsA: { photo: '#963' },
  assetsB: { photo: '#369' },
});
const photo = `data:image/jpeg;base64,${readFileSync(new URL('../../../examples/stress/media/river-4k.jpg', import.meta.url)).toString('base64')}`;

for (const motion of ['d', 'swing', 'stage', 'weighty'])
  it.skipIf(!OUT)(
    `records ${motion}, Pop`,
    async () => {
      const k = await screenFrame(t(), 'landscape', { photo: '#808080' });
      const facts = [
        { label: 'Date', value: 'Monday 7 December' },
        { label: 'Tours', value: '9 to 11 am' },
      ];
      await k.play({ motion, look: 'pop', qrUrl: 'https://example.com/pier-9', facts }, undefined, 8000);
      await record(k, `${OUT}/announcement-pop-${motion}.mp4`, 8000, { '.photo img': photo });
    },
    900_000,
  );
