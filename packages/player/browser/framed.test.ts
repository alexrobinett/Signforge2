/**
 * The player runs framed only as the CMS preview. A URL spot's page may take its frame, or a frame of its own, to the
 * player's origin: a second player there would pair with the API its address names and overwrite the manifests the
 * screen boots from. On a screen, player_web.py's `frame-ancestors 'none'` refuses the load (device/pi/test_player_web.py);
 * here the fixture server sends no such header, so these tests show the player's own refusal, the second line.
 */
import type { Frame, Page } from 'playwright';
import { describe, expect, inject, it } from 'vitest';
import { useHarness } from './harness';

const h = useHarness();
const CMS = inject('cmsOrigin');

/** Resolves with the first frame of `page` that navigates to a URL starting with `prefix`, once it has loaded. */
async function frameAt(page: Page, prefix: string): Promise<Frame> {
  const frame = await page.waitForEvent('framenavigated', { predicate: (f) => f.url().startsWith(prefix), timeout: 20_000 });
  await frame.waitForLoadState('load');
  return frame;
}

/** Whether the player in `frame` started: it publishes its state at load, unless it stopped first. */
const started = (frame: Frame) => frame.evaluate(() => '__sf' in window);

describe('a URL spot whose page takes the screen to a second player', () => {
  for (const [kind, page] of [
    ['redirect', undefined],
    ['script navigation', (second: string) => `<!doctype html><script>location.replace(${JSON.stringify(second)})</script>`],
    ['child frame', (second: string) => `<!doctype html><iframe src="${second.replaceAll('&', '&amp;')}"></iframe>`],
  ] as const) {
    it(`${kind}: the second player stops at load, and the screen keeps its own manifest`, async () => {
      // The other API: the second player would ask it for a pairing code first.
      const evil = await h.playerServer();
      let second = '';
      let framed: Promise<Frame> | undefined;
      const content = h.content([
        { id: 'own', durationMs: 1500 },
        { id: 'web', url: 'https://spot.test/', durationMs: 3_600_000 },
      ]);
      const p = await h.openPlayer(
        (s) => {
          s.publish(content);
          second = `${s.url}/?kind=browser&poll=1&content=${encodeURIComponent(evil.deviceApi)}`;
        },
        (s) => ({ content: s.deviceApi }),
        {
          before: async (top) => {
            framed = frameAt(top, second.slice(0, second.indexOf('&')));
            await top
              .context()
              .route(/^https:\/\/spot\.test\//, (route) =>
                page ? route.fulfill({ contentType: 'text/html', body: page(second) }) : route.fulfill({ status: 302, headers: { location: second } }),
              );
          },
        },
      );
      await p.until((s) => s.spot === 'web', 20_000);
      expect(await started(await framed!)).toBe(false);
      expect(evil.requests).toEqual([]);
      const active = await p.page.evaluate(async () => {
        const res = await (await caches.open('sf-state-v1')).match('/_sf/manifest/active');
        return res ? ((await res.json()) as { id: string }).id : undefined;
      });
      expect(active).toBe(content.manifest.id);
    });
  }
});

describe('a page that frames the player', () => {
  it('starts it as the preview, and as nothing else', async () => {
    const server = await h.playerServer();
    const page = await h.blankPage();
    await page.context().route(/^http:\/\/cms\.test\//, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><iframe src="${server.url}/?source=preview"></iframe><iframe src="${server.url}/?kind=browser&amp;content=${encodeURIComponent(server.deviceApi)}"></iframe>`,
      }),
    );
    const preview = frameAt(page, `${server.url}/?source=preview`);
    const browser = frameAt(page, `${server.url}/?kind=browser`);
    await page.goto(`${CMS}/editor`);
    expect([await started(await preview), await started(await browser)]).toEqual([true, false]);
    expect(server.requestsTo(/^\/content\//)).toEqual([]);
  });
});
