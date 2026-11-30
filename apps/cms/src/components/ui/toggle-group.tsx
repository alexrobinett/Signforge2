import { ToggleGroup as ToggleGroupPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '~/lib/utils';

/**
 * The one segmented control (#672): "pick one of a few", or with `type="multiple"` some of a few. shadcn's
 * toggle-group on the CMS tokens: one edge around it, a field's edge and depth as every control beside it (UX audit B5),
 * 40 px tall as a button or a field beside it, and borderless
 * segments, the chosen one a filled tint. Radix gives it arrow keys and, for `single`, a radio group's roles.
 *
 * The segments sit 3 px inside the edge (its 1 px and 2 px of padding), so their corner is the edge's less 3 px (#454).
 * Under forced colors the tint is not drawn, so the chosen segment gets an edge of its own. Focus is the full-strength
 * ring over a transparent outline, which forced colors paints.
 */
export function ToggleGroup({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn('inline-flex h-10 w-fit items-stretch gap-0.5 rounded-lg border border-input bg-card p-0.5', className)}
      {...props}
    />
  );
}

export function ToggleGroupItem({ className, ...props }: ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        'inline-flex items-center justify-center gap-1.5 rounded-[calc(var(--radius-lg)-(--spacing(0.5))-1px)] px-3 text-sm font-medium whitespace-nowrap text-muted-foreground transition-colors focus-visible:outline-hidden',
        'hover:not-disabled:not-data-[state=on]:bg-muted hover:not-disabled:text-foreground disabled:opacity-60',
        'focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring',
        'data-[state=on]:bg-accent data-[state=on]:text-accent-foreground forced-colors:data-[state=on]:border-2',
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}
