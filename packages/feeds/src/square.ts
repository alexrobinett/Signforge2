/**
 * A Square location's menu as a table (#89): what the Square connector reads (Square API 2026-11-18: a location,
 * the catalog's items with their variations and categories, and the location's inventory counts), converted to the
 * contract's `TableFeed`, so a Menu board's table mapping reads it as it reads a CSV file. One row per variation sold
 * at the location. `prices` gives each priced variation's price by its id, for a spot whose price follows one item
 * (`prices.<variation id>`).
 */
import type { TableFeed } from '@signforge/contract';
import { FeedError } from './errors';

export const SQUARE_COLUMNS = ['Name', 'Item', 'Variation', 'Description', 'Category', 'Price', 'Sold out', 'Variation id'] as const;

export interface SquareMenu extends TableFeed {
  prices: Record<string, string>;
}

/** What the connector read, each part as Square answered it: parsed here. */
export interface SquareRead {
  /** RetrieveLocation's `location`. */
  location: unknown;
  /** SearchCatalogObjects' `objects` (ITEM, variations nested), every page. */
  objects: unknown[];
  /** Its `related_objects` (the items' categories), every page. */
  related: unknown[];
  /** BatchRetrieveInventoryCounts' `counts` at the location, IN_STOCK, every page. */
  counts: unknown[];
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const obj = (v: unknown): Obj => (isObj(v) ? v : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string => (typeof v === 'string' ? v : '');
const malformed = (message: string) => new FeedError('malformed', message);

/** Whether a catalog object is sold at `location` (CatalogObject: present_at_all_locations, true when absent). */
function presentAt(o: Obj, location: string): boolean {
  if (o.is_deleted === true) return false;
  if (o.present_at_all_locations === false) return list(o.present_at_location_ids).includes(location);
  return !list(o.absent_at_location_ids).includes(location);
}

/** A price in the location's language: Money's amount is in the currency's smallest unit. */
function priceText(money: unknown, language: string): string {
  const { amount, currency } = obj(money);
  if (typeof amount !== 'number' || !Number.isInteger(amount) || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) return '';
  const format = new Intl.NumberFormat(language, { style: 'currency', currency });
  return format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}

export function squareMenu(read: SquareRead): SquareMenu {
  const location = obj(read.location);
  const at = text(location.id);
  if (!at) throw malformed('the location has no id');
  let language: string;
  try {
    [language = 'en'] = Intl.getCanonicalLocales(text(location.language_code).replace('_', '-') || 'en');
  } catch (e) {
    // biome-ignore lint/style/useErrorCause: the cause is passed, in the options argument.
    throw new FeedError('malformed', 'the location has a language that is not one', { cause: e });
  }
  const categories = new Map(
    read.related.flatMap((r) => {
      const o = obj(r);
      return o.type === 'CATEGORY' ? [[text(o.id), text(obj(o.category_data).name)] as const] : [];
    }),
  );
  const inStock = new Map<string, number>();
  for (const c of read.counts) {
    const count = obj(c);
    if (count.state !== 'IN_STOCK' || count.location_id !== at) continue;
    const id = text(count.catalog_object_id);
    inStock.set(id, (inStock.get(id) ?? 0) + Number(text(count.quantity) || 0));
  }

  const rows: (string | number)[][] = [];
  const prices: Record<string, string> = {};
  for (const o of read.objects.map(obj)) {
    const item = obj(o.item_data);
    if (o.type !== 'ITEM' || item.is_archived === true || !presentAt(o, at)) continue;
    const variations = list(item.variations)
      .map(obj)
      .filter((v) => v.type === 'ITEM_VARIATION' && presentAt(v, at));
    const category = categories.get(text(obj(item.reporting_category).id) || text(obj(list(item.categories)[0]).id)) ?? '';
    for (const v of variations) {
      const data = obj(v.item_variation_data);
      const override = obj(list(data.location_overrides).find((x) => obj(x).location_id === at));
      const variable = (override.pricing_type ?? data.pricing_type) === 'VARIABLE_PRICING';
      const price = variable ? '' : priceText(override.price_money ?? data.price_money, language);
      // Square marks a variation sold out at a location itself (`sold_out`); one that tracks stock is also out at none in stock.
      const tracks = (override.track_inventory ?? data.track_inventory) === true;
      const soldOut = override.sold_out === true || (tracks && (inStock.get(text(v.id)) ?? 0) <= 0);
      const name = variations.length > 1 ? `${text(item.name)} (${text(data.name)})` : text(item.name);
      rows.push([name, text(item.name), text(data.name), text(item.description_plaintext), category, price, soldOut ? 'yes' : 'no', text(v.id)]);
      if (price) prices[text(v.id)] = price;
    }
  }
  return { columns: [...SQUARE_COLUMNS], rows, prices };
}
