/**
 * One template version: what it is, what the server checked it for, and the bundle on the real player. An owner
 * approves a draft, which lets spots use it, or retires an approved version, so no new spot does. The platform's
 * templates are read-only for every org.
 */
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link, notFound } from '@tanstack/react-router';
import { ChevronLeftIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { CheckReport } from '~/components/templates/check-report';
import { TemplatePreview } from '~/components/templates/template-preview';
import { VersionStatus } from '~/components/templates/version-status';
import { Alert, AlertDescription } from '~/components/ui/alert';
import { Button } from '~/components/ui/button';
import { useOrgId, useRole } from '~/lib/live';
import { spotPreviewQuery, templatesQuery } from '~/queries/spots';
import { useAppStore } from '~/state/provider';

export const Route = createFileRoute('/_app/templates/$versionId')({
  loader: async ({ context: { queryClient }, params, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    if (!orgId) return;
    const { templates } = await queryClient.query(templatesQuery(orgId));
    const version = templates.flatMap((t) => t.versions).find((v) => v.id === params.versionId);
    if (!version) throw notFound();
    await queryClient.query(spotPreviewQuery(orgId, { orientation: version.manifest.orientations[0] ?? 'landscape', templateVersionId: version.id }));
  },
  head: () => ({ meta: [{ title: 'Template · SignForge' }] }),
  component: VersionPage,
});

function Panel({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 rounded-xl border bg-card p-4 sm:p-5">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

const seconds = (ms: number) => `${ms / 1000} s`;

function VersionPage() {
  const orgId = useOrgId();
  const { versionId } = Route.useParams();
  const isOwner = useRole() === 'owner';
  const { templates } = useSuspenseQuery(templatesQuery(orgId)).data;
  const pending = useAppStore((s) => s.templates.pending);
  const error = useAppStore((s) => (s.templates.actionError?.versionId === versionId ? s.templates.actionError.text : null));
  const setStatus = useAppStore((s) => s.setVersionStatus);

  const template = templates.find((t) => t.versions.some((v) => v.id === versionId));
  const version = template?.versions.find((v) => v.id === versionId);
  if (!template || !version) return null;
  const m = version.manifest;
  // The platform's templates are read-only for every org.
  const canChange = isOwner && template.owner === 'org';

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <Link to="/templates" className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <ChevronLeftIcon className="size-4" aria-hidden /> Templates
          </Link>
          <h1 className="line-clamp-2 text-2xl font-semibold tracking-tight wrap-anywhere sm:text-3xl">
            {m.name} <span className="text-muted-foreground">{version.version}</span>
          </h1>
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <VersionStatus status={version.status} /> {template.owner === 'base' ? 'A platform template' : 'Your template'}
          </p>
        </div>
        {canChange && version.status === 'draft' && (
          <Button aria-disabled={pending !== null || undefined} onClick={() => void setStatus(orgId, version.id, 'approved')}>
            Approve
          </Button>
        )}
        {canChange && version.status === 'approved' && (
          <Button variant="outline" aria-disabled={pending !== null || undefined} onClick={() => void setStatus(orgId, version.id, 'retired')}>
            Retire
          </Button>
        )}
      </header>
      {version.status === 'draft' && (
        <p className="max-w-[70ch] text-sm text-muted-foreground">
          {isOwner && template.owner === 'org'
            ? 'No spot can use a draft and no screen plays one. Read its check report and the preview, then approve it to let spots use it.'
            : 'No spot can use a draft and no screen plays one. An owner approves it once they have read its check report.'}
        </p>
      )}
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-wrap items-start gap-5">
        <div className="flex min-w-0 flex-[1_1_360px] flex-col gap-5">
          <Panel id="version-about" title="About">
            {m.description && <p className="text-sm">{m.description}</p>}
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Orientations</dt>
              <dd className="capitalize">{m.orientations.join(', ')}</dd>
              <dt className="text-muted-foreground">Plays for</dt>
              <dd>
                {seconds(m.duration.defaultMs)} (between {seconds(m.duration.minMs)} and {seconds(m.duration.maxMs)})
              </dd>
              <dt className="text-muted-foreground">Fields</dt>
              <dd>
                {Object.keys(m.fields).length ? (
                  <ul>
                    {Object.entries(m.fields).map(([name, def]) => (
                      <li key={name}>
                        {def.label} <span className="text-muted-foreground">· {def.type}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  'None'
                )}
              </dd>
            </dl>
          </Panel>
          <Panel id="version-checks" title="Check report">
            {version.checkReport ? (
              <CheckReport report={version.checkReport} />
            ) : (
              <p className="text-sm text-muted-foreground">This version was registered before checks were kept.</p>
            )}
          </Panel>
        </div>
        {/* In view while the page scrolls, and first on a phone: a player scrolled away is throttled and would not draw. */}
        <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-3 max-lg:order-first lg:sticky lg:top-4">
          <h2 className="text-base font-semibold">Preview</h2>
          <TemplatePreview orgId={orgId} versionId={version.id} orientation={m.orientations[0] ?? 'landscape'} name={m.name} />
        </div>
      </div>
    </div>
  );
}
