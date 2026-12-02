/**
 * A Google Sheets link as a CSV source reads it, with no Google account (#85, step 1). Google does
 * not document these URLs (its Publish to web help, support.google.com/docs/answer/183965, names
 * only the dialog); the forms here are what the dialog and the address bar give, checked against
 * live sheets on 2026-12-02:
 *
 * - Publish to web: `/spreadsheets/d/e/<published id>/pubhtml` or `/pub?gid=<tab>&single=true&output=csv`.
 *   Read as `/pub?gid=<tab>&single=true&output=csv`; without a tab, `/pub?output=csv`, the first.
 * - The dialog's older links carry the sheet's own id: `/spreadsheets/d/<id>/pubhtml` or `/pub?output=csv`.
 *   Read as its `/pub?…output=csv`, as above, not `/export`: publishing it never shared it by link.
 * - A sheet's own link, shared so anyone with the link can view it: `/spreadsheets/d/<id>/edit#gid=<tab>`.
 *   Read as `/export?format=csv&gid=<tab>`, keeping an export link's `range`, which Google honours.
 *
 * Either answers with a 307 to googleusercontent.com, which serves the CSV. A sheet nobody published
 * or shared by link answers 401, one whose publishing stopped 410, and an unknown one 404. No 403 was
 * seen from Google for a sheet, and a 403 also stands for Cloudflare refusing the address, so it is
 * not read as one.
 */

const SHEET_PATH = /^\/spreadsheets(?:\/u\/\d+)?\/d\/(e\/)?([\w-]+)(?:\/(edit|view|htmlview|pubhtml|pub|export|copy)?)?\/?$/;

/** The CSV URL of the tab a Google Sheets link names; undefined for any other URL, a sheet's gviz query included. */
export function sheetCsvUrl(link: string): string | undefined {
  if (!URL.canParse(link)) return undefined;
  const url = new URL(link);
  const path = url.hostname.toLowerCase() === 'docs.google.com' ? SHEET_PATH.exec(url.pathname) : null;
  if (!path) return undefined;
  const [, published, id, action] = path;
  // The address bar carries the open tab after the hash (`#gid=12`); the Publish dialog's link, in the query.
  const gid = [url.searchParams.get('gid'), new URLSearchParams(url.hash.slice(1)).get('gid')].find((g): g is string => g !== null && /^\d+$/.test(g));
  const base = `https://docs.google.com/spreadsheets/d/${published ?? ''}${id}`;
  if (published || action === 'pub' || action === 'pubhtml')
    return `${base}/pub?${new URLSearchParams({ ...(gid === undefined ? {} : { gid, single: 'true' }), output: 'csv' })}`;
  const range = action === 'export' ? url.searchParams.get('range') : null;
  return `${base}/export?${new URLSearchParams({ format: 'csv', ...(gid === undefined ? {} : { gid }), ...(range ? { range } : {}) })}`;
}

/** Google's answers to a sheet it will not share without an account: not shared, unknown, publishing stopped. */
const NOT_SHARED = new Set([401, 404, 410]);

/** Whether a fetch of `url` failed as Google refusing a sheet's CSV URL: the sheet is not published, or not shared by link. */
export const sheetNotPublished = (url: string, failure: { code: string; status?: number }) =>
  failure.code === 'http-status' && failure.status !== undefined && NOT_SHARED.has(failure.status) && sheetCsvUrl(url) !== undefined;
