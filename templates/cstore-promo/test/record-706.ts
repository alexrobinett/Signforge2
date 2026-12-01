import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import type { screenFrame } from '@signforge/template-test';

type Screen = Awaited<ReturnType<typeof screenFrame>>;

/**
 * #706 prototype: record a played spot as video, seeking every animation to each frame's time (as `motionContract`
 * reads them), so the clip is smooth whatever the machine's load. `images` swaps a bound image's pixels for a file's
 * (a data URL): the harness draws flat colours. Frames are kept beside the clip for a contact sheet.
 */
export async function record(k: Screen, out: string, durationMs: number, images: Record<string, string>, fps = 60): Promise<void> {
  const f = k.frame();
  await f.evaluate(async (images) => {
    await Promise.all(
      Object.entries(images).map(([sel, url]) => {
        const img = document.querySelector<HTMLImageElement>(sel);
        if (!img) return;
        img.src = url;
        return img.decode();
      }),
    );
  }, images);
  const dir = `${out}.frames`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const n = Math.round((durationMs * fps) / 1000);
  for (let i = 0; i <= n; i++) {
    const t = Math.min((i * 1000) / fps, durationMs - 1);
    await f.evaluate((t) => {
      for (const a of document.getAnimations()) {
        a.pause();
        a.currentTime = t;
      }
    }, t);
    await k.hst.page.screenshot({ path: `${dir}/${String(i).padStart(5, '0')}.jpg`, type: 'jpeg', quality: 92 });
  }
  execFileSync('ffmpeg', [
    '-v',
    'error',
    '-y',
    '-framerate',
    String(fps),
    '-i',
    `${dir}/%05d.jpg`,
    '-c:v',
    'libx264',
    '-crf',
    '18',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    out,
  ]);
}
