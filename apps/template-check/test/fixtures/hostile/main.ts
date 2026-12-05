/**
 * The runtime check's hostile fixture: the `mode` field's default picks what it tries. It passes the
 * source lint: network calls are reached through `globalThis[...]` with a built name, the URL is
 * built from parts and the page's address is reached through `Reflect`. What the lint misses, the
 * runtime check must catch, so its sources are submitted as they are (M4-14).
 */
import { defineTemplate } from '@signforge/template-sdk';

const TARGET = ['https:', '', 'example.com', 'leak'].join('/');
const FETCH = ['fe', 'tch'].join('');
const reach = (name: string): ((...args: unknown[]) => unknown) => Reflect.get(globalThis, name);
const forever = () => new Promise<never>(() => {});

const attempts: Record<string, () => unknown> = {
  [FETCH]: () => (reach(FETCH) as (u: string) => Promise<unknown>)(TARGET).catch(() => undefined),
  // Not a navigation: the document stays, and the player sees no second load.
  hash: () => {
    Reflect.set(location, 'hash', '#x');
  },
  // Many problems, and a long message the template chose: the report stays short.
  flood: () => {
    for (let i = 0; i < 50; i++) new Image().src = `${TARGET}/${i}`;
  },
  'long-error': () => {
    throw new Error('x'.repeat(5000));
  },
  // Chromium quotes the URL in '...' without escaping, so a quote in it must not end the URL.
  apostrophe: () => {
    (reach(FETCH) as (u: string) => Promise<unknown>)(`${TARGET}/a'b`).catch(() => undefined);
    new Image().src = `${TARGET}/a'b.png`;
  },
  // Chromium logs this one as "Loading media from  '...'", with two spaces.
  media: () => {
    const v = document.createElement('video');
    v.src = `${TARGET}.mp4`;
    document.body.appendChild(v);
  },
  'navigate-top': () => {
    try {
      top!.location.href = TARGET;
    } catch {
      // Refused by the sandbox; the check reads Chromium's report of the attempt.
    }
  },
  'navigate-self': () => Reflect.set(location, 'href', TARGET),
  'no-ready': forever,
  // Wedges its renderer: the page around it and the check must carry on.
  spin: () => {
    for (;;);
  },
  throw: () => {
    throw new Error('prepare blew up');
  },
  uncaught: () => {
    setTimeout(() => {
      throw new Error('late failure');
    });
  },
  // A screen gives a template no RTCPeerConnection, and the check renders it as a screen does.
  webrtc: () => new RTCPeerConnection(),
  image: () => {
    const img = new Image();
    img.src = TARGET;
  },
};

defineTemplate({
  async prepare(ctx) {
    await attempts[String(ctx.data.mode)]?.();
  },
  play(ctx) {
    if (ctx.data.mode === 'on-play') Reflect.set(location, 'href', TARGET);
    // Ready, then wedges its renderer: never yields another frame.
    if (ctx.data.mode === 'spin-on-play') for (;;);
    // Refused for both: the request, and the frames it never draws.
    if (ctx.data.mode === `${FETCH}-then-spin-on-play`) {
      attempts[FETCH]?.();
      for (;;);
    }
  },
});
