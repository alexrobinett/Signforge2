import { type FieldDef, tableItems, validateTableFeed } from '@signforge/contract';
import { describe, expect, it } from 'vitest';
import { FeedError, squareMenu } from '../src/index';
// A café's catalog at two locations, in the shapes of Square API 2026-11-18's SearchCatalogObjects, RetrieveLocation and
// BatchRetrieveInventoryCounts answers.
import cafe from './fixtures/square-cafe.json';

// Menu board 1.7.0's items field (templates/menu-board/template.json), which this package may not import; the API's
// square.test.ts reads the real template end to end.
const items: Extract<FieldDef, { type: 'list' }> = {
  type: 'list',
  label: 'Items',
  maxItems: 12,
  item: {
    name: { type: 'text', label: 'Name', maxLength: 36, cut: true },
    description: { type: 'text', label: 'Description', default: '', maxLength: 70, cut: true },
    price: { type: 'text', label: 'Price', maxLength: 10 },
    tag: { type: 'select', label: 'Tag', options: ['', 'New', 'Popular', 'Vegan', 'Spicy', 'Limited'], default: '' },
    soldOut: { type: 'boolean', label: 'Sold out', default: false },
  },
};
const mapping = { columns: { name: 'Name', description: 'Description', price: 'Price', soldOut: 'Sold out' } };

describe('a Square location as a table (#89)', () => {
  it("has a row per variation sold at the location, its price there and whether it is sold out, and each variation's price by id", () => {
    const menu = squareMenu(cafe);
    expect(validateTableFeed(menu)).toEqual([]);
    expect(menu).toEqual({
      columns: ['Name', 'Item', 'Variation', 'Description', 'Category', 'Price', 'Sold out', 'Variation id'],
      rows: [
        ['Latte (12 oz)', 'Latte', '12 oz', 'Double shot, steamed milk', 'Coffee', '$4.50', 'no', 'LATTE-12'],
        // The location's own price.
        ['Latte (16 oz)', 'Latte', '16 oz', 'Double shot, steamed milk', 'Coffee', '$4.95', 'no', 'LATTE-16'],
        // Tracked, twelve in stock.
        ['Croissant', 'Croissant', 'Regular', 'Butter, laminated daily', 'Bakery', '$3.25', 'no', 'CROISSANT-R'],
        // Marked sold out at this location in Square.
        ['Blueberry muffin', 'Blueberry muffin', 'Regular', '', 'Bakery', '$3.75', 'yes', 'MUFFIN-R'],
        // Tracked, none in stock here (eight uptown).
        ['Scone', 'Scone', 'Regular', '', 'Bakery', '$3.50', 'yes', 'SCONE-R'],
        // Priced at the till.
        ['Catering tray', 'Catering tray', 'Regular', '', 'Bakery', '', 'no', 'CATERING-R'],
      ],
      prices: { 'LATTE-12': '$4.50', 'LATTE-16': '$4.95', 'CROISSANT-R': '$3.25', 'MUFFIN-R': '$3.75', 'SCONE-R': '$3.50' },
    });
  });

  it("fills Menu board's items through its table mapping, unchanged: a category, sold-out items flagged, a till-priced one left out", () => {
    const { items: drawn, problems } = tableItems(items, { ...mapping, filter: { column: 'Category', equals: 'bakery' } }, squareMenu(cafe), 'en-US');
    expect(drawn).toEqual([
      { name: 'Croissant', description: 'Butter, laminated daily', price: '$3.25', tag: '', soldOut: false },
      { name: 'Blueberry muffin', description: '', price: '$3.75', tag: '', soldOut: true },
      { name: 'Scone', description: '', price: '$3.50', tag: '', soldOut: true },
    ]);
    expect(problems).toHaveLength(1);
  });

  it("writes a price in the location's language and currency, in its smallest unit", () => {
    const priced = (language_code: string, amount: number, currency: string) =>
      squareMenu({
        ...cafe,
        location: { ...cafe.location, language_code },
        objects: [
          {
            type: 'ITEM',
            id: 'X',
            item_data: { name: 'X', variations: [{ type: 'ITEM_VARIATION', id: 'X-R', item_variation_data: { price_money: { amount, currency } } }] },
          },
        ],
      }).rows[0]?.[5];
    // Spaces and symbols are ICU's, which differ by version.
    const intl = (language: string, currency: string, n: number) => new Intl.NumberFormat(language, { style: 'currency', currency }).format(n);
    expect(priced('ja-JP', 480, 'JPY')).toBe(intl('ja-JP', 'JPY', 480));
    expect(priced('fr-CA', 450, 'CAD')).toBe(intl('fr-CA', 'CAD', 4.5));
    expect(priced('en-GB', 1999, 'GBP')).toBe('£19.99');
  });

  it('refuses a location with no id or a language that is not one', () => {
    expect(() => squareMenu({ ...cafe, location: {} })).toThrow(FeedError);
    expect(() => squareMenu({ ...cafe, location: { id: 'L1MAIN', language_code: 'not a language' } })).toThrow(FeedError);
  });
});
