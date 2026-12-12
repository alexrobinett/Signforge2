/**
 * Making or changing a schedule entry (M3-19): a playlist, whom it plays on (every screen, a group,
 * one screen), and when (weekdays, a daily window, dates), with a priority for where entries
 * overlap. It saves itself as a draft a second after the last change (#366), which the Schedule
 * page's Publish sends; or Save and publish sends it alone (#181). Aimed at one screen, it says what that screen will play this week, and how to win where
 * it would lose.
 */
import { LoaderCircleIcon, RotateCwIcon } from 'lucide-react';
import { useId, type SubmitEvent } from 'react';
import { Button } from '~/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '~/components/ui/dialog';
import { Input } from '~/components/ui/input';
import { ToggleGroup, ToggleGroupItem } from '~/components/ui/toggle-group';
import { DAYS } from '~/lib/days';
import { useCanPublish } from '~/lib/live';
import type { PlaylistView } from '~/lib/playlists';
import { describeWhen, entryElsewhere, entryPreview, publishedEntries, type ScheduleEntryView } from '~/lib/schedule';
import type { SpotView } from '~/lib/spots';
import type { GroupView, ScreenView } from '~/lib/screen-types';
import { useAppStore } from '~/state/provider';
import { closeLoses, defaultUnchosen, DIALOG, entryProblems, entryWhen, everywhereAlways } from '~/state/schedule';
import { draftError } from '~/state/versioned-draft';
import { saveWord } from '~/components/editor';
import { aimWords, FirstDefaultChoice, FirstDefaultNote, UnpublishedDefault } from './first-default-note';
import { PlaylistField } from './playlist-field';
import { TargetPicker } from './target-picker';

export function EntryDialog({
  orgId,
  playlists,
  screens,
  groups,
  entries,
  spots,
  now,
  onCloseAutoFocus,
}: {
  orgId: string;
  playlists: PlaylistView[];
  screens: ScreenView[];
  groups: GroupView[];
  /** The schedule as drafted, for what a screen will play. */
  entries: ScheduleEntryView[];
  /** The org's spots: Save and publish names those it sends. */
  spots: SpotView[];
  /** The page's clock: a render may not read the time itself. */
  now: number;
  /** Where focus goes when it closes (ScheduleDialogs: what opened it). */
  onCloseAutoFocus: (e: Event) => void;
}) {
  const draft = useAppStore((s) => s.schedule.entries[DIALOG]);
  const isNew = useAppStore((s) => s.schedule.newEntry !== null && s.schedule.newEntry === s.schedule.entries[DIALOG]?.id);
  const edit = useAppStore((s) => s.editEntry);
  const save = useAppStore((s) => s.saveEntry);
  const closeEntry = useAppStore((s) => s.closeEntry);
  const saveAndPublish = useAppStore((s) => s.saveAndPublishEntry);
  const canPublish = useCanPublish();
  const reload = useAppStore((s) => s.reloadEntry);
  const discard = useAppStore((s) => s.closeScheduleDialog);
  const id = useId();
  // A dialog opened in another org is not this page's.
  if (draft?.orgId !== orgId) return null;
  const { edit: d, state } = draft;
  const saving = state.kind === 'saving';
  const error = draftError(state);
  const stale = state.kind === 'stale';
  const loses = closeLoses(draft);
  const problems = entryProblems(d);
  const screen = d.target === 'screen' ? screens.find((s) => s.id === d.screenId) : undefined;
  const names = new Map(playlists.map((p) => [p.id, p.name]));
  const playlist = playlists.find((p) => p.id === d.playlistId);
  // The entry it changes as drafted, published or not, so both previews keep its place. A new entry just saved and not
  // yet listed is the newest, as it is once listed.
  const replaces = entries.find((e) => e.id === draft.record) ?? null;
  const week = (over: ScheduleEntryView[]) =>
    screen && playlist
      ? entryPreview({
          screen,
          groups,
          entries: over,
          draft: { ...entryWhen(d), playlistId: d.playlistId, replaces },
          defaultPlaylistId: playlists.find((p) => p.isDefault)?.id ?? '',
          names: (id) => names.get(id) ?? 'a removed playlist',
          at: new Date(now),
        })
      : null;
  // As drafted, as the page's Publish gives it; and, where Save and publish is offered, over
  // what screens have, as that pinned publish gives it: other drafts stay off screens.
  const preview = week(entries);
  const afterPublish = canPublish ? week(publishedEntries(entries)) : null;
  const raise = (afterPublish ?? preview)?.raise;
  // With no default yet, Save and publish waits for the person to choose one (#848).
  const unchosen =
    canPublish &&
    defaultUnchosen(
      d,
      playlists.some((p) => p.isDefault),
      everywhereAlways(d),
    );
  // "23:00–23:15 on Lobby": every day goes without saying in a sentence.
  const when = describeWhen(entryWhen(d)).replace(/^Every day, /, '');
  const reach = `${when === 'Always' ? '' : `${when} `}on ${aimWords(d, screens, groups)}`;
  const elsewhere = entryElsewhere(when, d.target === 'org' ? undefined : aimWords(d, screens, groups));
  // The playlist's spots that go with it when it has never been published.
  const firstSpots = playlist && !playlist.published ? spots.filter((s) => playlist.spotIds.includes(s.id) && !s.published) : [];

  // Enter in a field, Escape or ×: Done, which never loses an edit; only Discard changes does.
  function submit(e: SubmitEvent) {
    e.preventDefault();
    void closeEntry(orgId);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && void closeEntry(orgId)}>
      {/* Scroll padding the height of the stuck footer, so a field focused near the foot scrolls clear of it (#253). */}
      <DialogContent className="max-h-[90dvh] scroll-pb-56 overflow-y-auto sm:max-w-xl" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{isNew ? 'Schedule a playlist' : 'Change schedule entry'}</DialogTitle>
          <DialogDescription>
            Days and times are each screen's own, in its time zone. Changes save as a draft as you make them: Publish sends them.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid grid-cols-1 gap-4">
          <PlaylistField id={`${id}-playlist`} value={d.playlistId} playlists={playlists} onPick={(playlistId) => edit({ playlistId })} />
          {/* Near the top, where it is seen before Save and publish (#243). */}
          {canPublish &&
            (everywhereAlways(d) ? (
              <FirstDefaultNote playlists={playlists} playlistId={d.playlistId} action="Save and publish" />
            ) : (
              <FirstDefaultChoice
                playlists={playlists}
                playlistId={d.playlistId}
                reach={reach}
                elsewhere={elsewhere}
                value={d.firstDefault}
                onChange={(firstDefault) => edit({ firstDefault })}
                action="Save and publish"
                meanwhile="Done keeps the entry as a draft meanwhile."
              />
            ))}
          {canPublish && (
            <UnpublishedDefault playlists={playlists} checked={d.publishDefault === true} onChange={(publishDefault) => edit({ publishDefault })} />
          )}
          <TargetPicker label="Plays on" value={d} screens={screens} groups={groups} onPick={edit} />
          {preview && (
            <section aria-label="What this screen will play" className="grid min-w-0 gap-2 rounded-lg border bg-muted/40 px-3 py-2.5 text-sm wrap-anywhere">
              <p role="status">
                <span className="font-medium">This week, {screen?.name}:</span> {preview.text}
              </p>
              {afterPublish && afterPublish.text !== preview.text && (
                <p role="status">
                  <span className="font-medium">After Save and publish</span>, as screens have the rest (other drafts stay drafts): {afterPublish.text}
                </p>
              )}
              {raise && (
                <Button type="button" variant="outline" size="sm" className="justify-self-start" onClick={() => edit({ priority: raise.priority })}>
                  Raise priority above {raise.above}
                </Button>
              )}
            </section>
          )}
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Days</legend>
            {/* Some of seven: the segmented control as a multi-select (A2), spread to the dialog's width on a phone. */}
            <ToggleGroup type="multiple" value={d.days.map(String)} onValueChange={(days) => edit({ days: days.map(Number) })} className="w-full sm:w-fit">
              {DAYS.map(([day, short, long]) => (
                <ToggleGroupItem key={day} value={String(day)} className="min-w-0 flex-1 px-2 sm:min-w-12 sm:flex-none">
                  {/* Named "Monday" by hidden text, not aria-label: axe counts a label that does not contain the "Mon" shown as a mismatch. */}
                  <span aria-hidden>{short}</span>
                  <span className="sr-only">{long}</span>
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </fieldset>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Time of day</legend>
            <p className="text-xs text-muted-foreground">Leave both empty for all day. An end at or before the start runs past midnight.</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="From" type="time" value={d.from} onChange={(from) => edit({ from })} />
              <Field label="Until" type="time" value={d.to} onChange={(to) => edit({ to })} />
            </div>
          </fieldset>
          <fieldset className="grid gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">Dates</legend>
            <p className="text-xs text-muted-foreground">Leave empty to play every week.</p>
            <div className="grid grid-cols-2 gap-3">
              <Field label="First date" type="date" value={d.startDate} onChange={(startDate) => edit({ startDate })} />
              <Field label="Last date" type="date" value={d.endDate} onChange={(endDate) => edit({ endDate })} />
            </div>
          </fieldset>
          <div className="grid gap-1.5">
            <label htmlFor={`${id}-priority`} className="text-sm font-medium">
              Priority
            </label>
            <Input
              id={`${id}-priority`}
              type="number"
              min={0}
              max={99}
              step={1}
              value={d.priority}
              onChange={(e) => edit({ priority: Math.max(0, Math.min(99, Math.trunc(Number(e.target.value) || 0))) })}
              className="w-24"
              aria-describedby={`${id}-priority-help`}
            />
            <p id={`${id}-priority-help`} className="text-xs text-muted-foreground">
              Where entries overlap, the higher plays; on a tie, a screen's own entry, then its group's, then every screen's.
            </p>
          </div>
          {(error || problems.length > 0) && (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              {problems[0] ?? error}
              {stale ? (
                <Button type="button" variant="outline" size="sm" onClick={() => void reload(orgId)}>
                  <RotateCwIcon aria-hidden /> Reload
                </Button>
              ) : (
                // Refused for a reason it can say, or no answer: the edit is still here, and saves when tried again.
                state.kind === 'refused' &&
                !problems.length && (
                  <Button type="button" variant="outline" size="sm" onClick={() => void save(orgId)}>
                    Try again
                  </Button>
                )
              )}
            </div>
          )}
          {canPublish && playlist && (
            <p className="text-xs text-muted-foreground">
              Save and publish sends{' '}
              {playlist.published
                ? 'this entry alone: other drafts stay drafts.'
                : firstSpots.length
                  ? `${playlist.name}, ${firstSpots.length === 1 ? `its spot ${firstSpots[0]!.name}` : `its ${firstSpots.length} spots never published`} and this entry: none has been published.`
                  : `${playlist.name} and this entry: the playlist has never been published.`}
            </p>
          )}
          {/* Stuck to the dialog's foot (#253): on a phone its fields scroll, and Save would be below them. The negative margins span the dialog's padding. */}
          <DialogFooter className="sticky -bottom-6 -mx-6 -mb-6 items-center border-t bg-popover px-6 pt-4 pb-6">
            <p role="status" className="mr-auto text-xs text-muted-foreground">
              {saving && <LoaderCircleIcon className="mr-1 inline size-3 animate-spin" aria-hidden />}
              {saveWord(state)}
            </p>
            {loses ? (
              <Button type="button" variant="outline" onClick={discard}>
                Discard changes
              </Button>
            ) : (
              <Button type="submit" variant={canPublish ? 'outline' : 'default'}>
                Done
              </Button>
            )}
            {canPublish && (
              <Button type="button" disabled={saving || problems.length > 0 || unchosen} onClick={() => void saveAndPublish(orgId)}>
                Save and publish
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ label, type, value, onChange }: { label: string; type: 'time' | 'date'; value: string; onChange: (v: string) => void }) {
  const id = useId();
  return (
    <div className="grid gap-1 text-xs font-medium">
      <label htmlFor={id}>{label}</label>
      <Input
        id={id}
        type={type}
        step={type === 'time' ? 60 : undefined}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        // Block, not the field's flex: in a flex input Chrome draws its picker button after the typed part, mid-field;
        // in a block one, at the right, as a select's chevron is (#674 B6).
        className="block w-full tabular-nums"
      />
    </div>
  );
}
