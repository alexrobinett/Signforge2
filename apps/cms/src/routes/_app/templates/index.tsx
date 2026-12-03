/**
 * The template catalogue: the templates the org can use, the platform's and its own, each with its versions and their
 * status. An agent's submission lands here as a draft (M4-14); a person opens it, reads its check report and approves it.
 */
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { RowText, ROW_LINK, EmptyState, PageHeader } from '~/components/page';
import { VersionStatus } from '~/components/templates/version-status';
import { useOrgId } from '~/lib/live';
import { sectionFor } from '~/lib/sections';
import type { TemplateVersionView, TemplateView } from '~/lib/spots';
import { compareVersions } from '@signforge/compiler/versions';
import { templatesQuery } from '~/queries/spots';

export const Route = createFileRoute('/_app/templates/')({
  loader: async ({ context: { queryClient }, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    if (!orgId) return;
    await queryClient.query(templatesQuery(orgId));
  },
  head: () => ({ meta: [{ title: 'Templates · SignForge' }] }),
  component: TemplatesPage,
});

const checkWord = (v: TemplateVersionView) => {
  const r = v.checkReport;
  if (!r) return 'Not checked';
  return r.ok && (r.runtime?.ok ?? true) ? 'Checks passed' : 'A check failed';
};

function TemplateSection({ template }: { template: TemplateView }) {
  const versions = template.versions.toSorted((a, b) => compareVersions(b.version, a.version));
  return (
    <section aria-labelledby={`t-${template.id}`} className="flex flex-col gap-2">
      <h2 id={`t-${template.id}`} className="flex flex-wrap items-center gap-2 text-lg font-semibold">
        {template.name}
        <span className="rounded-xs bg-muted px-2 py-0.5 text-sm font-semibold">{template.owner === 'base' ? 'Platform' : 'Yours'}</span>
      </h2>
      <ul className="divide-y overflow-hidden rounded-xl border bg-card">
        {versions.map((v) => (
          <li key={v.id}>
            <Link to="/templates/$versionId" params={{ versionId: v.id }} className={ROW_LINK} aria-label={`${template.name} ${v.version}, ${v.status}`}>
              <RowText title={`Version ${v.version}`}>{checkWord(v)}</RowText>
              <VersionStatus status={v.status} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function TemplatesPage() {
  const orgId = useOrgId();
  const { templates } = useSuspenseQuery(templatesQuery(orgId)).data;
  const own = templates.filter((t) => t.owner === 'org').toSorted((a, b) => a.name.localeCompare(b.name));
  const base = templates.filter((t) => t.owner === 'base').toSorted((a, b) => a.name.localeCompare(b.name));
  const drafts = own.reduce((n, t) => n + t.versions.filter((v) => v.status === 'draft').length, 0);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Templates"
        description={`${sectionFor('/templates').description}${drafts ? ` ${drafts} ${drafts === 1 ? 'draft waits' : 'drafts wait'} for approval.` : ''}`}
      />
      {own.length === 0 && (
        <EmptyState title="No templates of your own yet">
          An agent can submit a template's source: it is built and checked on our server, then lands here as a draft. A spot can use it once an owner approves
          it.
        </EmptyState>
      )}
      {own.map((t) => (
        <TemplateSection key={t.id} template={t} />
      ))}
      {base.map((t) => (
        <TemplateSection key={t.id} template={t} />
      ))}
    </div>
  );
}
