import { describe, expect, it } from 'vitest';
import { googleCalendarFeed } from '../src/index';

// Tuesday 17 November 2026, 09:00 in New York.
const now = new Date('2026-11-17T14:00:00Z');
const at = (dateTime: string) => ({ dateTime, timeZone: 'America/New_York' });
const event = (over: Record<string, unknown> = {}) => ({
  status: 'confirmed',
  summary: 'Vendor review: dairy',
  location: 'Room 4B',
  start: at('2026-11-17T10:30:00-05:00'),
  end: at('2026-11-17T11:15:00-05:00'),
  organizer: { displayName: 'Dev Patel' },
  ...over,
});

describe('a Google calendar as a CalendarFeed', () => {
  it('maps the title, times in their offset, place and organiser', () => {
    expect(googleCalendarFeed([event()], { now })).toEqual({
      feed: {
        events: [
          {
            title: 'Vendor review: dairy',
            start: '2026-11-17T10:30:00-05:00',
            end: '2026-11-17T11:15:00-05:00',
            allDay: false,
            location: 'Room 4B',
            organizer: 'Dev Patel',
          },
        ],
      },
      counts: { read: 1, shown: 1, private: 0, skipped: 0 },
    });
  });

  it('shows a private or confidential event as Booked, with no title, place or organiser', () => {
    const secret = { summary: 'Disciplinary meeting: J. Smith', location: 'HR office', organizer: { displayName: 'Head of HR' } };
    const { feed, counts } = googleCalendarFeed(
      [
        event({ ...secret, visibility: 'private' }),
        event({ ...secret, visibility: 'confidential', start: at('2026-11-17T12:00:00-05:00'), end: at('2026-11-17T13:00:00-05:00') }),
      ],
      { now },
    );
    expect(feed.events).toEqual([
      { title: 'Booked', start: '2026-11-17T10:30:00-05:00', end: '2026-11-17T11:15:00-05:00', allDay: false, location: '', organizer: '' },
      { title: 'Booked', start: '2026-11-17T12:00:00-05:00', end: '2026-11-17T13:00:00-05:00', allDay: false, location: '', organizer: '' },
    ]);
    expect(JSON.stringify(feed)).not.toMatch(/Smith|HR|Disciplinary/);
    expect(counts).toMatchObject({ shown: 2, private: 2 });
  });

  it('shows a title only for default and public visibility: one Google adds later is Booked', () => {
    const { feed } = googleCalendarFeed(
      [
        event({ summary: 'Default', visibility: 'default' }),
        event({ summary: 'Public', visibility: 'public' }),
        event({ summary: 'Absent' }),
        event({ summary: 'Some new visibility', visibility: 'secret' }),
        event({ summary: 'Not a string', visibility: 1 }),
      ],
      { now },
    );
    expect(feed.events.map((e) => e.title).sort()).toEqual(['Absent', 'Booked', 'Booked', 'Default', 'Public']);
  });

  it('skips cancelled events and those the calendar declined, but not those another attendee declined', () => {
    const { feed, counts } = googleCalendarFeed(
      [
        event({ status: 'cancelled', summary: 'Cancelled' }),
        event({ summary: 'Declined', attendees: [{ self: true, responseStatus: 'declined' }] }),
        event({ summary: 'Kept', attendees: [{ responseStatus: 'declined' }, { self: true, responseStatus: 'accepted' }] }),
      ],
      { now },
    );
    expect(feed.events.map((e) => e.title)).toEqual(['Kept']);
    expect(counts).toEqual({ read: 3, shown: 1, private: 0, skipped: 2 });
  });

  it('keeps events not over by now and starting within the horizon, soonest first, up to maxEvents', () => {
    const items = [
      event({ summary: 'Later', start: at('2026-11-19T09:00:00-05:00'), end: at('2026-11-19T10:00:00-05:00') }),
      event({ summary: 'Over', start: at('2026-11-17T08:00:00-05:00'), end: at('2026-11-17T09:00:00-05:00') }),
      event({ summary: 'Now', start: at('2026-11-17T08:30:00-05:00'), end: at('2026-11-17T09:30:00-05:00') }),
      event({ summary: 'Beyond', start: at('2026-11-20T09:00:00-05:00'), end: at('2026-11-20T10:00:00-05:00') }),
    ];
    expect(googleCalendarFeed(items, { now, horizonDays: 3 }).feed.events.map((e) => e.title)).toEqual(['Now', 'Later']);
    expect(googleCalendarFeed(items, { now, horizonDays: 3, maxEvents: 1 }).feed.events.map((e) => e.title)).toEqual(['Now']);
  });

  it('keeps all-day events as dates, their end exclusive, until the end date begins everywhere', () => {
    const holiday = event({ summary: 'Holiday', start: { date: '2026-11-17' }, end: { date: '2026-11-18' } });
    expect(googleCalendarFeed([holiday], { now }).feed.events).toEqual([
      { title: 'Holiday', start: '2026-11-17', end: '2026-11-18', allDay: true, location: 'Room 4B', organizer: 'Dev Patel' },
    ]);
    // Still the 17th somewhere until noon UTC on the 18th.
    expect(googleCalendarFeed([holiday], { now: new Date('2026-11-18T11:59:00Z') }).feed.events).toHaveLength(1);
    expect(googleCalendarFeed([holiday], { now: new Date('2026-11-18T12:00:00Z') }).feed.events).toEqual([]);
  });

  it('reads a date-time without an offset in its time zone, and UTC as +00:00', () => {
    const { events } = googleCalendarFeed(
      [
        event({
          summary: 'Zone',
          start: { dateTime: '2026-11-17T10:00:00', timeZone: 'Europe/London' },
          end: { dateTime: '2026-11-17T11:00:00', timeZone: 'Europe/London' },
        }),
        event({ summary: 'Utc', start: { dateTime: '2026-11-17T15:00:00Z' }, end: { dateTime: '2026-11-17T16:00:00Z' } }),
      ],
      { now: new Date('2026-11-17T09:00:00Z') },
    ).feed;
    expect(events.map((e) => [e.title, e.start, e.end])).toEqual([
      ['Zone', '2026-11-17T10:00:00+00:00', '2026-11-17T11:00:00+00:00'],
      ['Utc', '2026-11-17T15:00:00+00:00', '2026-11-17T16:00:00+00:00'],
    ]);
  });

  it("never shows an organiser's address, and names an untitled event", () => {
    const { events } = googleCalendarFeed([event({ summary: '  ', organizer: { displayName: 'dev＠example.com' } })], { now }).feed;
    expect(events[0]).toMatchObject({ title: 'Untitled', organizer: '' });
  });

  it('drops an event whose times cannot be read, keeping the rest', () => {
    const { events } = googleCalendarFeed([event({ start: { dateTime: 'soon' } }), 'not an event', event({ summary: 'Fine' })], { now }).feed;
    expect(events.map((e) => e.title)).toEqual(['Fine']);
  });
});
