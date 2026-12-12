/**
 * Before a publish from the Schedule's dialogs, when the org has no default playlist (#243): without
 * one no screen can be published to. When it has one never published (#393), the dialog says so and
 * publishes it too only if the person ticks that: nothing goes live they were not shown. An entry on every screen at all hours makes its playlist the
 * default as it publishes (the `publish` tool's `madeDefault`), and the dialog says so. For a takeover
 * or a narrower entry the person chooses the default, or none, from nothing preselected (owner, 2026-12-12, #848): its
 * playlist made the default unasked played at every other hour on every screen. Save and publish, or
 * Take over, waits for the choice and makes it the default first (`set_default_playlist`).
 */
import { useId } from 'react';
import { Select } from '~/components/ui/select';
import type { PlaylistView } from '~/lib/playlists';
import type { GroupView, ScreenView } from '~/lib/screen-types';

const BOX = 'min-w-0 rounded-md border border-status-updating bg-status-updating-muted px-3 py-2 text-sm text-status-updating-foreground wrap-anywhere';

/** For an entry on every screen at all hours: what its publish will do. */
export function FirstDefaultNote({ playlists, playlistId, action }: { playlists: PlaylistView[]; playlistId: string; action: string }) {
  const chosen = playlists.find((p) => p.id === playlistId);
  if (!chosen || playlists.some((p) => p.isDefault)) return null;
  return (
    <p className={BOX}>
      This organization has no default playlist yet. {action} makes <bdi>{chosen.name}</bdi> the default: every screen plays it when nothing is scheduled.
      Change it later with Play on every screen on another playlist.
    </p>
  );
}

/** Whom an entry is aimed at, in words, for `FirstDefaultChoice`'s `reach` and `elsewhere`: "every screen", a group's or a screen's name. */
export function aimWords(
  d: { target: 'org' | 'group' | 'screen'; groupId: string; screenId: string },
  screens: readonly Pick<ScreenView, 'id' | 'name'>[],
  groups: readonly Pick<GroupView, 'id' | 'name'>[],
): string {
  if (d.target === 'org') return 'every screen';
  if (d.target === 'group') return groups.find((g) => g.id === d.groupId)?.name ?? 'its group';
  return screens.find((s) => s.id === d.screenId)?.name ?? 'its screen';
}

/** The select's value until the person chooses (#848): no playlist id is "~". */
const UNCHOSEN = '~unchosen';

/**
 * For a takeover or a narrower entry, with no default yet: which playlist every screen plays when nothing is scheduled,
 * chosen by the person, never preselected (#848). The entry's own playlist is one choice among the rest, named as it; each
 * choice says what plays `elsewhere` (outside the entry's times and screens, in words) and what the entry plays, its `reach`.
 * `value` undefined: not chosen yet, and `action` waits for it.
 */
export function FirstDefaultChoice({
  playlists,
  playlistId,
  reach,
  elsewhere,
  value,
  onChange,
  action,
  meanwhile = '',
}: {
  playlists: PlaylistView[];
  /** The entry's own playlist. */
  playlistId: string;
  /** Where and when the entry plays, as "23:00–23:15 on Lobby". */
  reach: string;
  /** When and where the default plays instead, as "outside 23:00–23:15 on Lobby, and on every screen it does not reach" (`entryElsewhere`, `takeoverElsewhere`). */
  elsewhere: string;
  value: string | undefined;
  onChange: (playlistId: string) => void;
  action: string;
  /** What happens to the person's work while `action` waits, said after it. */
  meanwhile?: string;
}) {
  const id = useId();
  if (playlists.some((p) => p.isDefault)) return null;
  const own = playlists.find((p) => p.id === playlistId);
  const chosen = value ? playlists.find((p) => p.id === value) : undefined;
  const later = 'Change it later with Play on every screen on another playlist.';
  const outcome =
    value === undefined ? (
      `${action} waits for your choice.${meanwhile && ` ${meanwhile}`}`
    ) : !chosen ? (
      <>
        No screen plays anything until there is a default playlist, {own ? <bdi>{own.name}</bdi> : 'this entry'} included: it is published, and reaches no
        screen. Choose one later with Play on every screen on a playlist.
      </>
    ) : chosen.id === playlistId ? (
      <>
        <bdi>{chosen.name}</bdi> plays on every screen at every hour nothing else is scheduled: not only {reach}. {later}
      </>
    ) : (
      <>
        <bdi>{chosen.name}</bdi> plays on every screen when nothing else is scheduled; {own ? <bdi>{own.name}</bdi> : 'this entry'} plays {reach}. {later}
      </>
    );
  return (
    <div className={`grid gap-1.5 ${BOX}`}>
      <label htmlFor={id} className="font-medium">
        Default playlist
      </label>
      <p id={`${id}-help`}>
        This organization has no default playlist yet. Choose what every screen plays when nothing is scheduled: {elsewhere}. Until there is one, no screen
        plays anything.
      </p>
      <Select
        id={id}
        aria-describedby={`${id}-help ${id}-outcome`}
        value={value ?? UNCHOSEN}
        onValueChange={onChange}
        className="bg-background"
        options={[
          { value: UNCHOSEN, label: 'Choose a default…', disabled: true },
          ...playlists.map((p) => ({ value: p.id, label: p.id === playlistId ? `${p.name} (this entry's playlist)` : p.name })),
          { value: '', label: 'No default for now' },
        ]}
      />
      {/* Said as it changes: what plays where, once chosen. */}
      <p id={`${id}-outcome`} aria-live="polite">
        {outcome}
      </p>
    </div>
  );
}

/** When the default playlist was never published: say so, and publish it with this only if ticked (#393). */
export function UnpublishedDefault({ playlists, checked, onChange }: { playlists: PlaylistView[]; checked: boolean; onChange: (checked: boolean) => void }) {
  const current = playlists.find((p) => p.isDefault);
  if (!current || current.published) return null;
  return (
    <div className={`grid gap-1.5 ${BOX}`}>
      <p>
        <bdi>{current.name}</bdi> is the default playlist but is not published yet: screens get nothing when nothing is scheduled until it is.
      </p>
      <label className="flex items-center gap-2 font-medium">
        <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="size-4 accent-primary" />
        {/* One text run: as the label's own flex items, its words and the name were spaced by the gap (#674). */}
        <span>
          Publish <bdi>{current.name}</bdi> too, with its unpublished spots
        </span>
      </label>
    </div>
  );
}
