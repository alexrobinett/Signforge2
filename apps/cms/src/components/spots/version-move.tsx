/**
 * Version moves (#451): the spot editor's banner, shown when a newer approved version of the spot's template
 * exists or a move is being chosen, with its picker (every approved version, newest first, a new major marked),
 * what the move would drop and ask for, Use version, and Cancel's question when the move was edited; and the
 * Spots list's bulk move with what it left. Change version… in the editor's ⋯ menu opens it on any spot whose template
 * has another approved version, for anyone who may move it: a move back is a move like any other (#667).
 */
import { Link } from '@tanstack/react-router';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog';
import { Button } from '~/components/ui/button';
import { NativeSelect } from '~/components/ui/select';
import { approvedVersions, newMajor, type TemplateView, type TemplateVersionView } from '~/lib/spots';
import { useAppStore } from '~/state/provider';

const and = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : (words[0] ?? ''));

export function VersionBanner({
  orgId,
  spotId,
  template,
  current,
  newer,
  moving,
  choosing,
  canManage,
}: {
  orgId: string;
  spotId: string;
  template: TemplateView;
  current: TemplateVersionView;
  newer: TemplateVersionView | undefined;
  /** The move being chosen: the version picked, and what it drops and asks for, by label. */
  moving: { to: TemplateVersionView; dropped: string[]; asks: string[]; saving: boolean; asking: string | null } | null;
  /** Change version… opened it. */
  choosing: boolean;
  canManage: boolean;
}) {
  const pick = useAppStore((s) => s.pickSpotVersion);
  const cancel = useAppStore((s) => s.cancelSpotMove);
  const use = useAppStore((s) => s.useSpotVersion);
  const keep = useAppStore((s) => s.keepSpotMove);
  const discard = useAppStore((s) => s.discardSpotMove);
  const versions = approvedVersions(template);
  if (!newer && !moving && !choosing) return null;
  const name = current.manifest.name;
  return (
    <section aria-labelledby="version-banner-title" className="flex flex-col gap-3 border-b bg-muted/50 px-4 py-3 sm:px-6">
      <div className="flex flex-col gap-x-4 gap-y-2 sm:flex-row sm:items-end">
        <div className="min-w-0 flex-1">
          <h2 id="version-banner-title" className="font-medium">
            {newer ? `Version ${newer.version} of ${name} is available` : `Another version of ${name}`}
          </h2>
          <p className="text-sm text-muted-foreground">
            This spot is on {current.version}. A move changes the draft only; screens keep {current.version} until you publish.
          </p>
        </div>
        {canManage && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="spot-version" className="text-sm font-medium">
              Version
            </label>
            <NativeSelect
              id="spot-version"
              value={moving?.to.id ?? current.id}
              onChange={(e) => pick(orgId, spotId, e.target.value)}
              className="w-full sm:min-w-44"
            >
              {versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.version}
                  {v.id === current.id ? ' (this spot’s)' : newMajor(v, current) ? ' · new major' : ''}
                </option>
              ))}
            </NativeSelect>
          </div>
        )}
        {choosing && !moving && (
          <Button type="button" variant="outline" size="sm" className="self-start sm:self-end" onClick={() => cancel(spotId)}>
            Cancel
          </Button>
        )}
      </div>
      {moving && (
        <div role="status" className="flex flex-col gap-x-4 gap-y-2 rounded-lg border bg-card px-3 py-2 sm:flex-row sm:items-center">
          <div className="min-w-0 flex-1 text-sm">
            <p>
              {moving.dropped.length
                ? `${and(moving.dropped)} ${moving.dropped.length === 1 ? 'is' : 'are'} not in ${moving.to.version}: ${moving.dropped.length === 1 ? 'its value goes' : 'their values go'}.`
                : `Every field moves to ${moving.to.version}.`}
            </p>
            {moving.asks.length > 0 && (
              <p className="font-medium text-destructive">
                {moving.to.version} still needs {and(moving.asks)}: fill {moving.asks.length === 1 ? 'it' : 'them'} in below.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => cancel(spotId)}>
              Cancel
            </Button>
            <Button type="button" size="sm" disabled={moving.asks.length > 0 || moving.saving} onClick={() => void use(orgId, spotId)}>
              Use version {moving.to.version}
            </Button>
          </div>
        </div>
      )}
      {moving && (
        <AlertDialog open={moving.asking !== null} onOpenChange={(open) => !open && keep(spotId)}>
          {/* Cancel, which asked, is gone once the move is: focus goes to the picker, there either way. */}
          <AlertDialogContent
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              document.getElementById('spot-version')?.focus();
            }}
          >
            <AlertDialogHeader>
              <AlertDialogTitle>Discard your edits?</AlertDialogTitle>
              <AlertDialogDescription>
                You changed fields while choosing {moving.to.version}.{' '}
                {moving.asking === current.id
                  ? `Cancel discards them with the move; the draft stays as it was, on ${current.version}.`
                  : `${versions.find((v) => v.id === moving.asking)?.version ?? 'Another version'} starts again from the draft, on ${current.version}, and discards them.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Keep editing</AlertDialogCancel>
              <Button variant="destructive" onClick={() => discard(spotId)}>
                Discard edits
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}

/** The Spots list's bulk move from one version to another: its action, and once run, how many moved and the spots left. */
export function BulkMove({
  orgId,
  from,
  to,
  count,
  canManage,
}: {
  orgId: string;
  from: TemplateVersionView;
  to: TemplateVersionView;
  count: number;
  canManage: boolean;
}) {
  const bulk = useAppStore((s) => (s.versionMove.bulk?.from === from.id && s.versionMove.bulk.to === to.id ? s.versionMove.bulk : null));
  const move = useAppStore((s) => s.moveSpots);
  const close = useAppStore((s) => s.closeBulkMove);
  const spots = count === 1 ? 'the spot' : `the ${count} spots`;
  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* A basis, not min-w-0: beside the button, which keeps its one line, the text would squeeze to a word a line on a phone; this way the button wraps below it. */}
        <p className="min-w-64 flex-1 text-sm">
          <span className="font-medium">{to.manifest.name}</span> {to.version} is available for {spots} on {from.version}
          {newMajor(to, from) ? ', a new major: some may need fields filled in' : ''}.
        </p>
        {canManage && count > 0 && (
          <Button type="button" variant="outline" size="sm" disabled={bulk?.pending} onClick={() => void move(orgId, from.id, to.id)}>
            {bulk?.pending ? 'Moving…' : `Use version ${to.version} for ${spots} on ${from.version}`}
          </Button>
        )}
      </div>
      {bulk && !bulk.pending && (
        <div role="status" className="flex flex-col gap-1 rounded-lg border bg-muted/50 px-3 py-2 text-sm">
          <p>
            {bulk.moved} {bulk.moved === 1 ? 'spot moves' : 'spots move'} to {to.version} in the draft; screens get {bulk.moved === 1 ? 'it' : 'them'} when you
            publish.
            {bulk.left.length > 0 && ` ${bulk.left.length} could not move:`}
          </p>
          {bulk.left.length > 0 && (
            <ul className="list-disc pl-5">
              {bulk.left.map((l) => (
                <li key={l.spotId}>
                  <Link to="/spots/$spotId" params={{ spotId: l.spotId }} className="font-medium underline underline-offset-4">
                    {l.name}
                  </Link>{' '}
                  {l.needs.length ? `needs ${and(l.needs)}` : l.error}
                </li>
              ))}
            </ul>
          )}
          <Button type="button" variant="link" size="sm" className="h-auto self-start p-0" onClick={close}>
            Done
          </Button>
        </div>
      )}
    </li>
  );
}
