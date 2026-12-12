// The Schedule page's week view (M3-19): what a screen plays through its week, in its own time zone,
// from the entries aimed at it, its groups or every screen, to the minute. Checked against a week
// written out by hand, and against player-core's resolvePlaylist (what the screen itself runs) at
// the start of every stretch it draws.
import { reaches, targetIdOf } from '@signforge/compiler/schedule';
import type { ScheduleEntry, ScreenManifest } from '@signforge/contract';
import { resolvePlaylist } from '@signforge/player-core';
import { describe, expect, it } from 'vitest';
import {
  describeWhen,
  entryElsewhere,
  entryPreview,
  minuteNow,
  publishedEntries,
  takeoverElsewhere,
  weekOf,
  type ScheduleEntryView,
} from '../src/lib/schedule';
import { scheduleEntry } from './schedule-entry';

const entry = (id: string, over: Partial<ScheduleEntryView>) => scheduleEntry(id, { playlistId: 'main', ...over });

const lobby = { id: 'scr_lobby', timezone: 'America/New_York' };
const groups = [
  { id: 'grp_front', name: 'Front', screenIds: ['scr_lobby'] },
  { id: 'grp_back', name: 'Back', screenIds: ['scr_hall'] },
];
const entries = [
  entry('sch_breakfast', { playlistId: 'breakfast', target: 'group', groupId: 'grp_front', days: [1, 2, 3, 4, 5], from: '06:00', to: '10:00' }),
  entry('sch_lunch', { playlistId: 'lunch', target: 'screen', screenId: 'scr_lobby', from: '11:00', to: '14:00' }),
  entry('sch_saturday', { playlistId: 'flash', target: 'org', days: [6] }),
  entry('sch_dinner', { playlistId: 'dinner', target: 'group', groupId: 'grp_back' }),
  // Wednesday 12:00 to 14:00 in New York.
  entry('sch_takeover', {
    playlistId: 'flash',
    priority: 100,
    startsAt: '2026-11-18T17:00:00.000Z',
    endsAt: '2026-11-18T19:00:00.000Z',
    takeover: true,
  }),
];
// Wednesday 18 November 2026, 7 am in New York (UTC-5).
const at = new Date('2026-11-18T12:00:00Z');
const week = weekOf({ screen: lobby, groups, entries, defaultPlaylistId: 'main', at });
/** What plays at the top of the hour. */
const playlistAt = (date: string, hour: number) => week.find((d) => d.date === date)?.hours[hour]?.segments[0]?.playlistId;

describe('the week view', () => {
  it("lays out the screen's week, Monday first, in its time zone", () => {
    expect(week.map((d) => d.date)).toEqual(['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22']);
    expect(week.every((d) => d.hours.length === 24 && d.hours.every((h) => h !== null))).toBe(true);
    // Every hour is covered from its first minute to its last.
    for (const h of week.flatMap((d) => d.hours)) {
      expect(h!.segments[0]!.from).toBe(0);
      expect(h!.segments.at(-1)!.to).toBe(60);
      h!.segments.slice(1).forEach((g, i) => expect(g.from).toBe(h!.segments[i]!.to));
    }
  });

  it('plays what the entries say, hour by hour: a test week written out', () => {
    expect([5, 6, 9, 10, 11, 13, 14].map((h) => playlistAt('2026-11-16', h))).toEqual(['main', 'breakfast', 'breakfast', 'main', 'lunch', 'lunch', 'main']);
    // Wednesday: the takeover from noon to two, above the screen's own lunch.
    expect([11, 12, 13, 14].map((h) => playlistAt('2026-11-18', h))).toEqual(['lunch', 'flash', 'flash', 'main']);
    expect(week.find((d) => d.date === '2026-11-18')!.hours.map((h) => h!.segments[0]!.takeover)).toEqual(
      Array.from({ length: 24 }, (_, h) => h === 12 || h === 13),
    );
    // Saturday: every screen's Flash, but the screen's own lunch wins the tie at midday.
    expect([6, 11, 15].map((h) => playlistAt('2026-11-21', h))).toEqual(['flash', 'lunch', 'flash']);
  });

  it('agrees with resolvePlaylist, which the screen runs, at the start of everything it draws', () => {
    // The entries this screen gets, chosen by the compiler's rule (packages/compiler test/schedule.test.ts tests it).
    const mine = entries.filter((e) => reaches({ target: e.target, targetId: targetIdOf(e) }, { id: lobby.id, groups: ['grp_front'] }));
    const schedule: ScheduleEntry[] = mine.map((e) => ({
      id: e.id,
      playlist: e.playlistId,
      priority: e.priority,
      target: e.target,
      ...(e.days ? { days: e.days } : {}),
      ...(e.from ? { from: e.from } : {}),
      ...(e.to ? { to: e.to } : {}),
      ...(e.startsAt ? { startsAt: e.startsAt } : {}),
      ...(e.endsAt ? { endsAt: e.endsAt } : {}),
    }));
    const playlist = (id: string) => ({ id, name: id, transition: { type: 'cut' as const }, items: [] });
    const manifest: ScreenManifest = {
      schema: 4,
      id: 'm',
      generatedAt: '2026-11-16T00:00:00Z',
      screen: { id: lobby.id, name: 'Lobby', timezone: lobby.timezone, orientation: 'landscape' },
      files: {},
      templates: {},
      spots: {},
      playlists: Object.fromEntries(['main', 'breakfast', 'lunch', 'flash', 'dinner'].map((id) => [id, playlist(id)])),
      dataSources: {},
      schedule,
      defaultPlaylist: 'main',
    };
    for (const day of week)
      for (const cell of day.hours)
        for (const g of cell!.segments) {
          const when = new Date(cell!.at.getTime() + g.from * 60_000);
          expect(g.playlistId, when.toISOString()).toBe(resolvePlaylist(manifest, when).id);
        }
  });

  it('keeps 24 local hours on a day the clocks change, each at its own instant', () => {
    // Sunday 1 November 2026: New York falls back an hour at 2 am.
    const fallBack = weekOf({ screen: lobby, groups, entries: [], defaultPlaylistId: 'main', at: new Date('2026-11-01T12:00:00Z') });
    const sunday = fallBack.find((d) => d.date === '2026-11-01')!;
    expect(sunday.hours.map((h) => h!.at.toISOString()).slice(0, 4)).toEqual([
      '2026-11-01T04:00:00.000Z',
      '2026-11-01T05:00:00.000Z',
      '2026-11-01T07:00:00.000Z',
      '2026-11-01T08:00:00.000Z',
    ]);
  });

  it("draws Lord Howe Island's hours where its clock reads them after a half-hour change (#804)", () => {
    const howe = { id: 's', timezone: 'Australia/Lord_Howe' };
    const early = [scheduleEntry('e', { playlistId: 'x', from: '03:00', to: '04:00' })];
    // Sunday 4 October 2026: at 02:00 (+10:30) the clock goes to 02:30 (+11:00).
    const sunday = weekOf({ screen: howe, groups: [], entries: early, defaultPlaylistId: 'm', at: new Date('2026-10-01T00:00:00Z') }).find(
      (d) => d.date === '2026-10-04',
    )!;
    expect(sunday.hours[2]!.at.toISOString()).toBe('2026-10-03T15:30:00.000Z');
    expect(sunday.hours[2]!.segments.map((g) => [g.from, g.to])).toEqual([[30, 60]]);
    expect(sunday.hours[3]!.at.toISOString()).toBe('2026-10-03T16:00:00.000Z');
    expect(sunday.hours[3]!.segments.map((g) => g.playlistId)).toEqual(['x']);
    expect(sunday.hours[4]!.segments.map((g) => g.playlistId)).toEqual(['m']);
  });

  it('puts now in the hour a half-hour change cuts at the minute its clock reads (#804)', () => {
    const howe = { id: 's', timezone: 'Australia/Lord_Howe' };
    const sunday = weekOf({ screen: howe, groups: [], entries: [], defaultPlaylistId: 'm', at: new Date('2026-10-01T00:00:00Z') }).find(
      (d) => d.date === '2026-10-04',
    )!;
    // 02:45 local (15:45Z) is 45 minutes into hour 2, which begins at 02:30; 03:00 (16:00Z) is hour 3's, not hour 2's.
    expect(minuteNow(sunday.hours[2]!, Date.parse('2026-10-03T15:45:00Z'))).toBe(45);
    expect(minuteNow(sunday.hours[2]!, Date.parse('2026-10-03T16:00:00Z'))).toBeNull();
    expect(minuteNow(sunday.hours[3]!, Date.parse('2026-10-03T16:00:00Z'))).toBe(0);
    expect(minuteNow(sunday.hours[2]!, Date.parse('2026-10-03T15:29:00Z'))).toBeNull();
  });

  // A takeover confined to the second 01:00–02:00 the night New York falls back: 01:15–01:45 EST.
  const second = entry('sch_second', {
    playlistId: 'flash',
    priority: 100,
    startsAt: '2026-11-01T06:15:00.000Z',
    endsAt: '2026-11-01T06:45:00.000Z',
    takeover: true,
  });
  const segmentsOf = (h: { segments: { from: number; to: number; playlistId: string; takeover: boolean }[] }) =>
    h.segments.map((g) => [g.from, g.to, g.playlistId, ...(g.takeover ? ['takeover'] : [])]);

  it("draws what plays through a repeated hour's second reading, as the screen plays it (#821)", () => {
    const sunday = weekOf({ screen: lobby, groups, entries: [second], defaultPlaylistId: 'main', at: new Date('2026-11-01T12:00:00Z') }).find(
      (d) => d.date === '2026-11-01',
    )!;
    expect(segmentsOf(sunday.hours[1]!)).toEqual([[0, 60, 'main']]);
    expect(sunday.hours[1]!.again!.at.toISOString()).toBe('2026-11-01T06:00:00.000Z');
    expect(segmentsOf(sunday.hours[1]!.again!)).toEqual([
      [0, 15, 'main'],
      [15, 45, 'flash', 'takeover'],
      [45, 60, 'main'],
    ]);
    expect(sunday.hours.filter((h) => h!.again)).toHaveLength(1);
    const manifest: ScreenManifest = {
      schema: 4,
      id: 'm',
      generatedAt: '2026-11-01T00:00:00Z',
      screen: { id: lobby.id, name: 'Lobby', timezone: lobby.timezone, orientation: 'landscape' },
      files: {},
      templates: {},
      spots: {},
      playlists: Object.fromEntries(['main', 'flash'].map((id) => [id, { id, name: id, transition: { type: 'cut' as const }, items: [] }])),
      dataSources: {},
      schedule: [{ id: second.id, playlist: 'flash', priority: 100, target: 'org', startsAt: second.startsAt!, endsAt: second.endsAt! }],
      defaultPlaylist: 'main',
    };
    expect(resolvePlaylist(manifest, new Date('2026-11-01T06:30:00Z')).id).toBe('flash');
    // Now, in the second reading, is in it and not in the first.
    expect(minuteNow(sunday.hours[1]!, Date.parse('2026-11-01T06:30:00Z'))).toBeNull();
    expect(minuteNow(sunday.hours[1]!.again!, Date.parse('2026-11-01T06:30:00Z'))).toBe(30);
  });

  it("draws Lord Howe Island's repeated half hour from 01:30 (#821)", () => {
    // Sunday 5 April 2026: at 02:00 (+11:00) the clock goes back to 01:30 (+10:30), which reads again from 15:00Z.
    const howe = { id: 's', timezone: 'Australia/Lord_Howe' };
    const takeover = entry('t', { playlistId: 'x', priority: 100, startsAt: '2026-04-04T15:05:00.000Z', endsAt: '2026-04-04T15:25:00.000Z', takeover: true });
    const sunday = weekOf({ screen: howe, groups: [], entries: [takeover], defaultPlaylistId: 'm', at: new Date('2026-04-01T00:00:00Z') }).find(
      (d) => d.date === '2026-04-05',
    )!;
    expect(segmentsOf(sunday.hours[1]!)).toEqual([[0, 60, 'm']]);
    expect(segmentsOf(sunday.hours[1]!.again!)).toEqual([
      [30, 35, 'm'],
      [35, 55, 'x', 'takeover'],
      [55, 60, 'm'],
    ]);
    expect(minuteNow(sunday.hours[1]!.again!, Date.parse('2026-04-04T15:10:00Z'))).toBe(40);
  });

  it('names a takeover in the second reading among where an entry loses (#821)', () => {
    const p = entryPreview({
      screen: lobby,
      groups,
      entries: [second],
      draft: { ...draft, from: '00:00', to: '04:00' },
      defaultPlaylistId: 'main',
      names,
      at: new Date('2026-11-01T12:00:00Z'),
    });
    expect(p.text).toBe('Plays Holiday promo Every day, 00:00–04:00, except Sun 01:15–01:45 again when a takeover of Flash sale cuts in.');
  });

  describe('keeps a loss through the repeated hour as one stretch (#821)', () => {
    /** The draft's preview against one entry for every screen at priority 5, the week New York falls back. */
    const against = (window: Partial<ScheduleEntryView>, over: Partial<typeof draft> = {}) =>
      entryPreview({
        screen: lobby,
        groups,
        entries: [entry('sch_early', { playlistId: 'breakfast', priority: 5, ...window })],
        draft: { ...draft, ...over },
        defaultPlaylistId: 'main',
        names,
        at: new Date('2026-11-01T12:00:00Z'),
      }).text;

    it('says a draft beaten at every time it plays would not play', () => {
      expect(against({ from: '00:00', to: '04:00' }, { from: '00:00', to: '04:00' })).toBe(
        'Holiday promo would not play: Breakfast on every screen wins whenever it would (priority 5).',
      );
    });

    it('names an early window once, on every day', () => {
      expect(against({ from: '00:00', to: '04:00' })).toBe('Plays Holiday promo all day, except 00:00–04:00 when Breakfast on every screen wins (priority 5).');
    });

    it('names a window across the repeated hour once, with no loss of its own in the second reading', () => {
      expect(against({ from: '01:00', to: '03:00' })).toBe('Plays Holiday promo all day, except 01:00–03:00 when Breakfast on every screen wins (priority 5).');
    });
  });
});

describe('to the minute', () => {
  // Monday 16 November 2026 in New York: lunch 11:30 to 13:15, a short break 16:10 to 16:50, and a
  // takeover 14:05 to 14:55 (19:05 to 19:55 UTC).
  const day = weekOf({
    screen: lobby,
    groups,
    entries: [
      entry('sch_lunch', { playlistId: 'lunch', target: 'screen', screenId: 'scr_lobby', days: [1], from: '11:30', to: '13:15' }),
      entry('sch_break', { playlistId: 'break', target: 'org', days: [1], from: '16:10', to: '16:50' }),
      entry('sch_flash', { playlistId: 'flash', priority: 100, startsAt: '2026-11-16T19:05:00.000Z', endsAt: '2026-11-16T19:55:00.000Z', takeover: true }),
    ],
    defaultPlaylistId: 'main',
    at,
  }).find((d) => d.date === '2026-11-16')!;
  const hour = (h: number) => day.hours[h]!.segments.map((g) => [g.from, g.to, g.playlistId, ...(g.takeover ? ['takeover'] : [])]);

  it('draws what starts or ends inside an hour where it does', () => {
    expect(hour(11)).toEqual([
      [0, 30, 'main'],
      [30, 60, 'lunch'],
    ]);
    expect(hour(12)).toEqual([[0, 60, 'lunch']]);
    expect(hour(13)).toEqual([
      [0, 15, 'lunch'],
      [15, 60, 'main'],
    ]);
    expect(hour(16)).toEqual([
      [0, 10, 'main'],
      [10, 50, 'break'],
      [50, 60, 'main'],
    ]);
  });

  it('shows a takeover shorter than an hour', () => {
    expect(hour(14)).toEqual([
      [0, 5, 'main'],
      [5, 55, 'flash', 'takeover'],
      [55, 60, 'main'],
    ]);
  });
});

describe('as drafted', () => {
  it('leaves out a removed entry, and of two takeovers draws the newer', () => {
    const older = entry('sch_b', {
      playlistId: 'flash',
      priority: 100,
      startsAt: '2026-11-18T17:00:00.000Z',
      endsAt: '2026-11-18T19:00:00.000Z',
      takeover: true,
    });
    const newer = entry('sch_a', {
      playlistId: 'lunch',
      priority: 100,
      startsAt: '2026-11-18T17:30:00.000Z',
      endsAt: '2026-11-18T18:00:00.000Z',
      takeover: true,
    });
    const removed = entry('sch_c', { playlistId: 'dinner', target: 'screen', screenId: 'scr_lobby', deleted: true });
    const wed = weekOf({ screen: lobby, groups, entries: [older, newer, removed], defaultPlaylistId: 'main', at }).find((d) => d.date === '2026-11-18')!;
    expect(wed.hours[12]!.segments.map((g) => [g.from, g.playlistId])).toEqual([
      [0, 'flash'],
      [30, 'lunch'],
    ]);
    expect(wed.hours[13]!.segments.map((g) => g.playlistId)).toEqual(['flash']);
    expect(wed.hours.flatMap((h) => h!.segments).some((g) => g.playlistId === 'dinner')).toBe(false);
  });
});

describe('an entry in words', () => {
  it('says when it plays', () => {
    expect(describeWhen(entries[0]!)).toBe('Mon–Fri, 06:00–10:00');
    expect(describeWhen(entries[1]!)).toBe('Every day, 11:00–14:00');
    expect(describeWhen(entries[2]!)).toBe('Sat, all day');
    expect(describeWhen(entry('d', { startDate: '2026-12-01', endDate: '2026-12-24', days: [0, 6] }))).toBe('Sat, Sun, all day, 2026-12-01 to 2026-12-24');
    expect(describeWhen(entry('d', { from: '22:00', to: '02:00' }))).toBe('Every day, 22:00–02:00 (into the next day)');
  });
});

// "What this screen will play" (#181): the entry dialog's one line for a screen, over the drafted
// entries plus this one, in a week of the fixed `at` above, never the clock.
/** An entry as published, its draft unchanged. */
const shipped = (id: string, over: Partial<ScheduleEntryView>) => entry(id, { published: true, draftChanged: false, publishedAt: 1, ...over });
const utcLobby = { id: 'scr_lobby', timezone: 'UTC' };
const driveThru = [{ id: 'grp_drive', name: 'Drive-thru', screenIds: ['scr_lobby'] }];
const NAMES: Record<string, string> = { holiday: 'Holiday promo', breakfast: 'Breakfast', flash: 'Flash sale', main: 'All day' };
const names = (id: string) => NAMES[id] ?? id;
const draft: Parameters<typeof entryPreview>[0]['draft'] = {
  playlistId: 'holiday',
  priority: 0,
  days: null,
  from: null,
  to: null,
  startDate: null,
  endDate: null,
  replaces: null,
};
const breakfast = shipped('sch_breakfast', { playlistId: 'breakfast', target: 'group', groupId: 'grp_drive', priority: 10, from: '06:00', to: '10:30' });
const preview = (entries: ScheduleEntryView[], over: Partial<typeof draft> = {}) =>
  entryPreview({ screen: utcLobby, groups: driveThru, entries, draft: { ...draft, ...over }, defaultPlaylistId: 'main', names, at });

describe('entryPreview', () => {
  it('says what plays when nothing outranks it', () => {
    expect(preview([])).toEqual({ text: 'Plays Holiday promo all day.', raise: null });
    expect(preview([], { days: [1, 2, 3, 4, 5], from: '09:00', to: '17:00' }).text).toBe('Plays Holiday promo Mon–Fri, 09:00–17:00.');
  });

  it('names where it loses, to which entry and why, and offers the priority that wins', () => {
    expect(preview([breakfast])).toEqual({
      text: 'Plays Holiday promo all day, except 06:00–10:30 when Breakfast on Drive-thru wins (priority 10).',
      raise: { priority: 11, above: 'Breakfast' },
    });
  });

  it('says on which days, when it does not lose on every day it plays', () => {
    const weekdays = { ...breakfast, days: [1, 2, 3, 4, 5] };
    expect(preview([weekdays]).text).toBe('Plays Holiday promo all day, except Mon–Fri 06:00–10:30 when Breakfast on Drive-thru wins (priority 10).');
  });

  it('wins a tie against a group or every screen: a screen entry is more specific', () => {
    expect(preview([{ ...breakfast, priority: 0 }])).toEqual({ text: 'Plays Holiday promo all day.', raise: null });
  });

  it('says when it would not play at all, and still offers the priority that wins', () => {
    const always = shipped('sch_always', { playlistId: 'breakfast', target: 'org', priority: 5 });
    expect(preview([always])).toEqual({
      text: 'Holiday promo would not play: Breakfast on every screen wins whenever it would (priority 5).',
      raise: { priority: 6, above: 'Breakfast' },
    });
  });

  it('cannot outrank a takeover, so offers no raise', () => {
    const takeover = shipped('sch_takeover', {
      playlistId: 'flash',
      priority: 100,
      startsAt: '2026-11-18T14:00:00.000Z',
      endsAt: '2026-11-18T16:00:00.000Z',
      takeover: true,
    });
    expect(preview([takeover])).toEqual({ text: 'Plays Holiday promo all day, except Wed 14:00–16:00 when a takeover of Flash sale cuts in.', raise: null });
  });

  it('leaves out the entry it changes, and one waiting to be removed', () => {
    expect(preview([breakfast], { replaces: breakfast }).text).toBe('Plays Holiday promo all day.');
    expect(preview([{ ...breakfast, deleted: true }]).text).toBe('Plays Holiday promo all day.');
  });

  it('says when its dates leave it out of this week', () => {
    expect(preview([], { startDate: '2026-12-01', endDate: '2026-12-24' }).text).toBe('Holiday promo does not play this week: 2026-12-01 to 2026-12-24.');
  });
});

describe('entryPreview after Save and publish, over what screens have (#181 review)', () => {
  /** The preview over the published schedule plus this entry, which publishes alone and last. */
  const live = (entries: ScheduleEntryView[], over: Partial<typeof draft> = {}) =>
    entryPreview({
      screen: utcLobby,
      groups: driveThru,
      entries: publishedEntries(entries),
      draft: { ...draft, ...over },
      defaultPlaylistId: 'main',
      names,
      at,
    });
  const published = { ...breakfast, live: { ...breakfast } };

  it('keeps an outranking entry removed but not published: screens still have it', () => {
    const removed = { ...published, deleted: true, draftChanged: true };
    expect(preview([removed]).text).toBe('Plays Holiday promo all day.');
    expect(live([removed])).toEqual({
      text: 'Plays Holiday promo all day, except 06:00–10:30 when Breakfast on Drive-thru wins (priority 10).',
      raise: { priority: 11, above: 'Breakfast' },
    });
  });

  it('keeps the published priority of an entry whose lower one is not published', () => {
    const lowered = { ...published, priority: 0, draftChanged: true };
    expect(preview([lowered]).text).toBe('Plays Holiday promo all day.');
    expect(live([lowered]).text).toBe('Plays Holiday promo all day, except 06:00–10:30 when Breakfast on Drive-thru wins (priority 10).');
  });

  it('leaves out an entry never published, which the drafted line counts', () => {
    const unpublished = { ...breakfast, published: false, draftChanged: true, publishedAt: null, live: null };
    expect(preview([unpublished]).raise).toEqual({ priority: 11, above: 'Breakfast' });
    expect(live([unpublished])).toEqual({ text: 'Plays Holiday promo all day.', raise: null });
  });

  it('ranks an edited entry among the drafts by its own id, as the week view does (#803)', () => {
    const a = scheduleEntry('sch_a', { playlistId: 'A', target: 'screen', screenId: 's' });
    const m = scheduleEntry('sch_m', { playlistId: 'M', target: 'screen', screenId: 's' });
    const screen = { id: 's', timezone: 'UTC' };
    const week = weekOf({ screen, groups: [], entries: [a, m], defaultPlaylistId: 'd', at });
    expect(new Set(week.flatMap((d) => d.hours.flatMap((h) => h!.segments.map((g) => g.playlistId))))).toEqual(new Set(['M']));
    const p = entryPreview({ screen, groups: [], entries: [a, m], draft: { ...draft, playlistId: 'M', replaces: m }, defaultPlaylistId: 'd', names, at });
    expect(p).toEqual({ text: 'Plays M all day.', raise: null });
  });

  it('keeps an edited entry in its own place when its id sorts first, so the tied draft after it wins (#803)', () => {
    const a = scheduleEntry('sch_a', { playlistId: 'A', target: 'screen', screenId: 's' });
    const m = scheduleEntry('sch_m', { playlistId: 'M', target: 'screen', screenId: 's' });
    const screen = { id: 's', timezone: 'UTC' };
    const p = entryPreview({ screen, groups: [], entries: [a, m], draft: { ...draft, playlistId: 'A', replaces: a }, defaultPlaylistId: 'd', names, at });
    expect(p).toEqual({ text: 'A would not play: M on this screen wins whenever it would (priority 0).', raise: { priority: 1, above: 'M' } });
  });

  it('puts a new entry last among the drafts, so it wins a full tie with one', () => {
    const a = scheduleEntry('sch_zz', { playlistId: 'A', target: 'screen', screenId: 'scr_lobby' });
    expect(preview([a])).toEqual({ text: 'Plays Holiday promo all day.', raise: null });
  });

  it('keeps a draft never published in its own place: added before a tied published entry, it loses to it (#811 review)', () => {
    const old = entry('sch_old', { playlistId: 'holiday', target: 'screen', screenId: 'scr_lobby', priority: 5, createdAt: 1000 });
    const newer = shipped('sch_new', { playlistId: 'breakfast', target: 'screen', screenId: 'scr_lobby', priority: 5, createdAt: 2000 });
    const p = live([old, { ...newer, live: { ...newer } }], { priority: 5, replaces: old });
    expect(p).toEqual({
      text: 'Holiday promo would not play: Breakfast on this screen wins whenever it would (priority 5).',
      raise: { priority: 6, above: 'Breakfast' },
    });
  });

  it('wins a full tie with a published entry for the same screen: it publishes last, the newest', () => {
    const same = shipped('sch_same', { playlistId: 'breakfast', target: 'screen', screenId: 'scr_lobby' });
    expect(live([{ ...same, live: { ...same } }]).text).toBe('Plays Holiday promo all day.');
  });
});

describe('entryPreview when it loses everywhere', () => {
  it('says it would not play, though more than one entry wins its times', () => {
    const weekdays = shipped('sch_weekdays', { playlistId: 'breakfast', days: [1, 2, 3, 4, 5], priority: 5 });
    const weekend = shipped('sch_weekend', { playlistId: 'flash', days: [6, 0], priority: 3 });
    expect(preview([weekdays, weekend]).text).toBe(
      'Holiday promo would not play: Mon–Fri all day when Breakfast on every screen wins (priority 5); Sat, Sun all day when Flash sale on every screen wins (priority 3).',
    );
  });
});

describe('where the first default plays besides an entry or a takeover (#848)', () => {
  const end = Date.parse('2026-12-12T14:00:00Z');

  it('after a takeover ends, at its end in the viewer’s zone, and on the screens it does not reach', () => {
    expect(takeoverElsewhere(end, 'Door', 'UTC')).toBe("after the takeover ends at 14:00 on 12 Dec, and on screens it doesn't reach");
    expect(takeoverElsewhere(end, 'Front', 'America/New_York')).toBe("after the takeover ends at 09:00 on 12 Dec, and on screens it doesn't reach");
  });

  it('with no end filled in yet, after it ends, with no time', () => {
    expect(takeoverElsewhere(Number.NaN, 'Door', 'UTC')).toBe("after the takeover ends, and on screens it doesn't reach");
    expect(takeoverElsewhere(Number.NaN, undefined, 'UTC')).toBe('after the takeover ends');
  });

  it('a takeover on every screen reaches them all: only after it ends', () => {
    expect(takeoverElsewhere(end, undefined, 'UTC')).toBe('after the takeover ends at 14:00 on 12 Dec');
  });

  it('outside an entry’s times, and on every screen it does not reach; all day on one screen, on the rest', () => {
    expect(entryElsewhere('23:00–23:15', 'Lobby')).toBe('outside 23:00–23:15 on Lobby, and on every screen it does not reach');
    expect(entryElsewhere('23:00–23:15', undefined)).toBe('outside 23:00–23:15');
    expect(entryElsewhere('Always', 'Door')).toBe('on every screen but Door');
  });
});
