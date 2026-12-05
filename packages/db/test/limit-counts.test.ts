// Counts in windows by key (./src/limit-counts.ts): a window starts at a key's first count, and a refused take counts nothing.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { countReached, expireLimitCounts, giveBackCount, takeCount } from '../src';

const HOUR = 60 * 60_000;
const window = { limit: 3, ms: HOUR };
const T0 = Date.UTC(2027, 0, 1, 12);

describe('limit counts', () => {
  it('takes up to the limit in a window, refuses past it, and starts again once the window ends', async () => {
    const key = 'test:window';
    const takes = [];
    for (let i = 0; i < 4; i++) takes.push(await takeCount(env.DB, key, window, T0 + i * 60_000));
    // Each take names its window by when it ends: the first take's time and an hour.
    expect(takes).toEqual([T0 + HOUR, T0 + HOUR, T0 + HOUR, undefined]);
    expect(await countReached(env.DB, key, window, T0 + HOUR - 1)).toBe(true);
    // The window runs from the first take, not the last.
    expect(await takeCount(env.DB, key, window, T0 + HOUR - 1)).toBeUndefined();
    expect(await countReached(env.DB, key, window, T0 + HOUR)).toBe(false);
    expect(await takeCount(env.DB, key, window, T0 + HOUR)).toBe(T0 + 2 * HOUR);
    expect(await takeCount(env.DB, key, window, T0 + HOUR)).toBe(T0 + 2 * HOUR);
    expect(await countReached(env.DB, key, window, T0 + HOUR)).toBe(false);
    expect(await takeCount(env.DB, 'test:other', window, T0)).toBe(T0 + HOUR);
  });

  it('refuses every take under a limit of 0 or less, the first one included', async () => {
    for (const limit of [0, -1]) {
      expect(await takeCount(env.DB, `test:none:${limit}`, { limit, ms: HOUR }, T0)).toBeUndefined();
      expect(await countReached(env.DB, `test:none:${limit}`, { limit: 1, ms: HOUR }, T0)).toBe(false);
    }
  });

  it('lets callers racing for one key take no more than the limit between them', async () => {
    const taken = await Promise.all(Array.from({ length: 20 }, () => takeCount(env.DB, 'test:race', window, T0)));
    expect(taken.filter(Boolean)).toHaveLength(3);
  });

  it('gives a count back to the window it was taken in, and to no later one', async () => {
    const key = 'test:give-back';
    const first = await takeCount(env.DB, key, window, T0);
    await takeCount(env.DB, key, window, T0);
    await takeCount(env.DB, key, window, T0);
    expect(await countReached(env.DB, key, window, T0)).toBe(true);
    await giveBackCount(env.DB, key, first!);
    expect(await countReached(env.DB, key, window, T0)).toBe(false);
    expect(await takeCount(env.DB, key, window, T0)).toBe(T0 + HOUR);
    expect(await takeCount(env.DB, key, window, T0)).toBeUndefined();

    // The window ends and the next fills: a count from the old one does not make room in it.
    for (let i = 0; i < 3; i++) await takeCount(env.DB, key, window, T0 + HOUR);
    await giveBackCount(env.DB, key, first!);
    expect(await takeCount(env.DB, key, window, T0 + HOUR)).toBeUndefined();
  });

  it('expires the counts whose windows ended', async () => {
    await takeCount(env.DB, 'test:old', window, T0 - 2 * HOUR);
    await takeCount(env.DB, 'test:live', window, T0);
    await expireLimitCounts(env.DB, T0);
    const keys = await env.DB.prepare("SELECT key FROM limit_counts WHERE key IN ('test:old', 'test:live')").all<{ key: string }>();
    expect(keys.results.map((r) => r.key)).toEqual(['test:live']);
  });
});
