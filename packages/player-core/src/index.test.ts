import { describe, expect, it } from 'vitest';
import type { DataSnapshot, FieldDef, ScreenManifest, Spot, TemplateManifest } from '@signforge/contract';
import { MANIFEST_SCHEMA, SNAPSHOT_STALE_MS } from '@signforge/contract';
import {
  Clock,
  Sequencer,
  activeTakeover,
  displayOn,
  entryApplies,
  localTime,
  nextDisplayChange,
  nextTakeoverEdge,
  planSync,
  resolvePlaylist,
  resolveSpotData,
  pollBackoffMs,
  sourceStaleS,
  boundFields,
  boundImageHashes,
  hasBoundListImage,
  manifestBoundFields,
  manifestPhotoSources,
  manifestSnapshotFiles,
  snapshotFit,
  spotFiles,
  spotSnapshotFiles,
  validateManifest,
} from './index';

const spot = (id: string): Spot => ({ id, name: id, kind: 'image', file: `sha-${id}`, fit: 'cover', durationMs: 5000 });

function manifest(over: Partial<ScreenManifest> = {}): ScreenManifest {
  return {
    schema: MANIFEST_SCHEMA,
    id: 'm1',
    generatedAt: '2026-11-16T00:00:00Z',
    screen: { id: 's1', name: 'Counter', timezone: 'America/New_York', orientation: 'landscape' },
    files: { 'sha-a': { size: 1, type: 'image/png' }, 'sha-b': { size: 1, type: 'image/png' }, 'sha-c': { size: 1, type: 'image/png' } },
    templates: {},
    spots: { a: spot('a'), b: spot('b'), c: spot('c') },
    playlists: {
      all: { id: 'all', name: 'All day', transition: { type: 'cut' }, items: [{ spot: 'a' }, { spot: 'b' }] },
      breakfast: { id: 'breakfast', name: 'Breakfast', transition: { type: 'cut' }, items: [{ spot: 'c' }] },
      takeover: { id: 'takeover', name: 'Takeover', transition: { type: 'cut' }, items: [{ spot: 'a' }] },
    },
    dataSources: {},
    schedule: [{ id: 'e1', playlist: 'breakfast', priority: 10, target: 'group', from: '06:00', to: '10:00' }],
    defaultPlaylist: 'all',
    ...over,
  };
}

// 2026-11-16 is a Monday. New York is UTC-5 in November.
const at = (hhmm: string) => new Date(`2026-11-16T${hhmm}:00-05:00`);
/** A clock the screen does not trust, last synced long before any test's instant. */
const untrusted = { clockTrusted: false, notBefore: 0 } as const;

describe('localTime', () => {
  it('reads the wall clock in the screen time zone, not the host one', () => {
    expect(localTime(new Date('2026-11-16T04:30:00Z'), 'America/New_York')).toEqual({ date: '2026-11-15', day: 0, minutes: 23 * 60 + 30 });
  });
});

describe('schedule', () => {
  it('plays the daypart inside its window and the default outside it', () => {
    expect(resolvePlaylist(manifest(), at('07:30')).id).toBe('breakfast');
    expect(resolvePlaylist(manifest(), at('10:00')).id).toBe('all');
    expect(resolvePlaylist(manifest(), at('05:59')).id).toBe('all');
  });

  it('lets higher priority win, then the more specific target', () => {
    const m = manifest({
      schedule: [
        { id: 'e1', playlist: 'breakfast', priority: 10, target: 'group' },
        { id: 'e2', playlist: 'all', priority: 10, target: 'screen' },
        { id: 'e3', playlist: 'takeover', priority: 99, target: 'org' },
      ],
    });
    expect(resolvePlaylist(m, at('12:00')).id).toBe('takeover');
    m.schedule.pop();
    expect(resolvePlaylist(m, at('12:00')).id).toBe('all');
  });

  it('ends a takeover at its absolute end, whatever the local window says', () => {
    const takeover = {
      id: 't',
      playlist: 'takeover',
      priority: 99,
      target: 'screen' as const,
      startsAt: '2026-11-16T17:00:00Z',
      endsAt: '2026-11-16T17:30:00Z',
    };
    const m = manifest({ schedule: [takeover] });
    expect(resolvePlaylist(m, at('11:59')).id).toBe('all');
    expect(resolvePlaylist(m, at('12:00')).id).toBe('takeover');
    expect(resolvePlaylist(m, at('12:29')).id).toBe('takeover');
    expect(resolvePlaylist(m, at('12:30')).id).toBe('all');
  });

  it('skips bounded entries on a clock it does not trust, so a takeover cannot run forever', () => {
    const m = manifest({ schedule: [{ id: 't', playlist: 'takeover', priority: 99, target: 'screen', endsAt: '2026-11-16T17:30:00Z' }] });
    expect(resolvePlaylist(m, at('12:00'), untrusted).id).toBe('all');
    expect(resolvePlaylist(manifest(), at('07:30'), untrusted).id).toBe('breakfast');
    expect(new Sequencer(m).next(at('12:00'), untrusted)?.playlist.id).toBe('all');
    expect(new Sequencer(m).next(at('12:00'))?.playlist.id).toBe('takeover');
  });

  // Owner decision (#200): an alert that is live is better shown on a doubtful clock than missed.
  describe('an alert takeover on a clock the screen does not trust (#200)', () => {
    const alert: Spot = { id: 'x', name: 'Evacuate', kind: 'template', template: 'base/alert@1.0.0', data: {}, assets: {}, durationMs: 60_000 };
    const orgAlert: Spot = { ...alert, id: 'p', template: 'org-a/alert@1.0.0' };
    /** A takeover of spot x from `from` to `to`, New York time. */
    const alertManifest = (from: string, to: string) => {
      const m = manifest({
        spots: { ...manifest().spots, x: alert, p: orgAlert },
        schedule: [{ id: 't', playlist: 'takeover', priority: 100, target: 'org', startsAt: at(from).toISOString(), endsAt: at(to).toISOString() }],
      });
      m.playlists.takeover!.items = [{ spot: 'x' }];
      return m;
    };
    // The device clock reads 1970, as a Pi's does after a power cut, and never moves: only the
    // monotonic clock does. The real time is at least the last sync plus the time run since.
    const early = new Date(0);
    function screen(lastSync: string) {
      const run = { ms: 0 };
      const clock = new Clock({
        deviceNow: () => 0,
        monoNow: () => run.ms,
        buildTime: at('09:00').getTime(),
        persisted: { offsetMs: 0, syncedAt: at(lastSync).getTime() },
      });
      return { run, clock };
    }

    it('plays an alert the last sync saw running, and stops once the screen has run long enough that it is surely over', () => {
      const m = alertManifest('12:00', '12:30');
      const { run, clock } = screen('12:10');
      expect(clock.trusted).toBe(false);
      expect(resolvePlaylist(m, early, clock.trust()).id).toBe('takeover');
      expect(activeTakeover(m, early, clock.trust())).toBe('t');
      run.ms = 20 * 60_000 - 1;
      expect(activeTakeover(m, early, clock.trust())).toBe('t');
      // 20 minutes run since a sync at 12:10: it is at least 12:30.
      run.ms = 20 * 60_000;
      expect(resolvePlaylist(m, early, clock.trust()).id).toBe('all');
      expect(activeTakeover(m, early, clock.trust())).toBeUndefined();
    });

    it('never plays one that ended before the last sync', () => {
      expect(resolvePlaylist(alertManifest('12:00', '12:30'), early, screen('12:30').clock.trust()).id).toBe('all');
    });

    it('holds back one scheduled for later until it has surely started', () => {
      // A fire drill at 13:55 published and synced in the morning.
      const m = alertManifest('13:55', '14:15');
      const { run, clock } = screen('10:00');
      expect(resolvePlaylist(m, early, clock.trust()).id).toBe('all');
      run.ms = (3 * 60 + 55) * 60_000 - 1;
      expect(resolvePlaylist(m, early, clock.trust()).id).toBe('all');
      run.ms = (3 * 60 + 55) * 60_000;
      expect(resolvePlaylist(m, early, clock.trust()).id).toBe('takeover');
    });

    it('counts only a playlist of base alert spots, not one that mixes in others or an org template called alert', () => {
      const m = alertManifest('12:00', '12:30');
      const trust = screen('12:10').clock.trust();
      for (const items of [['x', 'a'], ['p'], ['a']]) {
        m.playlists.takeover!.items = items.map((spot) => ({ spot }));
        expect(resolvePlaylist(m, early, trust).id, items.join()).toBe('all');
      }
      m.playlists.takeover!.items = [{ spot: 'x' }, { spot: 'x' }];
      expect(resolvePlaylist(m, early, trust).id).toBe('takeover');
    });

    // Owner decision (2026-12-03): the local time is unknown, so an alert's own window cannot hold it back.
    it('plays one within its bounds whatever its local window, days and dates say', () => {
      const m = alertManifest('12:00', '12:30');
      m.schedule[0] = { ...m.schedule[0]!, from: '03:00', to: '04:00', days: [6], endDate: '2000-01-01' };
      expect(resolvePlaylist(m, early, screen('12:10').clock.trust()).id).toBe('takeover');
      expect(resolvePlaylist(m, at('12:10')).id).toBe('all');
    });
  });

  it('handles a window that crosses midnight and belongs to the day it started', () => {
    const late = { id: 'e', playlist: 'all', priority: 1, target: 'screen' as const, from: '22:00', to: '02:00', days: [1] };
    expect(entryApplies(late, localTime(at('23:00'), 'America/New_York'))).toBe(true);
    expect(entryApplies(late, localTime(new Date('2026-11-17T01:00:00-05:00'), 'America/New_York'))).toBe(true);
    expect(entryApplies(late, localTime(new Date('2026-11-18T01:00:00-05:00'), 'America/New_York'))).toBe(false);
  });

  it('dates an overnight window by the day it started', () => {
    const e = { id: 'e', playlist: 'all', priority: 1, target: 'screen' as const, from: '22:00', to: '02:00', startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(entryApplies(e, localTime(new Date('2026-12-01T01:00:00-05:00'), 'America/New_York'))).toBe(false);
    expect(entryApplies(e, localTime(new Date('2026-12-01T23:00:00-05:00'), 'America/New_York'))).toBe(true);
    expect(entryApplies(e, localTime(new Date('2027-01-01T01:00:00-05:00'), 'America/New_York'))).toBe(true);
  });

  it('respects date ranges', () => {
    const e = { id: 'e', playlist: 'all', priority: 1, target: 'screen' as const, startDate: '2026-11-17', endDate: '2026-11-18' };
    expect(entryApplies(e, localTime(at('12:00'), 'America/New_York'))).toBe(false);
    expect(entryApplies(e, localTime(new Date('2026-11-18T23:59:00-05:00'), 'America/New_York'))).toBe(true);
  });
});

describe('takeovers (M3-19)', () => {
  // Noon to 12:30 in New York; another from 12:15 to 13:00, below it.
  const first = { id: 't1', playlist: 'takeover', priority: 100, target: 'org' as const, startsAt: '2026-11-16T17:00:00Z', endsAt: '2026-11-16T17:30:00Z' };
  const second = { id: 't2', playlist: 'breakfast', priority: 100, target: 'org' as const, startsAt: '2026-11-16T17:15:00Z', endsAt: '2026-11-16T18:00:00Z' };

  it('names the takeover that plays, and none when an entry without an end or the default does', () => {
    const m = manifest({ schedule: [first, second, ...manifest().schedule] });
    expect(activeTakeover(m, at('07:30'))).toBeUndefined();
    expect(activeTakeover(m, at('12:00'))).toBe('t1');
    // Both run from 12:15: of equal priority and target, the one that started later wins, as resolvePlaylist picks.
    expect(activeTakeover(m, at('12:20'))).toBe('t2');
    expect(resolvePlaylist(m, at('12:20')).id).toBe('breakfast');
    expect(activeTakeover(m, at('12:30'))).toBe('t2');
    expect(activeTakeover(m, at('13:00'))).toBeUndefined();
    expect(activeTakeover(m, at('12:00'), untrusted)).toBeUndefined();
  });

  it('of two takeovers on one target, the newer wins: the later start, then the later published, never the id', () => {
    // A correction to a running takeover, started later and ending sooner: it wins until it ends, then the first is back.
    const correction = { ...second, id: 't0', startsAt: '2026-11-16T17:10:00Z', endsAt: '2026-11-16T17:20:00Z' };
    const m = manifest({ schedule: [first, correction, ...manifest().schedule] });
    expect(activeTakeover(m, at('12:15'))).toBe('t0');
    expect(activeTakeover(m, at('12:25'))).toBe('t1');
    // The same start: the one published later, later in the list, whatever the ids.
    const same = { ...correction, startsAt: first.startsAt };
    expect(activeTakeover(manifest({ schedule: [first, same] }), at('12:15'))).toBe('t0');
    expect(activeTakeover(manifest({ schedule: [same, first] }), at('12:15'))).toBe('t1');
    // Entries without bounds tie the same way: the later published plays.
    const a = { id: 'b', playlist: 'takeover', priority: 5, target: 'org' as const };
    const b = { id: 'a', playlist: 'breakfast', priority: 5, target: 'org' as const };
    expect(resolvePlaylist(manifest({ schedule: [a, b] }), at('12:15')).id).toBe('breakfast');
    expect(resolvePlaylist(manifest({ schedule: [b, a] }), at('12:15')).id).toBe('takeover');
  });

  it('gives the next instant a takeover starts or ends, so a screen checks again then, offline too', () => {
    const m = manifest({ schedule: [first, second, ...manifest().schedule] });
    expect(nextTakeoverEdge(m, at('07:30'))).toEqual(new Date('2026-11-16T17:00:00Z'));
    expect(nextTakeoverEdge(m, at('12:00'))).toEqual(new Date('2026-11-16T17:15:00Z'));
    expect(nextTakeoverEdge(m, at('12:20'))).toEqual(new Date('2026-11-16T17:30:00Z'));
    expect(nextTakeoverEdge(m, at('12:45'))).toEqual(new Date('2026-11-16T18:00:00Z'));
    expect(nextTakeoverEdge(m, at('13:00'))).toBeUndefined();
    expect(nextTakeoverEdge(manifest(), at('07:30'))).toBeUndefined();
  });
});

describe('display hours', () => {
  const ny = (iso: string) => ['America/New_York', new Date(iso)] as const;
  const hours = {
    weekly: [
      { days: [1, 2, 3, 4, 5], from: '07:00', to: '19:00' },
      { days: [5], from: '22:00', to: '02:00' },
    ],
    exceptions: [
      { date: '2026-11-26', on: [] },
      { date: '2026-11-27', on: [{ from: '10:00', to: '14:00' }] },
    ],
  };

  it('is always on with no hours set', () => {
    expect(displayOn(undefined, ...ny('2026-11-16T03:00:00-05:00'))).toBe(true);
  });

  it('follows the weekly hours, including the edges', () => {
    expect(displayOn(hours, ...ny('2026-11-16T06:59:00-05:00'))).toBe(false);
    expect(displayOn(hours, ...ny('2026-11-16T07:00:00-05:00'))).toBe(true);
    expect(displayOn(hours, ...ny('2026-11-16T19:00:00-05:00'))).toBe(false);
    expect(displayOn(hours, ...ny('2026-11-15T12:00:00-05:00'))).toBe(false); // Sunday
  });

  it('keeps an overnight window on into the next morning', () => {
    expect(displayOn(hours, ...ny('2026-11-21T01:30:00-05:00'))).toBe(true); // Friday night into Saturday
    expect(displayOn(hours, ...ny('2026-11-21T02:00:00-05:00'))).toBe(false);
  });

  it('lets a dated exception replace the week', () => {
    expect(displayOn(hours, ...ny('2026-11-26T12:00:00-05:00'))).toBe(false); // closed all day
    expect(displayOn(hours, ...ny('2026-11-27T09:00:00-05:00'))).toBe(false); // short day
    expect(displayOn(hours, ...ny('2026-11-27T13:59:00-05:00'))).toBe(true);
    expect(displayOn(hours, ...ny('2026-11-27T14:00:00-05:00'))).toBe(false);
  });

  it('lets an exception close the morning tail of the night before', () => {
    const fri = { weekly: [{ days: [5], from: '18:00', to: '02:00' }], exceptions: [{ date: '2026-11-20', on: [] }] };
    expect(displayOn(fri, ...ny('2026-11-21T01:00:00-05:00'))).toBe(false); // Friday closed, so no Saturday-morning tail
    expect(displayOn({ weekly: fri.weekly }, ...ny('2026-11-21T01:00:00-05:00'))).toBe(true);
  });

  it('accepts 24:00 as the end of the day', () => {
    expect(displayOn({ weekly: [{ days: [1], from: '20:00', to: '24:00' }] }, ...ny('2026-11-16T23:59:00-05:00'))).toBe(true);
  });
});

describe('Sequencer', () => {
  it('loops the playlist in order and peeks without moving', () => {
    const s = new Sequencer(manifest());
    expect(s.peek(at('12:00'))?.spot.id).toBe('a');
    expect([1, 2, 3].map(() => s.next(at('12:00'))?.spot.id)).toEqual(['a', 'b', 'a']);
  });

  it('switches playlist at the next spot when the daypart changes', () => {
    const s = new Sequencer(manifest());
    expect(s.next(at('05:59'))?.spot.id).toBe('a');
    expect(s.next(at('06:00'))?.spot.id).toBe('c');
    // Back to `all`: on after the `a` it last played there.
    expect(s.next(at('10:00'))?.spot.id).toBe('b');
  });

  it('keeps its place by spot when a new manifest reorders or shortens the playlist', () => {
    const four = manifest({
      spots: { ...manifest().spots, d: spot('d') },
      playlists: { ...manifest().playlists, all: { ...manifest().playlists.all!, items: ['a', 'b', 'c', 'd'].map((id) => ({ spot: id })) } },
    });
    const s = new Sequencer(four);
    expect([1, 2, 3].map(() => s.next(at('12:00'))?.spot.id)).toEqual(['a', 'b', 'c']);
    // `c` is gone: from the top.
    s.setManifest(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    // Reordered: on after `a`, wherever it now is.
    s.setManifest({ ...four, playlists: { ...four.playlists, all: { ...four.playlists.all!, items: ['c', 'd', 'a', 'b'].map((id) => ({ spot: id })) } } });
    expect(s.next(at('12:00'))?.spot.id).toBe('b');
  });

  it('gives nothing while no spot of the playlist is playable, then resumes after the spot that last played', () => {
    const s = new Sequencer(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    s.setManifest(manifest({ spots: {} }));
    expect(s.next(at('12:00'))).toBeUndefined();
    s.setManifest(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('b');
  });

  it('forgets the place of a playlist a new manifest lacks, so it starts from the top when it comes back', () => {
    const s = new Sequencer(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    const { all, ...rest } = manifest().playlists;
    s.setManifest(manifest({ playlists: { ...rest, other: { ...all!, id: 'other' } }, defaultPlaylist: 'other' }));
    s.setManifest(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
  });

  it('does nothing on `again` before any step, and repeats one place when called twice', () => {
    const s = new Sequencer(manifest());
    s.again();
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    s.again();
    s.again();
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    expect(s.next(at('12:00'))?.spot.id).toBe('b');
  });

  it('keeps its place across a manifest swap and skips spots that no longer exist', () => {
    const s = new Sequencer(manifest());
    s.next(at('12:00'));
    const m2 = manifest({ id: 'm2' });
    delete m2.spots.b;
    s.setManifest(m2);
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
  });

  it('returns the same place again after `again`, from the manifest now set', () => {
    const s = new Sequencer(manifest());
    expect(s.next(at('12:00'))?.spot.id).toBe('a');
    const m2 = manifest({ id: 'm2' });
    s.setManifest(m2);
    s.again();
    expect(s.next(at('12:00'))?.spot).toBe(m2.spots.a);
    expect(s.next(at('12:00'))?.spot.id).toBe('b');
  });
});

describe('live data', () => {
  const NOW = Date.parse('2026-11-17T12:00:00Z');
  const weather = {
    id: 'weather',
    version: 1,
    fetchedAt: '2026-11-17T09:00:00Z',
    checkedAt: '2026-11-17T11:55:00Z',
    data: { current: { temp: 41.2 }, daily: { max: [60.6] }, city: 7 },
  };
  const fields: Record<string, FieldDef> = {
    city: { type: 'text', label: 'City' },
    temp: { type: 'number', label: 'Temp', min: -100, max: 100 },
    high: { type: 'number', label: 'High' },
  };
  const bound: Extract<Spot, { kind: 'template' }> = {
    id: 'w',
    name: 'w',
    kind: 'template',
    template: 't@1.0.0',
    durationMs: 5000,
    assets: {},
    data: { city: 'Atlanta', temp: 0, high: 0 },
    bindings: { temp: { source: 'weather', path: 'current.temp' }, high: { source: 'weather', path: 'daily.max.0' } },
  };

  it('overlays snapshot values on the static data', () => {
    expect(resolveSpotData(bound, fields, new Map([['weather', weather]]), NOW, true, 'en-US')).toEqual({
      data: { city: 'Atlanta', temp: 41.2, high: 60.6 },
      rejected: [],
      fallback: [],
    });
  });

  it('falls back to the static value when there is no snapshot yet, and names each bound field', () => {
    expect(resolveSpotData(bound, fields, new Map(), NOW, true, 'en-US')).toEqual({ data: bound.data, rejected: [], fallback: ['temp', 'high'] });
  });

  it('falls back to the static value once the server has not confirmed the snapshot for a day, and says so', () => {
    const at = (checkedAt: string) => resolveSpotData(bound, fields, new Map([['weather', { ...weather, checkedAt }]]), NOW, true, 'en-US');
    expect(SNAPSHOT_STALE_MS).toBe(24 * 3_600_000);
    expect(at('2026-11-16T12:00:00Z')).toMatchObject({ data: { city: 'Atlanta', temp: 41.2, high: 60.6 }, fallback: [] });
    expect(at('2026-11-16T11:59:59Z')).toMatchObject({ data: bound.data, fallback: ['temp', 'high'] });
  });

  it("goes stale at the snapshot's own age, a calendar's in minutes, and a day for one with none (#624)", () => {
    const at = (checkedAt: string, age = {}) =>
      resolveSpotData(bound, fields, new Map([['weather', { ...weather, checkedAt, ...age }]]), NOW, true, 'en-US').fallback;
    const minutes = { staleS: 1500 };
    // NOW is 12:00: confirmed 11:35 is 25 minutes old, the edge.
    expect(at('2026-11-17T11:35:00Z', minutes)).toEqual([]);
    expect(at('2026-11-17T11:34:59Z', minutes)).toEqual(['temp', 'high']);
    // Without its own age, the same snapshot is current for a day.
    expect(at('2026-11-17T11:34:59Z')).toEqual([]);
    // A check ahead of a trusted clock is a check just made.
    expect(at('2026-11-17T12:05:00Z', minutes)).toEqual([]);
  });

  it('is stale with a checkedAt it cannot read (#624)', () => {
    const at = (checkedAt: unknown) =>
      resolveSpotData(bound, fields, new Map([['weather', { ...weather, checkedAt } as DataSnapshot]]), NOW, true, 'en-US').fallback;
    expect(at(undefined)).toEqual(['temp', 'high']);
    expect(at('')).toEqual(['temp', 'high']);
    expect(at('yesterday')).toEqual(['temp', 'high']);
  });

  it("on a clock it does not trust, drops a calendar's data but keeps a day source's, as before (review of #630)", () => {
    // A Pi restarted from a saved clock with no network: its NOW may be hours behind or ahead of the real time.
    const at = (checkedAt: string, age = {}) =>
      resolveSpotData(bound, fields, new Map([['weather', { ...weather, checkedAt, ...age }]]), NOW, false, 'en-US').fallback;
    expect(at('2026-11-17T11:59:00Z', { staleS: 1500 })).toEqual(['temp', 'high']);
    expect(at('2026-11-17T11:59:00Z', { staleS: 86_400 })).toEqual([]);
    expect(at('2026-11-17T11:59:00Z')).toEqual([]);
    expect(at('2026-11-17T18:00:00Z')).toEqual([]);
    expect(at('2026-11-16T11:59:59Z')).toEqual(['temp', 'high']);
  });

  it('gives a calendar one failed poll, its retry and ten minutes, at most a day, and any other kind none (#624)', () => {
    // The poll due 5 minutes after a success fails, the retry comes 10 minutes later.
    expect(pollBackoffMs(300, 1)).toBe(600_000);
    expect(sourceStaleS('ical', 300)).toBe(1500);
    expect(sourceStaleS('ical', 3600)).toBe(11_400);
    expect(sourceStaleS('ical', 86_400)).toBe(86_400);
    for (const format of ['json', 'rss', 'csv', 'json-table']) expect(sourceStaleS(format, 300), format).toBeUndefined();
  });

  it('keeps the static value for a live value that does not fit its field, and says why', () => {
    const hot = { ...weather, data: { current: { temp: 400 }, daily: {} } };
    expect(resolveSpotData(bound, fields, new Map([['weather', hot]]), NOW, true, 'en-US')).toEqual({
      data: bound.data,
      rejected: [
        { source: 'weather', problem: 'field "temp" must be at most 100' },
        { source: 'weather', problem: 'field "high" has no value at the bound path' },
      ],
      fallback: ['temp', 'high'],
    });
  });

  it("fills a list field from a table's rows, in the screen's locale, at most maxItems, naming a row left out", () => {
    const listFields: Record<string, FieldDef> = {
      items: {
        type: 'list',
        label: 'Items',
        maxItems: 2,
        item: { name: { type: 'text', label: 'Name' }, price: { type: 'text', label: 'Price', maxLength: 6 } },
      },
    };
    const menu: DataSnapshot = {
      ...weather,
      id: 'menu',
      data: {
        columns: ['Item', 'Price'],
        rows: [
          ['Soup', 4.5],
          ['Feast', 1234.5],
          ['Tea', 2],
          ['Cake', 3],
        ],
      },
    };
    const spot = { ...bound, data: { items: [] }, bindings: { items: { source: 'menu', path: 'rows', table: { columns: { name: 'Item', price: 'Price' } } } } };
    expect(resolveSpotData(spot, listFields, new Map([['menu', menu]]), NOW, true, 'de-DE')).toEqual({
      data: {
        items: [
          { name: 'Soup', price: '4,50' },
          { name: 'Tea', price: '2' },
        ],
      },
      rejected: [{ source: 'menu', problem: 'field "items": row 2: price is longer than 6' }],
      // Some rows kept: the list is live.
      fallback: [],
    });
    // A mapped column the file lost: the fallback, and why.
    const lost = { ...menu, data: { columns: ['Dish', 'Price'], rows: [] } };
    expect(resolveSpotData(spot, listFields, new Map([['menu', lost]]), NOW, true, 'en-US')).toEqual({
      data: { items: [] },
      rejected: [{ source: 'menu', problem: 'field "items": the table has no column "Item"' }],
      fallback: ['items'],
    });
  });

  it("keeps a snapshot that fills a field bound to it in a manifest, in its screen's locale", () => {
    const m = manifest();
    const t: TemplateManifest = {
      id: 't',
      version: '1.0.0',
      name: 'T',
      fields,
      background: '#000',
      orientations: ['landscape'],
      uses: [],
      duration: { minMs: 1000, defaultMs: 5000, maxMs: 10_000 },
    };
    m.templates['t@1.0.0'] = { manifest: t, html: 'h' };
    m.spots.w = bound;
    m.spots.other = { ...bound, id: 'other', bindings: { city: { source: 'weather', path: 'city' }, temp: { source: 'elsewhere', path: 'x' } } };
    const fitOf = (snap: DataSnapshot) => snapshotFit(manifestBoundFields(m).get(snap.id) ?? [], snap.data);
    expect(fitOf(weather)).toEqual({ refused: null, problems: ['spot "other": field "city" must be text'] });
    expect(fitOf({ ...weather, data: {} }).refused).toBe('unfit');
    expect(fitOf({ ...weather, id: 'unbound' })).toEqual({ refused: null, problems: [] });
    expect(
      manifestBoundFields(m)
        .get('weather')
        ?.map((b) => b.locales),
    ).toEqual([['en-US'], ['en-US'], ['en-US']]);
    m.screen.locale = 'de-DE';
    expect(manifestBoundFields(m).get('elsewhere')).toEqual([
      { spot: 'other', field: 'temp', binding: { source: 'elsewhere', path: 'x' }, fields, locales: ['de-DE'] },
    ]);
  });

  it("keeps a value that fits in one of the locales its screens play in, with that locale's problems", () => {
    const priced: Record<string, FieldDef> = {
      items: { type: 'list', label: 'Items', item: { price: { type: 'text', label: 'Price', maxLength: 7 } } },
    };
    const spots = [{ id: 's', fields: priced, bindings: { items: { source: 'menu', path: 'rows', table: { columns: { price: 'Price' } } } } }];
    // es-ES writes 1234.5 as "1234,50", 7 characters; en-US as "1,234.50", 8.
    const data = { columns: ['Price'], rows: [[1234.5]] };
    expect(snapshotFit(boundFields(spots, ['en-US']).get('menu')!, data)).toEqual({
      refused: 'unfit',
      problems: ['spot "s": field "items": row 1: price is longer than 7'],
    });
    expect(snapshotFit(boundFields(spots, ['en-US', 'es-ES']).get('menu')!, data)).toEqual({ refused: null, problems: [] });
  });

  it('refuses a table that lacks a column a table binding maps, whatever else it fills', () => {
    const listFields: Record<string, FieldDef> = {
      title: { type: 'text', label: 'Title' },
      items: { type: 'list', label: 'Items', item: { name: { type: 'text', label: 'Name' } } },
    };
    const bound = boundFields(
      [
        {
          id: 's',
          fields: listFields,
          bindings: { title: { source: 'menu', path: 'columns.1' }, items: { source: 'menu', path: 'rows', table: { columns: { name: 'Item' } } } },
        },
      ],
      ['en-US'],
    ).get('menu')!;
    expect(snapshotFit(bound, { columns: ['Item', 'Price'], rows: [['Soup', 4]] })).toEqual({ refused: null, problems: [] });
    expect(snapshotFit(bound, { columns: ['Dish', 'Price'], rows: [['Soup', 4]] })).toEqual({
      refused: 'missing-column',
      problems: ['spot "s": field "items": the table has no column "Item"'],
    });
  });
});

describe('a template with two sources (#193)', () => {
  const NOW = Date.parse('2026-11-17T12:00:00Z');
  const fields: Record<string, FieldDef> = {
    city: { type: 'text', label: 'City' },
    temp: { type: 'number', label: 'Temperature' },
    items: { type: 'list', label: 'Headlines', item: { title: { type: 'text', label: 'Title' } } },
  };
  const t: TemplateManifest = {
    id: 'frame',
    version: '1.0.0',
    name: 'Frame',
    fields,
    background: '#000',
    orientations: ['landscape'],
    uses: [],
    duration: { minMs: 1000, defaultMs: 5000, maxMs: 10_000 },
    live: {
      sources: {
        weather: { label: 'Weather', source: 'open-meteo', fields: { temp: 'current.temperature_2m' }, place: 'city' },
        headlines: { label: 'Headlines', source: 'rss', fields: { items: 'items' } },
      },
    },
  };
  const frame: Extract<Spot, { kind: 'template' }> = {
    id: 'f',
    name: 'f',
    kind: 'template',
    template: 'base/frame@1.0.0',
    durationMs: 5000,
    assets: {},
    data: { city: 'Atlanta', temp: 72, items: [{ title: 'Fallback' }] },
    bindings: { temp: { source: 'forecast', path: 'current.temperature_2m' }, items: { source: 'news', path: 'items' } },
  };
  const snap = (id: string, data: unknown, checkedAt = '2026-11-17T11:55:00Z'): DataSnapshot => ({
    id,
    version: 1,
    fetchedAt: '2026-11-17T09:00:00Z',
    checkedAt,
    data,
  });
  const forecast = snap('forecast', { current: { temperature_2m: 41.2 } });
  const live = [{ title: 'Live 1', published: '', source: 'Desk' }];
  const news = snap('news', { title: 'Desk', language: 'en', items: live });
  const play = (...snapshots: DataSnapshot[]) => resolveSpotData(frame, fields, new Map(snapshots.map((x) => [x.id, x])), NOW, true, 'en-US');

  it('is a template a player plays, and its manifest binds each field to its own source', () => {
    const m = manifest({
      templates: { 'base/frame@1.0.0': { manifest: t, html: 'h' } },
      files: { h: { size: 1, type: 'text/html' } },
      spots: { f: frame },
      playlists: { all: { id: 'all', name: 'All', transition: { type: 'cut' }, items: [{ spot: 'f' }] } },
      dataSources: { forecast: { id: 'forecast', refreshS: 900 }, news: { id: 'news', refreshS: 900 } },
      schedule: [],
    });
    expect(validateManifest(m)).toEqual([]);
    const bound = manifestBoundFields(m);
    expect([...bound.keys()]).toEqual(['forecast', 'news']);
    // Each source's snapshot is judged by the fields it feeds only.
    expect(snapshotFit(bound.get('forecast')!, forecast.data)).toEqual({ refused: null, problems: [] });
    expect(snapshotFit(bound.get('news')!, news.data)).toEqual({ refused: null, problems: [] });
    expect(snapshotFit(bound.get('news')!, forecast.data).refused).toBe('unfit');
  });

  it('plays both sources live, one stale with its fields on their fallback, and neither with every fallback', () => {
    expect(play(forecast, news)).toEqual({ data: { city: 'Atlanta', temp: 41.2, items: live }, rejected: [], fallback: [] });
    const stale = { ...forecast, checkedAt: '2026-11-16T11:59:59Z' };
    expect(play(stale, news)).toEqual({ data: { city: 'Atlanta', temp: 72, items: live }, rejected: [], fallback: ['temp'] });
    expect(play(forecast, { ...news, checkedAt: '2026-11-16T11:59:59Z' })).toMatchObject({
      data: { city: 'Atlanta', temp: 41.2, items: [{ title: 'Fallback' }] },
      fallback: ['items'],
    });
    expect(play()).toEqual({ data: frame.data, rejected: [], fallback: ['temp', 'items'] });
  });
});

describe('files', () => {
  it('lists what to download and what to drop', () => {
    expect(planSync(manifest(), ['sha-a', 'sha-old'])).toEqual({ missing: ['sha-b', 'sha-c'], stale: ['sha-old'] });
  });

  it('names the files one spot needs: a template spot its bundle and assets with their samples, a media spot its file', () => {
    const m = manifest();
    m.templates['base/t@1.0.0'] = { manifest: {} as never, html: 'sha-html' };
    m.files['sha-pic'] = { size: 1, type: 'image/jpeg', sample: 'sha-pic-sample' };
    const t: Spot = {
      id: 't',
      name: 't',
      kind: 'template',
      template: 'base/t@1.0.0',
      durationMs: 1000,
      data: {},
      assets: { pic: 'sha-pic', logo: 'sha-logo' },
    };
    expect([...spotFiles(t, m)].sort()).toEqual(['sha-html', 'sha-logo', 'sha-pic', 'sha-pic-sample']);
    expect([...spotFiles(m.spots.a!, m)]).toEqual(['sha-a']);
    expect([...spotFiles({ id: 'u', name: 'u', kind: 'url', url: 'https://example.com', durationMs: 1000 } as Spot, m)]).toEqual([]);
  });

  it("adds the brand kit's fonts and logo for a template that speaks protocol 2, which reads them as it prepares", () => {
    const m = manifest();
    m.brand = {
      id: 'kit',
      colors: {} as never,
      shape: 'round',
      fonts: { body: { id: 'base/inter', family: 'Inter', files: [{ weight: 400, style: 'normal', file: 'sha-font' }] } },
      logo: { onDark: 'sha-dark', onLight: 'sha-light' },
    };
    const spot = (template: string): Spot => ({ id: 't', name: 't', kind: 'template', template, durationMs: 1000, data: {}, assets: {} });
    m.templates['base/p2@1.0.0'] = { manifest: { protocol: 2 } as never, html: 'sha-p2' };
    m.templates['base/p1@1.0.0'] = { manifest: {} as never, html: 'sha-p1' };
    expect([...spotFiles(spot('base/p2@1.0.0'), m)].sort()).toEqual(['sha-dark', 'sha-font', 'sha-light', 'sha-p2']);
    expect([...spotFiles(spot('base/p1@1.0.0'), m)]).toEqual(['sha-p1']);
  });

  it('rejects a manifest that refers to things it does not carry', () => {
    expect(validateManifest(manifest())).toEqual([]);
    const bad = manifest({ defaultPlaylist: 'nope' });
    delete bad.files['sha-a'];
    expect(validateManifest(bad).length).toBe(2);
  });

  it('rejects values that would crash the player at run time', () => {
    const tz = manifest();
    tz.screen.timezone = 'Mars/Base';
    expect(validateManifest(tz)).toEqual(['screen.timezone "Mars/Base" is not a time zone']);
    const hours = manifest();
    hours.screen.displayHours = { exceptions: [] } as never;
    expect(validateManifest(hours)).toEqual(['display hours have no weekly list']);
    const window = manifest({ schedule: [{ id: 'e', playlist: 'all', priority: 1, target: 'screen', from: '7am' }] });
    expect(validateManifest(window)).toEqual(['schedule entry "e": from must be HH:MM']);
  });

  it('rejects playlists, sources and entries the player could not run', () => {
    const m = manifest({ dataSources: { w: { id: 'w', refreshS: 0 } } });
    (m.playlists.all as { transition?: unknown }).transition = undefined;
    m.schedule[0]!.priority = 'high' as never;
    m.spots.b = { ...m.spots.b!, id: 'not-b' };
    expect(validateManifest(m)).toEqual([
      'spot "b" is listed under a different id ("not-b")',
      'schedule entry "e1": priority must be a number',
      'playlist "all": transition must be cut, fade or crossfade with ms between 1 and 10000',
      'data source "w": refreshS must be whole seconds, at least 60',
    ]);
  });

  it('holds every id to one grammar and accepts the schemas this player supports', () => {
    // A release plays schema N and N-1, so a screen updated while offline keeps its cached manifest.
    expect(validateManifest(manifest({ schema: 7 }))).toEqual([]);
    expect(validateManifest(manifest({ schema: 8 }))).toEqual([]);
    expect(validateManifest(manifest({ schema: 6 }))).toEqual(['manifest schema 6 is not one this player can play (7, 8)']);
    expect(validateManifest(manifest({ schema: 9 }))).toEqual(['manifest schema 9 is not one this player can play (7, 8)']);
    const m = manifest();
    m.screen.id = '../etc';
    expect(validateManifest(m)).toEqual(['screen id "../etc" is not a valid id']);
  });

  it('extracts feed image hashes from bound list-image fields for manifests and spots (#196)', () => {
    const f1 = '1'.repeat(64);
    const t1 = '2'.repeat(64);
    const f2 = '3'.repeat(64);
    const extra = '4'.repeat(64);
    const m = manifest({
      templates: {
        'base/news@2.0.0': {
          html: 'sha-h',
          manifest: {
            id: 'news',
            version: '2.0.0',
            name: 'News',
            fields: {
              items: {
                type: 'list',
                label: 'Stories',
                maxItems: 2,
                default: [],
                item: { title: { type: 'text', label: 'Title' }, image: { type: 'image', label: 'Photo' } },
              },
            },
            duration: { defaultMs: 10_000, minMs: 4000, maxMs: 60_000 },
            orientations: ['landscape'],
            uses: [],
            background: '#000',
          },
        },
      },
      spots: {
        n: {
          id: 'n',
          name: 'News',
          kind: 'template',
          template: 'base/news@2.0.0',
          durationMs: 10_000,
          data: { items: [] },
          assets: {},
          bindings: { items: { source: 'feed', path: 'items' } },
        },
      },
      dataSources: { feed: { id: 'feed', refreshS: 300 } },
    });
    const bound = manifestBoundFields(m).get('feed') ?? [];
    expect(hasBoundListImage(bound)).toBe(true);
    // What the feed poller is told the manifest shows photos for (#486); a manifest with no list image shows none.
    expect(manifestPhotoSources(m)).toEqual(['feed']);
    expect(manifestPhotoSources(manifest())).toEqual([]);
    const data = {
      items: [
        { title: 'One', image: { file: f1, thumb: t1 } },
        { title: 'Two', image: { file: f2, thumb: f2 } },
        // Beyond maxItems (2): ignored.
        { title: 'Three', image: { file: extra, thumb: extra } },
      ],
    };
    expect(boundImageHashes(bound, data)).toEqual([f1, t1, f2]);
    const snaps = new Map([['feed', { id: 'feed', version: 1, fetchedAt: '2026-11-22T00:00:00Z', checkedAt: '2026-11-22T00:00:00Z', data }]]);
    expect([...manifestSnapshotFiles([m], snaps)]).toEqual([f1, t1, f2]);
    expect([...spotSnapshotFiles(m.spots.n!, m, snaps)]).toEqual([f1, t1, f2]);
  });

  it('keys each template by its owner, id and version, so a base and an org template cannot collide', () => {
    const t = {
      id: 'promo',
      version: '1.0.0',
      name: 'P',
      fields: {},
      duration: { defaultMs: 5000, minMs: 1000, maxMs: 9000 },
      orientations: ['landscape' as const],
      uses: [],
      background: '#000',
    };
    const ok = manifest({ templates: { 'base/promo@1.0.0': { manifest: t, html: 'sha-a' }, 'org_42/promo@1.0.0': { manifest: t, html: 'sha-b' } } });
    expect(validateManifest(ok)).toEqual([]);
    const bare = manifest({ templates: { 'promo@1.0.0': { manifest: t, html: 'sha-a' } } });
    expect(validateManifest(bare)).toEqual(['template key "promo@1.0.0" must be <owner>/promo@1.0.0']);
    const empty = manifest({ templates: { 'base/x@1.0.0': { html: 'sha-a' } as never } });
    expect(validateManifest(empty)).toEqual(['template "base/x@1.0.0" has no manifest']);
  });

  it('only accepts https pages for URL spots', () => {
    for (const url of ['', 'javascript:alert(1)', '/index.html', 'http://127.0.0.1:8090/']) {
      const m = manifest();
      m.spots.u = { id: 'u', name: 'u', kind: 'url', url, durationMs: 5000 };
      expect(validateManifest(m)).toEqual(['spot "u" needs an absolute https URL']);
    }
  });
});

describe('nextDisplayChange', () => {
  const weekdays = { weekly: [{ days: [1, 2, 3, 4, 5], from: '07:00', to: '19:00' }] };
  const ny = 'America/New_York';
  const at = (iso: string) => new Date(iso);
  const next = (hours: Parameters<typeof nextDisplayChange>[0], tz: string, iso: string) => nextDisplayChange(hours, tz, at(iso))?.toISOString();

  it('is none for a screen without display hours, or one always on', () => {
    expect(next(undefined, ny, '2026-11-18T15:00:00Z')).toBeUndefined();
    expect(next({ weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '00:00', to: '24:00' }] }, ny, '2026-11-18T15:00:00Z')).toBeUndefined();
  });

  it("finds the end of the window it is in, in the screen's time zone", () => {
    // Wed 18 Nov 10:00 in New York (UTC-5) -> 19:00 local.
    expect(next(weekdays, ny, '2026-11-18T15:00:00Z')).toBe('2026-11-19T00:00:00.000Z');
  });

  it('skips the weekend to Monday morning', () => {
    // Fri 20 Nov 20:00 local -> Mon 23 Nov 07:00 local.
    expect(next(weekdays, ny, '2026-11-21T01:00:00Z')).toBe('2026-11-23T12:00:00.000Z');
  });

  it('skips a dated exception that keeps it off all day', () => {
    const hours = { ...weekdays, exceptions: [{ date: '2026-11-26', on: [] }] };
    // Wed 25 Nov 20:00 local: Thursday is closed, so Friday 07:00.
    expect(next(hours, ny, '2026-11-26T01:00:00Z')).toBe('2026-11-27T12:00:00.000Z');
  });

  it('follows an overnight window past midnight', () => {
    expect(next({ weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '22:00', to: '02:00' }] }, 'UTC', '2026-11-18T23:00:00Z')).toBe('2026-11-19T02:00:00.000Z');
  });

  it('crosses a daylight saving change on local time', () => {
    // London goes to BST on Sun 29 Mar 2026; 07:00 local that Monday is 06:00Z.
    const daily = { weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], from: '07:00', to: '19:00' }] };
    expect(next(daily, 'Europe/London', '2026-03-29T20:00:00Z')).toBe('2026-03-30T06:00:00.000Z');
  });
});

describe('a window across a daylight-saving change (#808)', () => {
  // New York reads 01:00–02:00 twice on Sun 1 Nov 2026, as EDT (05:00–06:00Z) then EST (06:00–07:00Z), and jumps
  // from 02:00 EST to 03:00 EDT at 07:00Z on Sun 8 Mar 2026. Lord Howe Island reads 01:30–02:00 twice on Sun 5 Apr
  // 2026 (14:30–15:00Z, then 15:00–15:30Z) and jumps from 02:00 to 02:30 at 15:30Z on Sat 3 Oct 2026.
  const playsAt = (timezone: string, from: string, to: string, ...instants: string[]) => {
    const m = manifest({
      screen: { id: 's1', name: 'Counter', timezone, orientation: 'landscape' },
      schedule: [{ id: 'w', playlist: 'breakfast', priority: 1, target: 'screen', from, to }],
    });
    return instants.map((iso) => resolvePlaylist(m, new Date(iso)).id === 'breakfast');
  };
  const ny = 'America/New_York';
  const lordHowe = 'Australia/Lord_Howe';

  it('plays a window inside a repeated hour once', () => {
    const at = ['05:00:00', '05:29:59', '05:30:00', '06:00:00', '06:15:00'].map((t) => `2026-11-01T${t}Z`);
    expect(playsAt(ny, '01:00', '01:30', ...at)).toEqual([true, true, false, false, false]);
  });

  it('ends a window at the first time the clock reads its end', () => {
    const at = ['04:00:00', '05:29:59', '05:30:00', '06:00:00', '06:29:59'].map((t) => `2026-11-01T${t}Z`);
    expect(playsAt(ny, '00:00', '01:30', ...at)).toEqual([true, true, false, false, false]);
  });

  it('plays a window that was playing when the clock went back on through the repeated hour', () => {
    const at = ['05:29:59', '05:30:00', '06:00:00', '06:59:59', '07:59:59', '08:00:00'].map((t) => `2026-11-01T${t}Z`);
    expect(playsAt(ny, '01:30', '03:00', ...at)).toEqual([false, true, true, true, true, false]);
  });

  it('moves an edge the clock skips to the jump, and skips a window inside the skipped hour', () => {
    const at = ['05:00:00', '06:59:59', '07:00:00', '07:59:59', '08:00:00'].map((t) => `2026-03-08T${t}Z`);
    expect(playsAt(ny, '02:30', '04:00', ...at)).toEqual([false, false, true, true, false]);
    expect(playsAt(ny, '00:00', '02:30', ...at)).toEqual([true, true, false, false, false]);
    expect(playsAt(ny, '02:00', '02:30', ...at)).toEqual([false, false, false, false, false]);
  });

  it("follows Lord Howe Island's half-hour changes", () => {
    const back = ['14:30:00', '14:45:00', '15:00:00', '15:29:59', '15:30:00'].map((t) => `2026-04-04T${t}Z`);
    expect(playsAt(lordHowe, '01:30', '02:00', ...back)).toEqual([true, true, true, true, false]);
    expect(playsAt(lordHowe, '01:00', '01:45', ...back)).toEqual([true, false, false, false, false]);
    const forward = ['15:29:59', '15:30:00', '15:45:00'].map((t) => `2026-10-03T${t}Z`);
    expect(playsAt(lordHowe, '02:00', '02:15', ...forward)).toEqual([false, false, false]);
    expect(playsAt(lordHowe, '02:15', '03:00', ...forward)).toEqual([false, true, true]);
  });

  it('holds display hours to the same rule, and finds when they change across the clock change', () => {
    const daily = (from: string, to: string) => ({ weekly: [{ days: [0, 1, 2, 3, 4, 5, 6], from, to }] });
    expect(displayOn(daily('01:00', '01:30'), ny, new Date('2026-11-01T06:15:00Z'))).toBe(false);
    expect(displayOn(daily('01:30', '03:00'), ny, new Date('2026-11-01T06:15:00Z'))).toBe(true);
    expect(nextDisplayChange(daily('01:30', '03:00'), ny, new Date('2026-11-01T05:00:00Z'))?.toISOString()).toBe('2026-11-01T05:30:00.000Z');
    expect(nextDisplayChange(daily('01:30', '03:00'), ny, new Date('2026-11-01T05:45:00Z'))?.toISOString()).toBe('2026-11-01T08:00:00.000Z');
    expect(nextDisplayChange(daily('02:30', '04:00'), ny, new Date('2026-03-08T05:00:00Z'))?.toISOString()).toBe('2026-03-08T07:00:00.000Z');
  });
});
