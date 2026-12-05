// The schedule tools (M3-19): which playlist plays on which screens and when, called through the
// registry as the CMS calls them, and what a publish then gives each screen at chosen instants.
// Time is never read from the machine's clock: what plays is resolved at fixed instants, and the
// takeover tests fix `Date`.
import type { ScreenManifest } from '@signforge/contract';
import { seedOrganization, testScope } from '@signforge/db/testing';
import { resolvePlaylist } from '@signforge/player-core';
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OrgScope } from '@signforge/db';
import { type Caller, dispatch, manifestKey, registry } from '../src';
import { editorCalls, ok, racing } from './calls';
import { memberOf } from './member';

/** Instants in Europe/London, which is UTC in November. 2026-11-17 is a Tuesday. */
const at = (iso: string) => new Date(`${iso}Z`);

/**
 * An org with everything published: screens Lobby (in group Front) and Hall, and playlists Main
 * (the default), Breakfast, Lunch and Flash, each playing one photo.
 */
async function setup(orgId: string) {
  await seedOrganization(env.DB, orgId);
  const org = testScope(env.DB, orgId);
  const lobby = await org.screens.insert({ name: 'Lobby', timezone: 'Europe/London', orientation: 'landscape' });
  const hall = await org.screens.insert({ name: 'Hall', timezone: 'Europe/London', orientation: 'landscape' });
  const front = await org.screenGroups.insert({ name: 'Front' });
  await org.screenGroups.setMembers(front.id, [lobby.id]);
  const photo = { sha256: 'a'.repeat(64), type: 'image/jpeg', size: 2000, width: 1920, height: 1080 };
  const asset = await org.assets.insert({ kind: 'image', name: 'photo.jpg', status: 'verified', ...photo });
  await org.assets.renditions.insert({ assetId: asset.id, orientation: 'landscape', ...photo });
  const still = await org.spots.insert({ name: 'Still', kind: 'image', durationMs: 5000, assetId: asset.id, fit: 'contain' });
  const playlist = async (name: string) => {
    const p = await org.playlists.insert({ name, transitionJson: JSON.stringify({ type: 'cut' }) });
    await org.playlists.setItems(p.id, [still.id]);
    return p.id;
  };
  const main = await playlist('Main');
  const breakfast = await playlist('Breakfast');
  const lunch = await playlist('Lunch');
  const flash = await playlist('Flash');
  await org.commit((await org.settings.stage.set({ defaultPlaylistId: main })).writes);
  const call = editorCalls(org);
  await ok(call('publish', {}));
  /** The playlist each screen plays at `when`, from the manifest its last publish stored. */
  const playingAt = async (when: Date) => {
    const on = async (screenId: string) => {
      const id = (await org.screens.get(screenId))!.desiredManifestId!;
      const manifest = (await (await env.BLOBS.get(manifestKey(orgId, screenId, id)))!.json()) as ScreenManifest;
      return resolvePlaylist(manifest, when).id;
    };
    return { lobby: await on(lobby.id), hall: await on(hall.id) };
  };
  /** Publish these entries' drafts. */
  const publish = (...entries: { id: string; version: number }[]) =>
    ok(call('publish', { drafts: entries.map((e) => ({ kind: 'schedule_entry', id: e.id, version: e.version })) }));
  return { org, call, playingAt, publish, lobby: lobby.id, hall: hall.id, front: front.id, main, breakfast, lunch, flash, still: still.id };
}

type Entry = { id: string; version: number; takeover: boolean };
const entryOf = (out: Record<string, unknown>) => out.entry as Entry;

afterEach(() => vi.useRealTimers());

describe('schedule entries', () => {
  it('schedules a playlist on every screen, a group or one screen, on dates, weekdays and a daily window', async () => {
    const { call, hall, front, breakfast, lunch, flash } = await setup('sch-create');
    const weekdays = await ok(
      call('save_schedule_entry', {
        playlistId: breakfast,
        target: 'group',
        groupId: front,
        days: [5, 1, 2, 3, 4],
        from: '06:00',
        to: '10:00',
        idempotencyKey: 'sch-create-1',
      }),
    );
    expect(weekdays.entry).toMatchObject({
      playlistId: breakfast,
      target: 'group',
      groupId: front,
      screenId: null,
      priority: 0,
      days: [1, 2, 3, 4, 5],
      from: '06:00',
      to: '10:00',
      startDate: null,
      startsAt: null,
      endsAt: null,
      takeover: false,
      version: 1,
      published: false,
      draftChanged: true,
    });
    const atHall = await ok(call('save_schedule_entry', { playlistId: lunch, target: 'screen', screenId: hall, from: '11:00', to: '14:00' }));
    const season = await ok(call('save_schedule_entry', { playlistId: flash, target: 'org', priority: 5, startDate: '2026-12-01', endDate: '2026-12-24' }));
    expect(season.entry).toMatchObject({
      target: 'org',
      groupId: null,
      screenId: null,
      priority: 5,
      startDate: '2026-12-01',
      endDate: '2026-12-24',
      days: null,
    });
    const { entries } = await ok(call('list_schedule_entries', {}));
    expect(entries).toEqual(expect.arrayContaining([weekdays.entry, atHall.entry, season.entry]));
    expect(entries).toHaveLength(3);
  });

  it('lists the unpublished entries alone, newest edit first, counting them all (#357)', async () => {
    const { call, breakfast, lunch, publish } = await setup('sch-unpublished');
    type Entry = { id: string; version: number };
    const first = (await ok(call('save_schedule_entry', { playlistId: breakfast, target: 'org', priority: 1 }))).entry as Entry;
    await publish(first);
    const second = (await ok(call('save_schedule_entry', { playlistId: lunch, target: 'org', priority: 2 }))).entry as Entry;
    const page = await ok(call('list_schedule_entries', { unpublished: true, limit: 1 }));
    expect((page.entries as Entry[]).map((e) => e.id)).toEqual([second.id]);
    expect(page.total).toBe(1);
    expect((await ok(call('list_schedule_entries', {}))).total).toBe(2);
  });

  it('refuses an entry a screen would refuse, one aimed wrongly, or at what does not exist', async () => {
    const { call, lobby, front, breakfast } = await setup('sch-refuse');
    const make = (over: Record<string, unknown>) => call('save_schedule_entry', { playlistId: breakfast, target: 'screen', screenId: lobby, ...over });
    expect(await make({ from: '6am', days: [7], startDate: 'Monday' })).toMatchObject({
      ok: false,
      error: 'invalid_input',
      details: { problems: ['from must be HH:MM', 'days must be 0-6', 'startDate must be YYYY-MM-DD'] },
    });
    expect(await make({ days: [1, 1] })).toMatchObject({ ok: false, error: 'invalid_input', details: { problems: ['days must not repeat'] } });
    expect(await make({ target: 'group' })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await make({ target: 'org' })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await make({ playlistId: 'pls_gone' })).toMatchObject({ ok: false, error: 'not_found' });
    expect(await make({ screenId: 'scr_gone' })).toMatchObject({ ok: false, error: 'not_found' });
    expect(await make({ target: 'group', screenId: undefined, groupId: 'grp_gone' })).toMatchObject({ ok: false, error: 'not_found' });
    expect(await make({ target: 'group', screenId: undefined, groupId: front })).toMatchObject({ ok: true });
  });

  it('changes an entry with ifVersion, refuses an edit from an old read or of the other kind, and deletes', async () => {
    const { call, lobby, front, breakfast, lunch } = await setup('sch-update');
    const made = entryOf(await ok(call('save_schedule_entry', { playlistId: breakfast, target: 'screen', screenId: lobby, from: '06:00', to: '10:00' })));
    const edited = await ok(
      call('save_schedule_entry', { scheduleEntryId: made.id, playlistId: lunch, target: 'group', groupId: front, from: null, days: [0, 6], ifVersion: 1 }),
    );
    expect(edited.entry).toMatchObject({
      playlistId: lunch,
      target: 'group',
      groupId: front,
      screenId: null,
      from: null,
      to: '10:00',
      days: [0, 6],
      version: 2,
    });
    expect(await call('save_schedule_entry', { scheduleEntryId: made.id, priority: 3, ifVersion: 1 })).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { id: made.id, version: 2 },
    });
    expect(await call('save_schedule_entry', { scheduleEntryId: made.id, endsAt: '2030-01-01T00:00:00Z', ifVersion: 2 })).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
    expect(await call('save_schedule_entry', { scheduleEntryId: made.id, to: '25:00', ifVersion: 2 })).toMatchObject({ ok: false, error: 'invalid_input' });
    // Not at a version it has moved on from (#268: the drawer's Undo of an entry it made).
    expect(await call('delete', { type: 'schedule_entry', id: made.id, ifVersion: 1 })).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { id: made.id, version: 2 },
    });
    // Never published: it goes at once.
    expect(await ok(call('delete', { type: 'schedule_entry', id: made.id, ifVersion: 2 }))).toEqual({ deleted: made.id, version: null });
    expect(await call('delete', { type: 'schedule_entry', id: made.id })).toMatchObject({ ok: false, error: 'not_found' });
    expect((await ok(call('list_schedule_entries', {}))).entries).toEqual([]);
  });

  it('an entry made again with a deleted one’s id continues its versions, so an edit from the old read is refused (#64)', async () => {
    const { org, call, lobby, breakfast, lunch } = await setup('sch-tombstone');
    const made = entryOf(await ok(call('save_schedule_entry', { playlistId: breakfast, target: 'screen', screenId: lobby })));
    const read = entryOf(await ok(call('save_schedule_entry', { scheduleEntryId: made.id, from: '06:00', ifVersion: 1 })));
    await ok(call('delete', { type: 'schedule_entry', id: made.id }));
    const again = await org.scheduleEntries.insert({ id: made.id, playlistId: breakfast, target: 'screen', screenId: lobby });
    expect(again.rowVersion).toBe(read.version + 1);

    expect(await call('save_schedule_entry', { scheduleEntryId: made.id, playlistId: lunch, ifVersion: read.version })).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { id: made.id, version: read.version + 1 },
    });
    expect(await org.scheduleEntries.get(made.id)).toEqual(again);
  });

  it('after a publish each screen plays, hour by hour, the entry that applies: highest priority, then most specific, else the default', async () => {
    const { call, publish, playingAt, hall, front, main, breakfast, lunch, flash } = await setup('sch-publish');
    const made = (input: Record<string, unknown>) => ok(call('save_schedule_entry', input)).then(entryOf);
    const entries = [
      await made({ playlistId: breakfast, target: 'group', groupId: front, days: [1, 2, 3, 4, 5], from: '06:00', to: '10:00' }),
      await made({ playlistId: lunch, target: 'screen', screenId: hall, from: '11:00', to: '14:00' }),
      await made({ playlistId: flash, target: 'org', days: [6] }),
      await made({ playlistId: flash, target: 'org', priority: 5, days: [0], from: '12:00', to: '13:00' }),
    ];
    // Drafts: nothing changes on screen until they are published.
    expect(await playingAt(at('2026-11-17T07:00'))).toEqual({ lobby: main, hall: main });
    await publish(...entries);

    // Tuesday: the group's breakfast in the morning, Hall's own lunch at midday, the default after.
    expect(await playingAt(at('2026-11-17T07:00'))).toEqual({ lobby: breakfast, hall: main });
    expect(await playingAt(at('2026-11-17T12:00'))).toEqual({ lobby: main, hall: lunch });
    expect(await playingAt(at('2026-11-17T16:00'))).toEqual({ lobby: main, hall: main });
    // Saturday: every screen's Flash, but Hall's own entry wins the tie at midday.
    expect(await playingAt(at('2026-11-21T09:00'))).toEqual({ lobby: flash, hall: flash });
    expect(await playingAt(at('2026-11-21T12:00'))).toEqual({ lobby: flash, hall: lunch });
    // Sunday noon: priority 5 beats Hall's own entry.
    expect(await playingAt(at('2026-11-22T12:30'))).toEqual({ lobby: flash, hall: flash });
    expect(await playingAt(at('2026-11-22T13:30'))).toEqual({ lobby: main, hall: lunch });
  });

  it('a takeover plays above every entry from its start to its end, lasts at most a day, and can be ended early', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { call, publish, playingAt, hall, main, lunch, flash } = await setup('sch-takeover');
    const atHall = entryOf(await ok(call('save_schedule_entry', { playlistId: lunch, target: 'screen', screenId: hall, from: '11:00', to: '14:00' })));
    const takeover = await ok(call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T14:00:00Z', idempotencyKey: 'takeover-1' }));
    expect(takeover.entry).toMatchObject({
      playlistId: flash,
      target: 'org',
      takeover: true,
      priority: 100,
      startsAt: '2026-11-17T12:00:00.000Z',
      endsAt: '2026-11-17T14:00:00.000Z',
      from: null,
      days: null,
    });
    await publish(atHall, entryOf(takeover));
    expect(await playingAt(at('2026-11-17T11:59'))).toEqual({ lobby: main, hall: lunch });
    expect(await playingAt(at('2026-11-17T12:00'))).toEqual({ lobby: flash, hall: flash });
    expect(await playingAt(at('2026-11-17T13:59'))).toEqual({ lobby: flash, hall: flash });
    expect(await playingAt(at('2026-11-17T14:00'))).toEqual({ lobby: main, hall: main });

    // Ended early: from the next publish it is over at its new end.
    const ended = entryOf(await ok(call('save_schedule_entry', { scheduleEntryId: entryOf(takeover).id, endsAt: '2026-11-17T12:30:00Z', ifVersion: 1 })));
    await publish(ended);
    expect(await playingAt(at('2026-11-17T12:31'))).toEqual({ lobby: main, hall: lunch });

    const start = (over: Record<string, unknown>) => call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T14:00:00Z', ...over });
    expect(await start({ endsAt: '2026-11-17T11:00:00Z' })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await start({ endsAt: '2026-11-18T12:00:01Z' })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await start({ startsAt: '2026-11-17T15:00:00Z' })).toMatchObject({ ok: false, error: 'invalid_input' });
    expect(await start({ startsAt: '2026-11-17T13:00:00Z', endsAt: '2026-11-18T13:00:00Z' })).toMatchObject({ ok: true });
    expect(await call('save_schedule_entry', { scheduleEntryId: entryOf(takeover).id, from: '06:00', ifVersion: 2 })).toMatchObject({
      ok: false,
      error: 'invalid_input',
    });
  });

  it('of two takeovers on the same screens the newer wins, whatever their ids, and the older is back when it ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { call, publish, playingAt, main, flash, lunch } = await setup('sch-two-takeovers');
    const first = entryOf(await ok(call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T14:00:00Z', idempotencyKey: 'takeover-a' })));
    await publish(first);
    // Ten minutes later, a correction until 13:00.
    vi.setSystemTime(at('2026-11-17T12:10'));
    const second = entryOf(
      await ok(call('start_takeover', { playlistId: lunch, target: 'org', endsAt: '2026-11-17T13:00:00Z', idempotencyKey: 'takeover-b' })),
    );
    await publish(second);
    expect(await playingAt(at('2026-11-17T12:30'))).toEqual({ lobby: lunch, hall: lunch });
    expect(await playingAt(at('2026-11-17T13:30'))).toEqual({ lobby: flash, hall: flash });
    expect(await playingAt(at('2026-11-17T14:00'))).toEqual({ lobby: main, hall: main });
  });

  it('a takeover that has ended leaves every manifest with its playlist, goes at the next publish, and no longer holds its playlist', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, publish, lobby, flash } = await setup('sch-ended');
    const takeover = entryOf(
      await ok(call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T13:00:00Z', idempotencyKey: 'takeover-1' })),
    );
    await publish(takeover);
    const manifest = async () => {
      const id = (await org.screens.get(lobby))!.desiredManifestId!;
      return (await (await env.BLOBS.get(manifestKey(org.orgId, lobby, id)))!.json()) as ScreenManifest;
    };
    expect(Object.keys((await manifest()).playlists)).toContain(flash);
    expect(await call('delete', { type: 'playlist', id: flash })).toMatchObject({ ok: false, error: 'conflict' });

    // Ten days later, a publish that pins nothing.
    vi.setSystemTime(at('2026-11-27T12:00'));
    expect(await ok(call('publish', { drafts: [] }))).toMatchObject({ removed: [{ kind: 'schedule_entry', id: takeover.id }] });
    const after = await manifest();
    expect(after.schedule).toEqual([]);
    expect(Object.keys(after.playlists)).not.toContain(flash);
    expect((await ok(call('list_schedule_entries', {}))).entries).toEqual([]);
    expect(await ok(call('delete', { type: 'playlist', id: flash }))).toEqual({ deleted: flash, version: null });
  });

  it('a playlist whose takeover has ended can be deleted before any publish, the takeover with it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, publish, flash } = await setup('sch-ended-playlist');
    const takeover = entryOf(
      await ok(call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T13:00:00Z', idempotencyKey: 'takeover-1' })),
    );
    await publish(takeover);
    vi.setSystemTime(at('2026-11-17T13:00'));
    expect(await ok(call('delete', { type: 'playlist', id: flash }))).toEqual({ deleted: flash, version: null });
    expect(await org.scheduleEntries.get(takeover.id)).toBeUndefined();
  });

  it('a group whose takeover has ended can be deleted before any publish, the takeover with it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, publish, front, flash } = await setup('sch-ended-group');
    const takeover = entryOf(
      await ok(call('start_takeover', { playlistId: flash, target: 'group', groupId: front, endsAt: '2026-11-17T13:00:00Z', idempotencyKey: 'takeover-1' })),
    );
    await publish(takeover);
    expect(await call('delete_group', { groupId: front })).toMatchObject({ ok: false, error: 'conflict' });
    vi.setSystemTime(at('2026-11-17T13:00'));
    expect(await ok(call('delete_group', { groupId: front }))).toEqual({ deleted: front });
    expect(await org.scheduleEntries.get(takeover.id)).toBeUndefined();
  });

  it('takeover end deletes a takeover and publishes that alone, in one call', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { call, publish, playingAt, hall, main, flash, lunch } = await setup('sch-end');
    const takeover = entryOf(
      await ok(call('start_takeover', { playlistId: flash, target: 'org', endsAt: '2026-11-17T14:00:00Z', idempotencyKey: 'takeover-1' })),
    );
    await publish(takeover);
    // A draft someone else is working on: ending the takeover does not publish it.
    await ok(call('save_schedule_entry', { playlistId: lunch, target: 'screen', screenId: hall, idempotencyKey: 'lunch-hall' }));
    expect(await ok(call('takeover', { action: 'end', scheduleEntryId: takeover.id }))).toMatchObject({
      publish: { screens: 2 },
      promoted: [],
      removed: [{ kind: 'schedule_entry', id: takeover.id }],
    });
    expect(await playingAt(at('2026-11-17T12:30'))).toEqual({ lobby: main, hall: main });
    expect(await call('takeover', { action: 'end', scheduleEntryId: takeover.id })).toMatchObject({ ok: false, error: 'not_found' });
  });

  it('takeover publish makes a takeover and publishes it in one batch, whole or not at all: one it cannot publish leaves no draft (#351)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, playingAt, flash, still } = await setup('sch-publish-takeover');
    const out = await ok(call('takeover', { action: 'publish', playlistId: flash, target: 'org', endsAt: '2026-11-17T14:00:00Z' }));
    expect(out).toMatchObject({ publish: { screens: 2 }, entry: { takeover: true, live: expect.anything() } });
    expect(await playingAt(at('2026-11-17T12:30'))).toMatchObject({ lobby: flash, hall: flash });

    // A playlist never published, not given to publish with it: refused, and no takeover is left as a draft.
    const fresh = await org.playlists.insert({ name: 'Storm', transitionJson: JSON.stringify({ type: 'cut' }) });
    await org.playlists.setItems(fresh.id, [still]);
    const entries = (await org.scheduleEntries.list()).length;
    const revision = (await org.publishes.history({ limit: 1 }))[0]?.revision;
    expect(await call('takeover', { action: 'publish', playlistId: fresh.id, target: 'org', endsAt: '2026-11-17T14:00:00Z' })).toMatchObject({
      ok: false,
      error: 'conflict',
      message: expect.stringContaining('the takeover cannot be published'),
    });
    expect(await org.scheduleEntries.list()).toHaveLength(entries);
    expect((await org.publishes.history({ limit: 1 }))[0]?.revision).toBe(revision);
    // Given with it, at its version: both go live in the one call. Starting later, it wins over the first.
    const row = (await org.playlists.get(fresh.id))!;
    const later = { startsAt: '2026-11-17T12:05:00Z', endsAt: '2026-11-17T14:00:00Z' };
    expect(
      await ok(
        call('takeover', {
          action: 'publish',
          playlistId: fresh.id,
          target: 'org',
          ...later,
          with: [{ kind: 'playlist', id: fresh.id, version: row.rowVersion }],
        }),
      ),
    ).toMatchObject({ promoted: expect.arrayContaining([{ kind: 'playlist', id: fresh.id }]) });
    expect(await playingAt(at('2026-11-17T12:30'))).toMatchObject({ lobby: fresh.id, hall: fresh.id });
  });

  it('a published entry deleted waits for a publish that applies it: one of everything, or one that pins it; never one that pins something else', async () => {
    const { org, call, publish, playingAt, lobby, hall, main, breakfast, lunch } = await setup('sch-delete');
    const atLobby = entryOf(await ok(call('save_schedule_entry', { playlistId: breakfast, target: 'screen', screenId: lobby })));
    const atHall = entryOf(await ok(call('save_schedule_entry', { playlistId: lunch, target: 'screen', screenId: hall })));
    await publish(atLobby, atHall);
    const noon = at('2026-11-17T12:00');
    expect(await playingAt(noon)).toEqual({ lobby: breakfast, hall: lunch });

    // Only someone who may publish deletes what screens play.
    await org.commit((await org.settings.stage.set({ editorsPublish: false })).writes);
    expect(await call('delete', { type: 'schedule_entry', id: atLobby.id })).toMatchObject({ ok: false, error: 'forbidden' });
    await org.commit((await org.settings.stage.set({ editorsPublish: true })).writes);

    const deletion = await ok(call('delete', { type: 'schedule_entry', id: atLobby.id }));
    expect(deletion).toEqual({ deleted: atLobby.id, version: atLobby.version + 1 });
    expect((await ok(call('list_schedule_entries', {}))).entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: atLobby.id, deleted: true, live: expect.objectContaining({ playlistId: breakfast }) })]),
    );
    // A publish that pins something else leaves it on screens.
    const edited = entryOf(await ok(call('save_schedule_entry', { scheduleEntryId: atHall.id, playlistId: main, ifVersion: atHall.version })));
    expect(await ok(call('publish', { drafts: [{ kind: 'schedule_entry', id: atHall.id, version: edited.version }] }))).toMatchObject({ removed: [] });
    expect(await playingAt(noon)).toEqual({ lobby: breakfast, hall: main });
    // Pinned, it goes; so would a publish of everything.
    expect(await ok(call('publish', { drafts: [{ kind: 'schedule_entry', id: atLobby.id, version: deletion.version }] }))).toMatchObject({
      removed: [{ kind: 'schedule_entry', id: atLobby.id }],
      screens: expect.arrayContaining([{ screenId: lobby, outcome: 'updated', problems: [] }]),
    });
    expect(await playingAt(noon)).toEqual({ lobby: main, hall: main });
    expect(await org.scheduleEntries.get(atLobby.id)).toBeUndefined();

    const again = entryOf(await ok(call('save_schedule_entry', { playlistId: lunch, target: 'org' })));
    await publish(again);
    await ok(call('delete', { type: 'schedule_entry', id: again.id }));
    expect(await ok(call('publish', {}))).toMatchObject({ removed: [{ kind: 'schedule_entry', id: again.id }] });
  });

  it('holds the right to delete what screens play to its batch: an editor whose editors stop publishing meanwhile is refused (review of #419)', async () => {
    const { org, call, publish, lunch } = await setup('sch-delete-race');
    const entry = entryOf(await ok(call('save_schedule_entry', { playlistId: lunch, target: 'org' })));
    await publish(entry);
    // The editor a member, whose right the batch reads as it runs.
    const now = new Date(0).toISOString();
    const userId = `${org.orgId}-editor-user`;
    await env.DB.batch([
      env.DB.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)').bind(
        userId,
        'Ed',
        `${userId}@signforge.test`,
        now,
        now,
      ),
      env.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, 'editor', ?)").bind(
        `${userId}-m`,
        org.orgId,
        userId,
        now,
      ),
    ]);
    const raced = racing({ ...memberOf(org, 'editor'), member: userId }, async () =>
      org.commit((await org.settings.stage.set({ editorsPublish: false })).writes),
    );
    expect(await dispatch(registry, 'delete', { type: 'schedule_entry', id: entry.id }, raced)).toMatchObject({
      ok: false,
      error: 'forbidden',
      message: 'Only owners publish in this organization',
    });
    expect((await org.scheduleEntries.get(entry.id))?.deletedAt).toBeNull();
  });
});

describe('a full tie goes to the entry added later (#811)', () => {
  // The repository's insert is the one save_schedule_entry stages, with the id chosen here so both id orders are tried.
  it.each([
    ['sch-tie-1', 'sch_tie_a', 'sch_tie_b'],
    ['sch-tie-2', 'sch_tie_b', 'sch_tie_a'],
  ])('%s: A (%s) then B (%s), published together; an edit of A keeps its place', async (orgId, a, b) => {
    const { org, call, playingAt, lobby, hall, breakfast, lunch } = await setup(orgId);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T08:00'));
    await org.scheduleEntries.insert({ id: a, playlistId: breakfast, target: 'org', priority: 1 });
    vi.setSystemTime(at('2026-11-17T08:01'));
    await org.scheduleEntries.insert({ id: b, playlistId: lunch, target: 'org', priority: 1 });
    await ok(call('publish', {}));
    const manifest = async (screenId: string) => {
      const id = (await org.screens.get(screenId))!.desiredManifestId!;
      return (await (await env.BLOBS.get(manifestKey(orgId, screenId, id)))!.json()) as ScreenManifest;
    };
    for (const screen of [lobby, hall]) expect((await manifest(screen)).schedule.map((e) => e.id)).toEqual([a, b]);
    expect(await playingAt(at('2026-11-17T12:00'))).toEqual({ lobby: lunch, hall: lunch });
    const { entries } = await ok(call('list_schedule_entries', {}));
    expect((entries as Entry[]).map((e) => e.id)).toEqual([a, b]);

    vi.setSystemTime(at('2026-11-17T08:02'));
    const first = (entries as Entry[])[0]!;
    await ok(call('save_schedule_entry', { scheduleEntryId: a, ifVersion: first.version, days: [0, 1, 2, 3, 4, 5, 6] }));
    await ok(call('publish', {}));
    expect((await manifest(lobby)).schedule.map((e) => e.id)).toEqual([a, b]);
    expect(await playingAt(at('2026-11-17T12:00'))).toEqual({ lobby: lunch, hall: lunch });
  });
});

/**
 * `caller` whose org runs `before` once, the first time `repo`'s `method` (its `stage`'s, with `staged`) is called: a
 * change landing at that point of a call, between two of its reads, whatever the machine's speed.
 */
function beforeFirst(caller: Caller, repo: 'scheduleEntries', method: string, before: () => Promise<unknown>, staged = false): Caller {
  const org = caller.org as OrgScope;
  const rows = org[repo];
  const target: Record<string, unknown> = staged ? rows.stage : rows;
  let done = false;
  const hooked = new Proxy(target, {
    get: (t, k) => {
      const real = Reflect.get(t, k);
      if (k !== method || typeof real !== 'function') return real;
      return async (...args: unknown[]) => {
        if (!done) {
          done = true;
          await before();
        }
        return Reflect.apply(real, t, args);
      };
    },
  });
  const repoOf = staged ? new Proxy(rows, { get: (t, k) => (k === 'stage' ? hooked : Reflect.get(t, k)) }) : hooked;
  return { ...caller, org: new Proxy(org, { get: (t, k) => (k === repo ? repoOf : Reflect.get(t, k)) }) };
}

describe("a takeover's or a delete's card, held to the commit (#408)", () => {
  afterEach(() => vi.useRealTimers());
  const start = (flash: string, more: Record<string, unknown> = {}) => ({
    action: 'publish',
    playlistId: flash,
    target: 'org',
    endsAt: '2026-11-17T14:00:00Z',
    ...more,
  });
  const takeovers = async (org: Awaited<ReturnType<typeof setup>>['org']) => (await org.scheduleEntries.list()).filter((e) => e.endsAt !== null);

  it('ends a takeover only at the version shown: one changed just before the batch is refused and left as it is', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, flash } = await setup('card-end');
    const made = entryOf(await ok(call('takeover', start(flash))));
    const raced = racing(memberOf(org, 'editor'), () =>
      ok(call('save_schedule_entry', { scheduleEntryId: made.id, endsAt: '2026-11-17T13:00:00Z', ifVersion: made.version })),
    );
    expect(await dispatch(registry, 'takeover', { action: 'end', scheduleEntryId: made.id, ifVersion: made.version }, raced)).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { id: made.id },
    });
    expect(await org.scheduleEntries.get(made.id)).toMatchObject({ deletedAt: null });
  });

  it("holds an end to the version shown between the tool's read and the publish's (review of #553)", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, flash } = await setup('card-end-window');
    const made = entryOf(await ok(call('takeover', start(flash))));
    // Edited after the tool read the takeover and before the publish reads the org's entries.
    const edited = beforeFirst(memberOf(org, 'editor'), 'scheduleEntries', 'list', () =>
      ok(call('save_schedule_entry', { scheduleEntryId: made.id, endsAt: '2026-11-17T13:00:00Z', ifVersion: made.version })),
    );
    expect(await dispatch(registry, 'takeover', { action: 'end', scheduleEntryId: made.id, ifVersion: made.version }, edited)).toMatchObject({
      ok: false,
      error: 'conflict',
      message: 'the takeover of Flash has changed since it was read',
    });
    expect(await org.scheduleEntries.get(made.id)).toMatchObject({ deletedAt: null });
  });

  it('checks what a takeover plays on the read its publish uses: a publish between the check and the batch refuses it (review of #553)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, flash, still } = await setup('card-plays-window');
    const playlist = (await org.playlists.get(flash))!;
    const spot = (await org.spots.get(still))!;
    const plays = { playlist: playlist.publishedVersion, spots: { [still]: spot.publishedVersion } };
    // Published after the tool checked what it plays and before the takeover is staged.
    const republished = beforeFirst(
      memberOf(org, 'editor'),
      'scheduleEntries',
      'insert',
      async () => {
        await ok(call('save_spot', { spotId: still, durationMs: 7000, ifVersion: spot.rowVersion }));
        await ok(call('publish', {}));
      },
      true,
    );
    expect(await dispatch(registry, 'takeover', start(flash, { ifPlays: plays }), republished)).toMatchObject({
      ok: false,
      error: 'conflict',
      message: 'Flash, or a spot of it, was published again since it was shown',
    });
    expect((await org.scheduleEntries.list()).filter((e) => e.endsAt !== null)).toEqual([]);
  });

  it('deletes a playlist only at the version shown: one renamed just before the batch is refused and kept', async () => {
    const { org, call, breakfast } = await setup('card-delete');
    const row = (await org.playlists.get(breakfast))!;
    const raced = racing(memberOf(org, 'editor'), () => ok(call('save_playlist', { playlistId: breakfast, name: 'Brunch', ifVersion: row.rowVersion })));
    expect(await dispatch(registry, 'delete', { type: 'playlist', id: breakfast, ifVersion: row.rowVersion }, raced)).toMatchObject({
      ok: false,
      error: 'conflict',
      message: 'the playlist Brunch has changed since it was read',
    });
    expect(await org.playlists.get(breakfast)).toMatchObject({ name: 'Brunch' });
    // A takeover of a playlist deleted since its card says so, not that it was published again.
    await ok(call('delete', { type: 'playlist', id: breakfast }));
    expect(await call('takeover', start(breakfast, { ifPlays: { playlist: 1, spots: {} } }))).toMatchObject({
      ok: false,
      error: 'conflict',
      message: 'its playlist was deleted since it was shown',
    });
  });

  it('takes over only the screens shown: a member or a screen added just before the batch refuses it, making nothing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, flash, front, lobby, hall } = await setup('card-reach');
    const joined = racing(memberOf(org, 'editor'), () => org.screenGroups.setMembers(front, [lobby, hall]));
    expect(await dispatch(registry, 'takeover', start(flash, { target: 'group', groupId: front, ifReach: [lobby] }), joined)).toMatchObject({
      ok: false,
      error: 'conflict',
      details: { screens: [hall, lobby].sort() },
    });
    const added = racing(memberOf(org, 'editor'), () => org.screens.insert({ name: 'Annex', timezone: 'Europe/London', orientation: 'landscape' }));
    expect(await dispatch(registry, 'takeover', start(flash, { ifReach: [lobby, hall] }), added)).toMatchObject({ ok: false, error: 'conflict' });
    expect(await takeovers(org)).toEqual([]);
  });

  it('takes over with what it plays as shown: a spot published again just before the batch refuses it, and as shown it runs', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at('2026-11-17T12:00'));
    const { org, call, flash, still, lobby, hall } = await setup('card-plays');
    const playlist = (await org.playlists.get(flash))!;
    const spot = (await org.spots.get(still))!;
    const plays = { playlist: playlist.publishedVersion, spots: { [still]: spot.publishedVersion } };
    const republished = racing(memberOf(org, 'editor'), async () => {
      await ok(call('save_spot', { spotId: still, durationMs: 6000, ifVersion: spot.rowVersion }));
      await ok(call('publish', {}));
    });
    expect(await dispatch(registry, 'takeover', start(flash, { ifPlays: plays }), republished)).toMatchObject({
      ok: false,
      error: 'conflict',
      message: expect.stringContaining('published again'),
    });
    expect(await takeovers(org)).toEqual([]);
    const now = { playlist: playlist.publishedVersion, spots: { [still]: (await org.spots.get(still))!.publishedVersion } };
    await ok(call('takeover', start(flash, { ifReach: [lobby, hall], ifPlays: now })));
    expect(await takeovers(org)).toHaveLength(1);
  });
});
