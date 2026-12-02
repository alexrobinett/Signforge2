/**
 * A Google Sheets link as a CSV source reads it, with no Google account (#85, step 1). Google does
 * not document these URLs (its Publish to web help, support.google.com/docs/answer/183965, names
 * only the dialog); the forms here are what the dialog and the address bar give, checked against
 * live sheets on 2026-12-02:
 *
 * - Publish to web: `/spreadsheets/d/e/<published id>/pubhtml` or `/pub?gid=<tab>&single=true&output=csv`.
 *   Read as `/pub?gid=<tab>&single=true&output=csv`; without a tab, `/pub?output=csv`, the first.
 * - A sheet's own link, shared so anyone with the link can view it: `/spreadsheets/d/<id>/edit#gid=<tab>`.
 *   Read as `/export?format=csv&gid=<tab>`.
 *
 * Either answers with a 307 to googleusercontent.com, which serves the CSV. A sheet nobody published
 * or shared by link answers 401, one whose publishing stopped 410, and an unknown one 404.
 */

const SHEET_PATH = /^\/spreadsheets(?:\/u\/\d+)?\/d\/(e\/)?([\w-]+)(?:\/(edit|view|htmlview|pubhtml|pub|export|copy)?)?\/?$/;

/** The CSV URL of the tab a Google Sheets link names; undefined for any other URL, a sheet's gviz query included. */
export function sheetCsvUrl(link: string): string | undefined {
  if (!URL.canParse(link)) return undefined;
  const url = new URL(link);
  const path = url.hostname.toLowerCase() === 'docs.google.com' ? SHEET_PATH.exec(url.pathname) : null;
  if (!path) return undefined;
  const [, published, id] = path;
  // The address bar carries the open tab after the hash (`#gid=12`); the Publish dialog's link, in the query.
  const gid = [url.searchParams.get('gid'), new URLSearchParams(url.hash.slice(1)).get('gid')].find((g) => g !== null && /^\d+$/.test(g));
  const base = `https://docs.google.com/spreadsheets/d/${published ?? ''}${id}`;
  if (published) return `${base}/pub?${gid === undefined ? '' : `gid=${gid}&single=true&`}output=csv`;
  return `${base}/export?format=csv${gid === undefined ? '' : `&gid=${gid}`}`;
}

/** Google's answers to a sheet it will not share without an account: not shared, refused, unknown, publishing stopped. */
const NOT_SHARED = new Set([401, 403, 404, 410]);

/** Whether `status` is Google refusing `url`, a sheet's CSV URL: the sheet is not published, or not shared by link. */
export const sheetNotPublished = (url: string, status: number | undefined) =>
  status !== undefined && NOT_SHARED.has(status) && sheetCsvUrl(url) !== undefined;
