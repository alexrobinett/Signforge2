/**
 * A native select on the field tokens: every platform's own picker, which a phone needs, with a 3:1 edge.
 *
 * The edge is the box around the select, so a `label` (a toolbar's) sits inside it, muted, before the value: a
 * platform's menu, which opens over the control, then covers the control alone and never its name (#672).
 */
import { ChevronDownIcon } from 'lucide-react';
import { type ComponentProps, useId } from 'react';
import { cn } from '~/lib/utils';

export function NativeSelect({ className, children, label, id, ...props }: ComponentProps<'select'> & { label?: string }) {
  const own = useId();
  const selectId = id ?? own;
  return (
    // Shrinks with its column: its longest option, a name of 100 letters with no break, would otherwise set its least width (#453).
    <span
      className={cn(
        'relative inline-flex h-10 min-w-0 items-center rounded-lg border border-input bg-card shadow-xs',
        'has-focus-visible:border-ring has-focus-visible:ring-3 has-focus-visible:ring-ring has-[select:disabled]:opacity-60 has-[select[aria-disabled=true]]:opacity-60 has-aria-invalid:border-destructive',
        className,
      )}
    >
      {label && (
        <label htmlFor={selectId} className="shrink-0 pl-3 text-sm whitespace-nowrap text-muted-foreground">
          {label}
        </label>
      )}
      <select
        id={selectId}
        data-slot="select"
        className={cn(
          'h-full w-full min-w-0 appearance-none rounded-lg border-0 bg-transparent py-2 pr-9 text-base focus-visible:outline-hidden md:text-sm',
          label ? 'pl-1.5 font-medium' : 'pl-3',
        )}
        {...props}
      >
        {children}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
    </span>
  );
}
