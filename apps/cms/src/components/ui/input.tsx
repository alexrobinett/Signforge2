import type { ComponentProps } from 'react';
import { cn } from '~/lib/utils';

export function Input({ className, type, ...props }: ComponentProps<'input'>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(
        'flex h-10 w-full min-w-0 rounded-lg border border-input bg-card px-3 py-2 text-base shadow-xs transition-[color,box-shadow] focus-visible:outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-60 md:text-sm',
        'focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring',
        'aria-invalid:border-destructive aria-invalid:ring-destructive/20',
        // A number, time or date in tabular figures, as every number in the CMS (#375).
        (type === 'number' || type === 'time' || type === 'date' || type === 'datetime-local') && 'tabular-nums',
        className,
      )}
      {...props}
    />
  );
}
