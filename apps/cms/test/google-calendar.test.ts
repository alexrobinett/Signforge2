import { describe, expect, it } from 'vitest';
import { eventsOf, longestTitle, overSourceCap, readWords } from '~/lib/google-calendar';
import { hasAddress, kindOf, kindWord, providerName } from '~/lib/integrations';

describe("Google Calendar's setup (#87)", () => {
  it('says before Finish how many sources still fit, when the picked calendars do not', () => {
    expect(overSourceCap(3, 7)).toBeUndefined();
    expect(overSourceCap(3, 8)).toBe(
      'An organization has at most 10 data sources. There is room for 2 more sources: pick fewer calendars, or delete a source in Integrations.',
    );
    expect(overSourceCap(2, 9)).toContain('room for 1 more source:');
    expect(overSourceCap(1, 10)).toContain('There is no room for another source:');
  });

  it('says what a test read kept and skipped', () => {
    expect(readWords({ counts: { read: 7, shown: 6, private: 1, skipped: 1 } })).toBe(
      '7 events, 1 private shown as Booked, 1 declined or cancelled skipped, 6 shown.',
    );
    expect(readWords({ counts: { read: 1, shown: 1, private: 0, skipped: 0 } })).toBe('1 event, 1 shown.');
    expect(readWords({ counts: { read: 0, shown: 0, private: 0, skipped: 0 } })).toBe('No events in this time.');
  });

  it("reads a test's events, and the longest title by what a reader counts as characters", () => {
    const events = eventsOf({
      data: {
        events: [
          { title: 'Standup', start: '2026-12-02T10:00:00-05:00', allDay: false },
          { title: '🎉🎉🎉🎉🎉', start: '2026-12-02', allDay: true },
          { start: 'no title' },
        ],
      },
    });
    expect(events).toEqual([
      { title: 'Standup', start: '2026-12-02T10:00:00-05:00', allDay: false },
      { title: '🎉🎉🎉🎉🎉', start: '2026-12-02', allDay: true },
    ]);
    expect(longestTitle(events)).toBe('Standup');
    expect(longestTitle([])).toBeUndefined();
    expect(eventsOf({ data: null })).toEqual([]);
  });

  it('names the provider, and groups a calendar read through an account with the accounts, with no address to fix', () => {
    expect(providerName('google-calendar')).toBe('Google Calendar');
    expect(providerName('square')).toBe('Square');
    const room = { format: 'ical' as const, connectionId: 'con_1' };
    expect(kindOf(room)).toBe('provider');
    expect(kindWord(room)).toBe('Account');
    expect(hasAddress(room)).toBe(false);
    expect(kindOf({ format: 'ical', connectionId: null })).toBe('ical');
    expect(hasAddress({ format: 'ical', connectionId: null })).toBe(true);
  });
});
