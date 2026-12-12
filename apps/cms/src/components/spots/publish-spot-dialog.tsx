/**
 * The spot editor's "Publish this spot?" (#849): before anything is sent, the screens its publish would change, by name
 * and why, and when a screen shows it, which is not at once. Cancel sends nothing and keeps the saved draft. Publish
 * sends it as shown (`confirmPublishSpot`). Open while the store holds one (`publishing.spot`) for this spot.
 */
import { LoaderCircleIcon } from 'lucide-react';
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
import { PreviewOf } from '~/components/unpublished-changes';
import { useOpenerFocus } from '~/lib/opener-focus';
import { cn } from '~/lib/utils';
import { useAppStore } from '~/state/provider';
import type { SpotAsk } from '~/state/publishing';

export function PublishSpotDialog({ orgId, spotId }: { orgId: string; spotId: string }) {
  const ask = useAppStore((s) => s.publishing.spot);
  return ask?.orgId === orgId && ask.spotId === spotId ? <OpenPublishSpot ask={ask} /> : null;
}

function OpenPublishSpot({ ask }: { ask: SpotAsk }) {
  const pending = useAppStore((s) => s.publishing.pending);
  const confirm = useAppStore((s) => s.confirmPublishSpot);
  const cancel = useAppStore((s) => s.cancelPublishSpot);
  const returnFocus = useOpenerFocus();
  const { preview } = ask;
  const reading = preview === undefined;
  return (
    <AlertDialog open onOpenChange={(open) => !open && cancel()}>
      <AlertDialogContent onCloseAutoFocus={returnFocus}>
        <AlertDialogHeader>
          <AlertDialogTitle className="wrap-anywhere">
            Publish <bdi>{ask.name}</bdi>?
          </AlertDialogTitle>
          {/* A div, not the default paragraph: the preview holds a list. Scrolls on a phone, the buttons staying in sight. */}
          <AlertDialogDescription asChild className="max-h-[50dvh] space-y-2 overflow-y-auto wrap-anywhere">
            <div>
              {reading ? (
                <span className="flex items-center gap-2">
                  <LoaderCircleIcon className="size-4 animate-spin" aria-hidden /> Reading which screens show it…
                </span>
              ) : preview === null ? (
                <span className="block">Could not read which screens show it. Publishing sends it to every screen that plays it.</span>
              ) : (
                <>
                  <PreviewOf preview={preview} />
                  {preview.screens.length === 0 && (
                    <span className="block">
                      No screen plays it now, or each already has this version. Screens get it once a playlist with it plays on them.
                    </span>
                  )}
                </>
              )}
              <span className="block">
                Nothing changes on a screen until you publish. Then each screen takes it when it next hears from SignForge, usually within a minute, and shows
                it the next time this spot comes round, whenever a playlist with it plays there. A screen asleep or offline takes it when it is back.
              </span>
              <span className="block">Cancel keeps your changes as a saved draft.</span>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {/* Not disabled while it reads or runs: focus would leave it (README, React rules). */}
          <Button
            aria-disabled={reading || pending}
            className={cn((reading || pending) && 'opacity-60')}
            onClick={() => !reading && !pending && void confirm()}
          >
            Publish
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
