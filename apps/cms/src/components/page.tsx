import { ChevronRightIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function PageHeader({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {description && <p className="max-w-2xl text-muted-foreground">{description}</p>}
      </div>
      {children}
    </header>
  );
}

/**
 * A section with nothing in it yet, and what to do about it (`action`): a line and its button in the page's flow,
 * left-aligned, with no dashed box or icon disc (#674 B8).
 */
export function EmptyState({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section aria-labelledby="empty-title" className="space-y-1">
      <h2 id="empty-title" className="text-lg font-semibold">
        {title}
      </h2>
      <p className="max-w-2xl text-sm text-muted-foreground">{children}</p>
      {action && <div className="pt-3">{action}</div>}
    </section>
  );
}

/** A list row that is all one link: put on the `Link`, around `RowText`. */
export const ROW_LINK =
  'flex items-center gap-3 px-4 py-3 focus-visible:outline-hidden hover:bg-accent focus-visible:bg-accent focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset';

/** A list row's name, a line about it (wrapping on a phone), and the chevron that says it opens. */
export function RowText({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{title}</span>
        <span className="block text-sm text-muted-foreground sm:truncate">{children}</span>
      </span>
      <ChevronRightIcon className="size-4 text-muted-foreground" aria-hidden />
    </>
  );
}
