import { describe, expect, it, vi } from 'vitest';
import { contentBase } from './server';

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

  it('plays the static content beside the player when the supervisor names no server, or answers nonsense', async () => {
    for (const res of [() => Response.json({ error: 'no server' }, { status: 404 }), () => Response.json({ api: 'ftp://x', source: 'default' })]) {
      const f = vi.fn<typeof fetch>(async () => res());
      expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({
        base: './content',
        fromSupervisor: false,
      });
      expect(f).toHaveBeenCalledTimes(1);
    }
  });

  it('waits a few seconds for a supervisor still starting, then plays the static content', async () => {
    const f = vi.fn<typeof fetch>(async () => Promise.reject(new TypeError('Failed to fetch')));
    expect(await contentBase({ content: null, supervisor: SUPERVISOR, ask: true }, { fetch: f, sleep })).toEqual({ base: './content', fromSupervisor: false });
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
