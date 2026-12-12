import { describe, expect, it, vi } from 'vitest';
import { contentBase, serverNamed } from './server';

const SUPERVISOR = 'http://127.0.0.1:8091';
const sleep = async () => undefined;

describe('contentBase', () => {
  it('keeps the content= the address names, and never asks the supervisor', async () => {
    const f = vi.fn<typeof fetch>();
    expect(await contentBase({ content: 'https://api.example/v1/device', supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({
      base: 'https://api.example/v1/device',
      fromSupervisor: false,
    });
    expect(f).not.toHaveBeenCalled();
  });

  it("without content=, takes the supervisor's server", async () => {
    const f = vi.fn<typeof fetch>(async () => Response.json({ api: 'https://pair.signforge.example/v1/device', source: 'default' }));
    expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({
      base: 'https://pair.signforge.example/v1/device',
      fromSupervisor: true,
    });
    expect(String(f.mock.calls[0]![0])).toBe(`${SUPERVISOR}/server`);
  });

  it('plays the static content beside the player when the supervisor names no server (404), and does not ask again', async () => {
    const f = vi.fn<typeof fetch>(async () => Response.json({ error: 'no server' }, { status: 404 }));
    expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({ base: './content', fromSupervisor: false });
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('asks again after a 5xx or a reply it cannot read, within the boot tries', async () => {
    for (const bad of [() => Response.json({ error: 'boom' }, { status: 500 }), () => Response.json({ api: 'ftp://x', source: 'default' })]) {
      const f = vi.fn<typeof fetch>(async () => Response.json({ api: 'https://a.example/v1/device', source: 'setup' })).mockResolvedValueOnce(bad());
      expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({
        base: 'https://a.example/v1/device',
        fromSupervisor: true,
      });
      expect(f).toHaveBeenCalledTimes(2);
    }
  });

  it('with no answer after a few seconds, plays the static content for now and says the supervisor never answered', async () => {
    const f = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({
      base: './content',
      fromSupervisor: false,
      unanswered: true,
    });
    expect(f).toHaveBeenCalledTimes(5);
    f.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce(Response.json({ api: 'https://a.example/v1/device', source: 'setup' }));
    expect((await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).base).toBe('https://a.example/v1/device');
  });

  it('does not ask for a preview or a browser test screen', async () => {
    const f = vi.fn<typeof fetch>();
    expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: false }, { fetch: f, sleep })).toEqual({ base: './content', fromSupervisor: false });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('serverNamed', () => {
  const named = () => Response.json({ api: 'https://a.example/v1/device', source: 'default' });

  it('keeps asking a supervisor that refuses, fails or answers nonsense, backing off to 30 s, until it names a server', async () => {
    const gaps: number[] = [];
    const f = vi.fn<typeof fetch>(async () => named());
    for (let i = 0; i < 6; i++) f.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    f.mockResolvedValueOnce(Response.json({}, { status: 503 })).mockResolvedValueOnce(Response.json({ api: 'ftp://x', source: 'default' }));
    expect(await serverNamed(SUPERVISOR, { fetch: f, sleep: async (ms) => void gaps.push(ms) })).toBe('https://a.example/v1/device');
    expect(gaps).toEqual([2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000, 30_000, 30_000]);
  });

  it('stops asking once the supervisor says it has no server', async () => {
    const f = vi.fn<typeof fetch>(async () => Response.json({ error: 'no server' }, { status: 404 })).mockResolvedValueOnce(Response.json({}, { status: 500 }));
    expect(await serverNamed(SUPERVISOR, { fetch: f, sleep })).toBeUndefined();
    expect(f).toHaveBeenCalledTimes(2);
  });
});
