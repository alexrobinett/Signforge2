/**
 * A select on the field tokens, drawn twice: a menu in the page (Radix's) for a fine pointer, and the native select,
 * whose own picker a phone or tablet needs, for the rest (#675). CSS on `(pointer: fine)` shows one and `display: none`s
 * the other, so the hidden one takes no focus and is not in the accessibility tree; the server picks nothing and no
 * device is sniffed. Both read one list of options and call one `onValueChange`.
 *
 * The menu opens below its trigger, never over it as a Mac's own picker does (`position="popper"`), so a `label` (a
 * toolbar's), drawn muted inside the control before the value, stays in sight (#672). `native` keeps the native select
 * on every device, for a list too long to scroll in a menu (every time zone, docs/research/cms-ux-audit.md §2).
 *
 * The native select carries `name`, so a form submits its value whichever is shown, and `id`, so a `<label for>` names
 * it; the trigger takes the same label's words and `aria-label`, so each rendering has the one name.
 */
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from 'lucide-react';
import { Select as SelectPrimitive } from 'radix-ui';
import { type AriaAttributes, type RefCallback, useId } from 'react';
import { cn } from '~/lib/utils';

interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}
interface SelectOptionGroup {
  group: string;
  options: SelectOption[];
}

type SelectProps = Pick<AriaAttributes, 'aria-label' | 'aria-describedby' | 'aria-invalid' | 'aria-disabled'> & {
  options: (SelectOption | SelectOptionGroup)[];
  value: string;
  onValueChange: (value: string) => void;
  label?: string;
  native?: boolean;
  id?: string;
  name?: string;
  disabled?: boolean;
  className?: string;
  /** Given to both renderings: a hidden one ignores `focus()`. */
  ref?: RefCallback<HTMLElement>;
};

const box = 'relative h-10 min-w-0 items-center rounded-lg border border-input bg-card shadow-xs';
const chevron = 'pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground';
const labelText = 'shrink-0 pl-3 text-sm whitespace-nowrap text-muted-foreground';
// An item's corner fits inside the menu's: its radius less its padding (#383), as the dropdown menu's.
const item =
  'relative flex w-full cursor-default items-center rounded-[calc(var(--radius-md)-(--spacing(1)))] py-2 pr-8 pl-2 text-sm select-none focus-visible:outline-hidden focus:bg-accent focus:text-accent-foreground focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset data-[disabled]:pointer-events-none data-[disabled]:opacity-60';

const isGroup = (o: SelectOption | SelectOptionGroup) => 'group' in o;

/**
 * The options in order, groups opened. The menu's key for each is its place in the list, since Radix takes no empty
 * value and "" is "none" at many call sites; `valueOf` turns the menu's answer back into the option's value.
 */
export function optionList(options: SelectProps['options']) {
  const flat = options.flatMap((o) => (isGroup(o) ? o.options : [o]));
  return {
    /** The most letters of any label: the closed menu is as wide as it, as a native select is as wide as its widest option. */
    widest: flat.reduce((w, o) => (o.label.length > w.length ? o.label : w), ''),
    keyOf: (value: string) => {
      const at = flat.findIndex((o) => o.value === value);
      return at < 0 ? '' : String(at);
    },
    valueOf: (key: string) => flat[Number(key)]!.value,
    labelOf: (value: string) => flat.find((o) => o.value === value)?.label ?? '',
  };
}

export function Select({ options, value, onValueChange, label, native, id, name, disabled, className, ref, 'aria-label': ariaLabel, ...aria }: SelectProps) {
  const own = useId();
  // `id` is the native select's, so a `<label for>` names it and a tap on the label focuses it, as on any select.
  const nativeId = id ?? `${own}-native`;
  const labelId = `${own}-label`;
  const keys = optionList(options);

  const nativeSelect = (
    // Shrinks with its column: its longest option, a name of 100 letters with no break, would otherwise set its least width (#453).
    <span
      className={cn(
        box,
        native ? 'inline-flex' : 'inline-flex pointer-fine:hidden',
        'has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring has-[select:disabled]:opacity-60 has-[select[aria-disabled=true]]:opacity-60 has-aria-invalid:border-destructive',
        className,
      )}
    >
      {label && (
        <label htmlFor={nativeId} className={labelText}>
          {label}
        </label>
      )}
      <select
        id={nativeId}
        ref={ref}
        data-slot="select"
        name={name}
        disabled={disabled}
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className={cn(
          'h-full w-full min-w-0 appearance-none rounded-lg border-0 bg-transparent py-2 pr-9 text-base focus-visible:outline-hidden md:text-sm',
          label ? 'pl-1.5 font-medium' : 'pl-3',
        )}
        aria-label={ariaLabel}
        // A click on its label reaches it hidden too: then the menu's trigger, the one shown, takes the focus.
        onClick={(e) => !e.currentTarget.checkVisibility() && focusSelect(nativeId)}
        {...aria}
      >
        {/* A value no option has (a kit since deleted, a stale filter in the URL) shows as nothing, as the menu's trigger
            shows it, not as the first option, which the native select would fall back to. */}
        {keys.keyOf(value) === '' && <option value={value} disabled hidden />}
        {options.map((o) =>
          isGroup(o) ? (
            <optgroup key={o.group} label={o.group}>
              {o.options.map(nativeOption)}
            </optgroup>
          ) : (
            nativeOption(o)
          ),
        )}
      </select>
      <ChevronDownIcon className={chevron} aria-hidden />
    </span>
  );
  if (native) return nativeSelect;

  return (
    <>
      <SelectPrimitive.Root value={keys.keyOf(value)} onValueChange={(key) => onValueChange(keys.valueOf(key))} disabled={disabled}>
        <SelectPrimitive.Trigger
          data-select-for={nativeId}
          ref={(trigger) => {
            ref?.(trigger);
            if (trigger && !label && !ariaLabel) nameLikeNative(trigger, nativeId);
          }}
          data-slot="select-trigger"
          aria-label={ariaLabel}
          aria-labelledby={label ? labelId : undefined}
          className={cn(
            box,
            'hidden text-left pointer-fine:inline-flex focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-hidden disabled:opacity-60 aria-disabled:opacity-60 aria-invalid:border-destructive',
            className,
          )}
          {...aria}
        >
          {label && (
            <span id={labelId} className={labelText}>
              {label}
            </span>
          )}
          <span
            data-widest={keys.widest}
            className={cn(
              'grid min-w-0 flex-1 py-2 pr-9 text-base whitespace-nowrap md:text-sm',
              'after:invisible after:col-start-1 after:row-start-1 after:h-0 after:overflow-hidden after:content-[attr(data-widest)]',
              label ? 'pl-1.5 font-medium' : 'pl-3',
            )}
          >
            {/* The value's words from the options, not from the menu's items, which the server never draws: no flash on load. */}
            <span className="col-start-1 row-start-1 truncate">
              <SelectPrimitive.Value>{keys.labelOf(value)}</SelectPrimitive.Value>
            </span>
          </span>
          <ChevronDownIcon className={chevron} aria-hidden />
        </SelectPrimitive.Trigger>
        <SelectPrimitive.Portal>
          <SelectPrimitive.Content
            data-slot="select-content"
            position="popper"
            side="bottom"
            align="start"
            sideOffset={4}
            className={cn(
              'z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) origin-(--radix-select-content-transform-origin) overflow-x-hidden overflow-y-auto rounded-md border bg-popover text-popover-foreground shadow-md',
              'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
            )}
          >
            <SelectPrimitive.ScrollUpButton className="flex cursor-default items-center justify-center py-1">
              <ChevronUpIcon className="size-4" aria-hidden />
            </SelectPrimitive.ScrollUpButton>
            <SelectPrimitive.Viewport className="p-1">
              {options.map((o) =>
                isGroup(o) ? (
                  <SelectPrimitive.Group key={o.group}>
                    <SelectPrimitive.Label className="px-2 py-1.5 text-xs font-medium text-muted-foreground">{o.group}</SelectPrimitive.Label>
                    {o.options.map((g) => menuItem(g, keys.keyOf(g.value)))}
                  </SelectPrimitive.Group>
                ) : (
                  menuItem(o, keys.keyOf(o.value))
                ),
              )}
            </SelectPrimitive.Viewport>
            <SelectPrimitive.ScrollDownButton className="flex cursor-default items-center justify-center py-1">
              <ChevronDownIcon className="size-4" aria-hidden />
            </SelectPrimitive.ScrollDownButton>
          </SelectPrimitive.Content>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
      {nativeSelect}
    </>
  );
}

/** Focuses the select with this `id`, the rendering shown: the id is the native select's, hidden with a fine pointer. */
export function focusSelect(id: string) {
  const native = document.getElementById(id);
  (native?.checkVisibility() ? native : document.querySelector<HTMLElement>(`[data-select-for="${id}"]`))?.focus();
}

/**
 * The trigger takes the words of the native select's `<label for>`s, for the label points at one element only. The
 * labels are found in the page, so they get an id here when they have none.
 */
function nameLikeNative(trigger: HTMLElement, nativeId: string) {
  const select = document.getElementById(nativeId);
  if (!(select instanceof HTMLSelectElement) || select.labels.length === 0) return;
  const labels = [...select.labels];
  for (const [i, l] of labels.entries()) l.id ||= `${nativeId}-label-${i}`;
  trigger.setAttribute('aria-labelledby', labels.map((l) => l.id).join(' '));
}

function nativeOption(o: SelectOption) {
  return (
    <option key={o.value} value={o.value} disabled={o.disabled}>
      {o.label}
    </option>
  );
}

function menuItem(o: SelectOption, key: string) {
  return (
    <SelectPrimitive.Item key={key} value={key} disabled={o.disabled} className={item}>
      <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
      <span className="pointer-events-none absolute right-2 flex size-4 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <CheckIcon className="size-4 text-foreground" aria-hidden />
        </SelectPrimitive.ItemIndicator>
      </span>
    </SelectPrimitive.Item>
  );
}
