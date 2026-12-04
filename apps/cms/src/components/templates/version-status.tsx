import type { TemplateVersionView } from '~/lib/spots';

const LOOK = {
  draft: 'bg-status-updating-muted text-status-updating-foreground',
  approved: 'bg-status-online-muted text-status-online-foreground',
  retired: 'bg-status-offline-muted text-status-offline-foreground',
} as const;

const WORD = { draft: 'Draft', approved: 'Approved', retired: 'Retired' } as const;

/** A version's status, as the catalogue and the version page say it. */
export function VersionStatus({ status }: { status: TemplateVersionView['status'] }) {
  return <span className={`rounded-xs px-2 py-0.5 text-sm font-semibold ${LOOK[status]}`}>{WORD[status]}</span>;
}
