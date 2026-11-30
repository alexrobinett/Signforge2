import { RadioGroup as RadioGroupPrimitive, ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '~/lib/utils';

/*
 * The one segmented control (#672): one edge, a field's, and no shadow (UX audit B5), 40 px tall, borderless segments,
 * the chosen one tinted. `SegmentedControl` picks one: a radio group, whose arrow keys choose (#674).
 * `ToggleGroup type="multiple"` picks some: its arrows move, Space toggles.
 */
const frame = 'inline-flex h-10 w-fit items-stretch gap-0.5 rounded-lg border border-input bg-card p-0.5';
// Segments sit 3 px inside the edge (1 px of edge, 2 px of padding), so their corner is its radius less 3 px (#454).
// Under forced colors the tint is not drawn, so the chosen one gets an edge; focus is the ring over a transparent outline.
const segment = cn(
  'inline-flex items-center justify-center gap-1.5 rounded-[calc(var(--radius-lg)-(--spacing(0.5))-1px)] px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors focus-visible:outline-hidden',
  'hover:not-disabled:not-aria-checked:not-aria-pressed:bg-muted hover:not-disabled:text-foreground disabled:opacity-60',
  'focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring',
  'aria-checked:bg-accent aria-checked:text-accent-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground',
  'forced-colors:aria-checked:border-2 forced-colors:aria-pressed:border-2',
  "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
);

export function SegmentedControl({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Root>) {
  return <RadioGroupPrimitive.Root data-slot="segmented-control" orientation="horizontal" className={cn(frame, className)} {...props} />;
}

export function Segment({ className, ...props }: ComponentProps<typeof RadioGroupPrimitive.Item>) {
  return <RadioGroupPrimitive.Item data-slot="segment" className={cn(segment, className)} {...props} />;
}

export function ToggleGroup({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return <ToggleGroupPrimitive.Root data-slot="toggle-group" className={cn(frame, className)} {...props} />;
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return <ToggleGroupPrimitive.Item data-slot="toggle-group-item" className={cn(segment, className)} {...props} />;
}
