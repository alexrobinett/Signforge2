import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { optionList, Select } from '../src/components/ui/select';

const options = [
  { value: '', label: 'Any' },
  { value: 'online', label: 'Online' },
  { group: 'Members', options: [{ value: 'm1', label: 'Sam' }] },
];

describe('the menu and the native select answer alike (#675)', () => {
  it('give each option, "" and grouped ones too, back as its own value', () => {
    const keys = optionList(options);
    for (const value of ['', 'online', 'm1']) expect(keys.valueOf(keys.keyOf(value))).toBe(value);
    expect(new Set(['', 'online', 'm1'].map(keys.keyOf)).size).toBe(3);
  });

  it('the server draws both, each hidden on the other pointer, the menu with its value in words', () => {
    const html = renderToStaticMarkup(
      createElement(Select, { id: 'f', name: 'status', value: 'online', onValueChange: () => {}, options, disabled: true, 'aria-invalid': true }),
    );
    // Opening tags in the server's HTML: the trigger, the native select and the box around it.
    const trigger = /<button[^>]*>/.exec(html)![0];
    const [, box, select] = /<span class="([^"]*)"><select([^>]*)>/.exec(html)!;
    expect(trigger).toMatch(/class="[^"]* hidden [^"]*pointer-fine:inline-flex/);
    expect(box).toContain('pointer-fine:hidden');
    expect(/<button[^>]*>(.*?)<\/button>/.exec(html)![1]!.replace(/<[^>]*>/g, '')).toBe('Online');
    expect(html).toMatch(/<option value="online" selected="">Online<\/option>/);
    expect(select).toContain('name="status"');
    // The id is the native select's, so a `<label for>` names and focuses it; the trigger takes its words once hydrated.
    expect(select).toContain('id="f"');
    for (const el of [trigger, select]) {
      expect(el).toContain('disabled=""');
      expect(el).toContain('aria-invalid="true"');
    }
  });

  it('a value not among the options shows as nothing on both, not as the first option on the native one', () => {
    const html = renderToStaticMarkup(createElement(Select, { id: 'kit', value: 'deleted-kit', onValueChange: () => {}, options }));
    expect(/<button[^>]*>(.*?)<\/button>/.exec(html)![1]!.replace(/<[^>]*>/g, '')).toBe('');
    // Ours, not the one Radix hides for forms.
    const native = /<select[^>]*data-slot="select"[^>]*>(.*?)<\/select>/.exec(html)![1]!;
    const selected = [...native.matchAll(/<option[^>]* selected=""[^>]*>([^<]*)<\/option>/g)];
    expect(selected.map((m) => m[1])).toEqual(['']);
  });

  it('a native one is the native select alone, on every pointer', () => {
    const html = renderToStaticMarkup(
      createElement(Select, { id: 'tz', native: true, value: 'UTC', onValueChange: () => {}, options: [{ value: 'UTC', label: 'UTC' }] }),
    );
    expect(html).not.toContain('<button');
    expect(html).toContain('id="tz"');
    expect(html).not.toContain('pointer-fine:hidden');
  });
});
