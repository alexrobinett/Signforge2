import { describe, expect, it } from 'vitest';
import { normaliseFeed, sheetCsvUrl, sheetNotPublished } from '../src/index';
// A real answer to a published tab's CSV link (pub?gid=…&single=true&output=csv), recorded 2026-12-02.
import published from './fixtures/google-sheet-published.csv?raw';

const PUB = 'https://docs.google.com/spreadsheets/d/e/2PACX-1vRKr_1kDne212LSVpRLgMAvQQtqItsktEXn-dgBDvCnjXCcoK_Uv4uHlIoZQ-5H_Wl9g-YBKO8cAhTO';
const ID = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';
const SHEET = `https://docs.google.com/spreadsheets/d/${ID}`;

describe('a Google Sheets link as a CSV URL', () => {
  it.each([
    [`${PUB}/pubhtml`, `${PUB}/pub?output=csv`],
    [`${PUB}/pubhtml?gid=1310204758&single=true`, `${PUB}/pub?gid=1310204758&single=true&output=csv`],
    [`${PUB}/pub?gid=1310204758&single=true&output=csv`, `${PUB}/pub?gid=1310204758&single=true&output=csv`],
    [`${PUB}/pub?output=tsv`, `${PUB}/pub?output=csv`],
    [`${SHEET}/edit?usp=sharing`, `${SHEET}/export?format=csv`],
    [`${SHEET}/edit?gid=42#gid=42`, `${SHEET}/export?format=csv&gid=42`],
    [`${SHEET}/edit#gid=7&range=A1`, `${SHEET}/export?format=csv&gid=7`],
    [`https://docs.google.com/spreadsheets/u/1/d/${ID}/view`, `${SHEET}/export?format=csv`],
    [`${SHEET}`, `${SHEET}/export?format=csv`],
    [`${SHEET}/export?format=xlsx&gid=3`, `${SHEET}/export?format=csv&gid=3`],
  ])('reads %s as %s', (link, csv) => {
    expect(sheetCsvUrl(link)).toBe(csv);
  });

  it('leaves every other URL as typed, a sheet’s gviz query and a tab that is not a number included', () => {
    for (const link of [
      'https://example.com/menu.csv',
      `${SHEET}/gviz/tq?tqx=out:csv&sheet=Menu`,
      'https://docs.google.com/document/d/abc/edit',
      `https://sheets.google.com.evil.example/spreadsheets/d/${ID}/edit`,
      'not a url',
    ])
      expect(sheetCsvUrl(link), link).toBeUndefined();
    expect(sheetCsvUrl(`${SHEET}/edit#gid=../x`)).toBe(`${SHEET}/export?format=csv`);
  });

  it('reads the recorded export as a table, its CRLF rows and all', () => {
    expect(normaliseFeed('csv', published)).toMatchObject({ columns: ['First name', 'State', 'Join date'], rows: { length: 7, 0: ['Ann', 'WI', '2/2/1990'] } });
  });

  it("names Google's refusals of a sheet's CSV URL, and only those", () => {
    for (const status of [401, 403, 404, 410]) expect(sheetNotPublished(`${PUB}/pub?output=csv`, status), String(status)).toBe(true);
    expect(sheetNotPublished(`${SHEET}/export?format=csv`, 500)).toBe(false);
    expect(sheetNotPublished('https://example.com/menu.csv', 401)).toBe(false);
    expect(sheetNotPublished(`${SHEET}/export?format=csv`, undefined)).toBe(false);
  });
});
