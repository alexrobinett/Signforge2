// #706 prototype: contact sheets and 2x2 side-by-side clips from record-706's frames.
//   node spike/motion-706/sheets.mjs <dir>     (the RECORD_706 directory; run from packages/player for playwright)
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';

const dir = process.argv[2];
const times = [0.3, 0.6, 1.0, 1.3, 1.6, 2.0, 2.4, 3.0, 3.6];
const variants = [
  ['d', 'master'],
  ['swing', 'A  Swing'],
  ['stage', 'B  Stage'],
  ['weighty', 'C  Weighty'],
];
const sets = ['cstore-landscape', 'cstore-portrait', 'announcement-pop'];
const tmp = mkdtempSync(join(tmpdir(), 'sheets-'));
const browser = await chromium.launch();
const page = await browser.newPage();

for (const set of sets) {
  const w = set === 'cstore-portrait' ? 170 : 300;
  const rows = variants
    .map(([v, name]) => {
      const cells = times
        .map(
          (t) =>
            `<figure><img src="file://${dir}/${set}-${v}.mp4.frames/${String(Math.round(t * 60)).padStart(5, '0')}.jpg" width="${w}"><figcaption>${t.toFixed(2)} s</figcaption></figure>`,
        )
        .join('');
      return `<div class="row"><h2>${name}</h2>${cells}</div>`;
    })
    .join('');
  const html = `<!doctype html><style>body{margin:0;padding:16px;background:#fff;font:14px -apple-system,sans-serif;display:inline-block}
  h1{font-size:18px;margin:0 0 12px}.row{display:flex;gap:6px;align-items:flex-start;margin-bottom:10px}h2{font-size:15px;width:90px;margin:0;flex:none}
  figure{margin:0}img{display:block;border-radius:3px}figcaption{color:#555;font-size:12px;margin-top:2px}</style>
  <h1>${set}: frames at the same times after the spot starts (8 s spot, exit from 7.70 s)</h1>${rows}`;
  const file = join(tmp, `${set}.html`);
  writeFileSync(file, html);
  await page.goto(`file://${file}`);
  await page.waitForLoadState('load');
  await page.locator('body').screenshot({ path: `${dir}/sheet-${set}.png` });

  // Labels drawn by the browser (this ffmpeg has no drawtext), overlaid on each quarter of the 2x2.
  const labels = [];
  for (const [v, name] of variants) {
    const f = join(tmp, `label-${v}.png`);
    await page.setContent(
      `<body style="margin:0;background:transparent"><span style="display:inline-block;font:600 26px -apple-system,sans-serif;color:#fff;background:rgba(0,0,0,.65);padding:6px 12px;border-radius:6px">${name}</span></body>`,
    );
    await page.locator('span').screenshot({ path: f, omitBackground: true });
    labels.push(f);
  }
  const s = set === 'cstore-portrait' ? '540:960' : '960:540';
  const inputs = variants.flatMap(([v]) => ['-i', `${dir}/${set}-${v}.mp4`]).concat(labels.flatMap((l) => ['-i', l]));
  const graph =
    [0, 1, 2, 3].map((i) => `[${i}]scale=${s}[s${i}];[s${i}][${i + 4}]overlay=12:12[q${i}]`).join(';') +
    ';[q0][q1][q2][q3]xstack=inputs=4:layout=0_0|w0_0|0_h0|w0_h0';
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    ...inputs,
    '-filter_complex',
    graph,
    '-c:v',
    'libx264',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    `${dir}/compare-${set}.mp4`,
  ]);
}
await browser.close();
