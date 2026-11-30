/**
 * Taking over screens (M3-19): a playlist on every screen, a group or one screen, from now until a
 * time at most a day away, above every schedule entry. Sent at once: screens end the spot on
 * screen and play it, and drop it on time, offline too.
 */
import { LoaderCircleIcon, RotateCwIcon } from 'lucide-react';
import { useId, type SubmitEvent } from 'react';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import type { PlaylistView } from '~/lib/playlists';
import type { GroupView, ScreenView } from '~/lib/screen-types';
import { useAppStore } from '~/state/provider';
import { DIALOG, firstDefaultOf } from '~/state/schedule';
import { draftError } from '~/state/versioned-draft';
import { FirstDefaultChoice, UnpublishedDefault } from './first-default-note';
import { PlaylistField } from './playlist-field';
import { TargetPicker } from './target-picker';

const DAY_MS = 86_400_000;

/**
 * A takeover is new when its dialog opens, so only the person's own change, made with its answer lost, makes it stale:
 * the takeover was made, and waits on the Schedule, not published.
 */
const LOST = 'Your takeover was made, but the answers to it were lost on the way. It is on the Schedule, not published: reload it to start it.';

/** Why the takeover cannot be started yet, or undefined. */
function takeoverProblem(d: { playlistId: string; target: string; groupId: string; screenId: string; until: string }, now: number): string | undefined {
  if (!d.playlistId) return 'Choose a playlist.';
  if (d.target === 'group' && !d.groupId) return 'Choose a group.';
  if (d.target === 'screen' && !d.screenId) return 'Choose a screen.';
  const until = Date.parse(d.until);
  if (Number.isNaN(until) || until <= now) return 'Choose when it ends, after now.';
  if (until - now > DAY_MS) return 'A takeover lasts at most 24 hours: schedule a playlist for longer.';
  return undefined;
}

export function TakeoverDialog({
  orgId,
  playlists,
  screens,
  groups,
  now,
  onCloseAutoFocus,
}: {
  orgId: string;
  playlists: PlaylistView[];
  screens: ScreenView[];
  groups: GroupView[];
  /** The page's clock: a render may not read the time itself. */
  now: number;
  /** Where focus goes when it closes (ScheduleDialogs: what opened it). */
  onCloseAutoFocus: (e: Event) => void;
}) {
  const draft = useAppStore((s) => s.schedule.takeovers[DIALOG]);
  const edit = useAppStore((s) => s.editTakeover);
  const start = useAppStore((s) => s.startTakeover);
  const close = useAppStore((s) => s.closeScheduleDialog);
  const reload = useAppStore((s) => s.reloadTakeover);
  const id = useId();
  // A dialog opened in another org is not this page's.
  if (draft?.orgId !== orgId) return null;
  const { edit: d, state } = draft;
  const saving = state.kind === 'saving';
  const stale = state.kind === 'stale';
  const error = stale ? LOST : draftError(state);
  const problem = takeoverProblem(d, now);

  function submit(e: SubmitEvent) {
    e.preventDefault();
    if (!problem) void start(orgId);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Take over screens</DialogTitle>
          <DialogDescription>
            Sent now: the screens stop what is on screen, play this above any schedule, and go back on their own when it ends, even offline.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid grid-cols-1 gap-4">
          <PlaylistField id={`${id}-playlist`} value={d.playlistId} playlists={playlists} onPick={(playlistId) => edit({ playlistId })} />
          <TargetPicker label="Plays on" value={d} screens={screens} groups={groups} sentNow onPick={edit} />
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-until`} className="text-sm font-medium">
              Until
            </label>
            <Input id={`${id}-until`} type="datetime-local" value={d.until} onChange={(e) => edit({ until: e.target.value })} className="w-60 tabular-nums" />
            <p className="text-xs text-muted-foreground">In your time zone. At most 24 hours from now.</p>
          </div>
          <FirstDefaultChoice
            playlists={playlists}
            value={firstDefaultOf(d)}
            changing={d.firstDefault !== undefined}
            onChange={(firstDefault) => edit({ firstDefault })}
            action="Taking over"
          />
          <UnpublishedDefault playlists={playlists} checked={d.publishDefault === true} onChange={(publishDefault) => edit({ publishDefault })} />
          {(error || problem) && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              {problem ?? error}
              {stale && (
                <Button type="button" variant="outline" size="sm" onClick={() => void reload(orgId)}>
                  <RotateCwIcon aria-hidden /> Reload
                </Button>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" disabled={saving || stale || !!problem}>
              {saving && <LoaderCircleIcon className="animate-spin" aria-hidden />} Take over now
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
