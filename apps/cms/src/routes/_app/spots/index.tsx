/**
 * Spots: every spot's draft, most recently edited first, with what it is and whether screens have
 * it, and a dialog to make one (a template, an image or a web page). Each opens in the editor. A spot whose template
 * has a newer approved version is badged "Update available", and each such version pair offers a bulk Version move
 * (#451, src/components/spots/version-move.tsx). With
 * no spots yet, the empty state's New spot (#369) and under it the template gallery (#362): a
 * template opens the dialog with it picked.
 */
import { useSuspenseQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { EmptyState, PageHeader, ROW_LINK, RowText } from '~/components/page';
import { NewSpotDialog } from '~/components/spots/new-spot-dialog';
import { SpotThumb, TemplateThumb } from '~/components/spots/template-thumb';
import { BulkMove } from '~/components/spots/version-move';
import { Badge } from '~/components/ui/badge';
import { useCanManage, useOrgId } from '~/lib/live';
import { ASK_AN_EDITOR, sectionFor } from '~/lib/sections';
import { publishWord, spotWhat, type SpotView, type TemplateVersionView, type TemplateView, usableVersions, versionPlace, versionsById } from '~/lib/spots';
import { assetsQuery, spotsQuery, templatesQuery } from '~/queries/spots';
import { useAppStore } from '~/state/provider';

const section = sectionFor('/spots');

export const Route = createFileRoute('/_app/spots/')({
  // New spot open: a link from another page asks for it here, so it opens in the tab that lands on Spots (#403).
  validateSearch: (s: Record<string, unknown>): { new?: true } => (s.new === true ? { new: true } : {}),
  loader: async ({ context: { queryClient }, parentMatchPromise }) => {
    const orgId = (await parentMatchPromise).loaderData?.organization?.id;
    if (!orgId) return;
    await Promise.all([queryClient.query(spotsQuery(orgId)), queryClient.query(templatesQuery(orgId)), queryClient.query(assetsQuery(orgId))]);
  },
  head: () => ({ meta: [{ title: `${section.label} · SignForge` }] }),
  component: SpotsPage,
});

function SpotsPage() {
  const orgId = useOrgId();
  const canManage = useCanManage();
  const { spots } = useSuspenseQuery(spotsQuery(orgId)).data;
  const { templates } = useSuspenseQuery(templatesQuery(orgId)).data;
  const versions = versionsById(templates);
  const asked = Route.useSearch().new === true;
  const bulk = useAppStore((s) => s.versionMove.bulk);
  const updates = versionPairs(spots, templates);
  // A bulk move's outcome stays once every spot it moved has left its pair.
  if (bulk && !updates.some((u) => u.from.id === bulk.from && u.to.id === bulk.to)) {
    const [from, to] = [versions.get(bulk.from), versions.get(bulk.to)];
    if (from && to) updates.push({ from, to, count: 0 });
  }

  return (
    <div className="space-y-6">
      {/* With no spots, New spot is the empty state's own action, the one on the page (#369). */}
      <PageHeader title={section.label} description={section.description}>
        {canManage && spots.length > 0 && <NewSpotDialog orgId={orgId} templates={templates} asked={asked} />}
      </PageHeader>
      {updates.length > 0 && (
        <section aria-labelledby="updates-title" className="space-y-2">
          <h2 id="updates-title" className="text-lg font-semibold">
            Template updates
          </h2>
          <ul className="divide-y overflow-hidden rounded-xl border bg-card">
            {updates.map((u) => (
              <BulkMove key={`${u.from.id}>${u.to.id}`} orgId={orgId} from={u.from} to={u.to} count={u.count} canManage={canManage} />
            ))}
          </ul>
        </section>
      )}
      {spots.length ? (
        <ul className="divide-y overflow-hidden rounded-xl border bg-card">
          {spots.map((s) => (
            <li key={s.id}>
              <Link to="/spots/$spotId" params={{ spotId: s.id }} className={ROW_LINK}>
                <SpotThumb orgId={orgId} spot={s} className="w-16 flex-none" />
                <RowText title={s.name}>
                  {spotWhat(s, versions)} · {publishWord(s)}
                  {s.kind === 'template' && versionPlace(templates, s.templateVersionId)?.newer && (
                    <Badge variant="updating" className="ml-2 align-middle">
                      Update available
                    </Badge>
                  )}
                </RowText>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <>
          <EmptyState
            icon={section.icon}
            title={section.empty.title}
            action={
              canManage ? <NewSpotDialog orgId={orgId} templates={templates} asked={asked} /> : <p className="text-sm text-muted-foreground">{ASK_AN_EDITOR}</p>
            }
          >
            {section.empty.body}
          </EmptyState>
          {canManage && <Gallery templates={templates} />}
        </>
      )}
    </div>
  );
}

/** Each version a spot is on with a newer approved one, and that one: the bulk moves offered, by template and version. */
function versionPairs(spots: SpotView[], templates: TemplateView[]) {
  const pairs = new Map<string, { from: TemplateVersionView; to: TemplateVersionView; count: number }>();
  for (const s of spots) {
    const place = s.kind === 'template' ? versionPlace(templates, s.templateVersionId) : undefined;
    if (!place?.newer) continue;
    const pair = pairs.get(place.current.id) ?? { from: place.current, to: place.newer, count: 0 };
    pairs.set(place.current.id, { ...pair, count: pair.count + 1 });
  }
  return [...pairs.values()];
}

/** No spots yet: the templates to start from, each opening New spot with it picked. Outlined tiles: New spot above is the page's filled button. */
function Gallery({ templates }: { templates: TemplateView[] }) {
  const start = useAppStore((s) => s.startSpotFrom);
  return (
    <section aria-labelledby="gallery-title" className="space-y-4">
      <div className="space-y-1">
        <h2 id="gallery-title" className="text-lg font-semibold">
          Templates
        </h2>
        <p className="text-sm text-muted-foreground">Each opens New spot with it picked. A spot is a draft until you publish it.</p>
      </div>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {usableVersions(templates).map(({ version }) => (
          <li key={version.id}>
            <button
              type="button"
              onClick={(e) => start(version.id, e.currentTarget)}
              className="flex w-full flex-col gap-2 rounded-xl border bg-card p-2 text-left text-sm font-medium focus-visible:outline-hidden hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring"
            >
              {/* Its corner inside the card's (#383): the card's radius less its padding, in one unit. */}
              <TemplateThumb version={version} className="rounded-[calc(var(--radius-xl)-(--spacing(2)))]" />
              <span className="line-clamp-2 px-1 pb-1">{version.manifest.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
