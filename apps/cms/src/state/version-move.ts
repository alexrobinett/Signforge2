/**
 * Version moves (#451, GLOSSARY.md): a spot's draft moved to another approved version of its template.
 *
 * In the spot editor, picking a version puts the spot on a move being chosen (`moving`): the form and the stage
 * show the draft on that version, as the server's `save_spot` would make it (`movePreview`, the compiler's
 * `planMove`), with what it drops and what the version still asks for. Fields edited meanwhile edit the move.
 * Use version puts it in the spot's versioned draft and saves it now, version and content in one save; Cancel
 * leaves the draft as it was. Cancel, or picking another version, asks first when the move was edited, since those edits
 * go with it (#667).
 *
 * On the Spots list, a bulk move takes every spot on one version to another: each whose move fits is moved, one
 * `save_spot` at the version read, each a draft change; the others are listed with the fields each needs.
 */
import { overviewKey } from '~/lib/overview';
import { movePreview, movingAsks, versionsById, draftOf, type SpotDraft } from '~/lib/spots';
import { callTool, toolMessage } from '~/lib/tools';
import { spotKeys, spotQuery, spotsQuery, templatesQuery } from '~/queries/spots';
import { spotShown } from './spot-editor';
import type { SliceCreator } from './store';

/** A move being chosen in the editor: the draft on the version picked, and what the move drops, by label. */
interface Moving {
  orgId: string;
  edit: SpotDraft;
  /** The edit as the move made it: another is the person's, which Cancel asks before discarding. */
  planned: SpotDraft;
  dropped: string[];
  /** The question before edits made during the move go: open for the version picked instead, the spot's own for Cancel. */
  asking: string | null;
}

/** A bulk move from one version to another, and how it went: the spots that could not move, with why. */
interface BulkMove {
  from: string;
  to: string;
  pending: boolean;
  moved: number;
  left: { spotId: string; name: string; needs: string[]; error: string | null }[];
}

interface VersionMoveState {
  /** By spot id. */
  moving: Record<string, Moving>;
  /** The spot whose picker Change version… opened, a move not yet picked: the banner shows for it with no newer version. */
  choosing: string | null;
  bulk: BulkMove | null;
}

export interface VersionMoveSlice {
  versionMove: VersionMoveState;
  /** Change version…: the banner's picker, for a move to any approved version, an older one too (#667). */
  chooseSpotVersion: (spotId: string) => void;
  /** Picks a version for the spot's draft: a move to choose, or, at its own version, none. */
  pickSpotVersion: (orgId: string, spotId: string, templateVersionId: string) => void;
  /** An edit of the draft while its move is being chosen. */
  editSpotMove: (spotId: string, change: (d: SpotDraft) => SpotDraft) => void;
  /** Cancel: ends the move, or, when it was edited, asks first. */
  cancelSpotMove: (spotId: string) => void;
  /** The answer to Cancel's question: keep editing the move, or discard it and its edits. */
  keepSpotMove: (spotId: string) => void;
  discardSpotMove: (spotId: string) => void;
  /** Use version: the move goes into the spot's draft and is saved now. */
  useSpotVersion: (orgId: string, spotId: string) => Promise<void>;
  /** Moves every spot on version `from` to `to` whose move fits; lists the rest. */
  moveSpots: (orgId: string, from: string, to: string) => Promise<void>;
  closeBulkMove: () => void;
}

export const createVersionMoveSlice: SliceCreator<VersionMoveSlice> = (set, get, { queryClient }) => {
  const moves = (change: (m: VersionMoveState) => VersionMoveState) => set((s) => ({ versionMove: change(s.versionMove) }));
  const versions = (orgId: string) => versionsById(queryClient.getQueryData(templatesQuery(orgId).queryKey)?.templates ?? []);
  const without = (moving: Record<string, Moving>, spotId: string) => Object.fromEntries(Object.entries(moving).filter(([id]) => id !== spotId));
  // A move ended, or Cancel before one was picked: the picker Change version… opened closes too.
  const end = (m: VersionMoveState, spotId: string) => ({ ...m, moving: without(m.moving, spotId), choosing: m.choosing === spotId ? null : m.choosing });

  return {
    versionMove: { moving: {}, choosing: null, bulk: null },

    chooseSpotVersion: (spotId) => moves((m) => ({ ...m, choosing: spotId })),

    pickSpotVersion(orgId, spotId, templateVersionId) {
      const spot = queryClient.getQueryData(spotQuery(orgId, spotId).queryKey);
      if (!spot) return;
      const was = get().versionMove.moving[spotId];
      if (was?.edit.templateVersionId === templateVersionId) return;
      // Another version starts again from the draft, so the edits made during this move go with it.
      if (was && was.edit !== was.planned) {
        moves((m) => ({ ...m, moving: { ...m.moving, [spotId]: { ...was, asking: templateVersionId } } }));
        return;
      }
      // Its own version: no move, the picker still open.
      if (templateVersionId === spot.templateVersionId) {
        moves((m) => ({ ...m, moving: without(m.moving, spotId) }));
        get().redrawStage();
        return;
      }
      const all = versions(orgId);
      const from = all.get(spot.templateVersionId ?? '');
      const to = all.get(templateVersionId);
      if (!from || !to) return;
      // From the draft as the page shows it, its unsaved edit included: the move keeps it.
      const { edit, dropped } = movePreview(spotShown(get().spotEditor, orgId, spot) ?? draftOf(spot), spot.sampleFields, from, to);
      moves((m) => ({ ...m, moving: { ...m.moving, [spotId]: { orgId, edit, planned: edit, dropped, asking: null } } }));
      get().redrawStage();
    },

    editSpotMove(spotId, change) {
      const was = get().versionMove.moving[spotId];
      if (!was) return;
      moves((m) => ({ ...m, moving: { ...m.moving, [spotId]: { ...was, edit: change(was.edit) } } }));
      get().redrawStage();
    },

    cancelSpotMove(spotId) {
      const was = get().versionMove.moving[spotId];
      const own = was && queryClient.getQueryData(spotQuery(was.orgId, spotId).queryKey)?.templateVersionId;
      if (was && own && was.edit !== was.planned) moves((m) => ({ ...m, moving: { ...m.moving, [spotId]: { ...was, asking: own } } }));
      else get().discardSpotMove(spotId);
    },

    keepSpotMove(spotId) {
      const was = get().versionMove.moving[spotId];
      if (was) moves((m) => ({ ...m, moving: { ...m.moving, [spotId]: { ...was, asking: null } } }));
    },

    discardSpotMove(spotId) {
      const was = get().versionMove.moving[spotId];
      const own = was && queryClient.getQueryData(spotQuery(was.orgId, spotId).queryKey)?.templateVersionId;
      const next = was?.asking && was.asking !== own ? was.asking : null;
      moves((m) => (next ? { ...m, moving: without(m.moving, spotId) } : end(m, spotId)));
      // The question was asked for another version: its move starts from the draft.
      if (was && next) get().pickSpotVersion(was.orgId, spotId, next);
      else get().redrawStage();
    },

    async useSpotVersion(orgId, spotId) {
      const was = get().versionMove.moving[spotId];
      if (!was || was.orgId !== orgId) return;
      get().editSpot(orgId, spotId, () => was.edit);
      moves((m) => end(m, spotId));
      await get().saveSpotDraft(spotId);
    },

    async moveSpots(orgId, from, to) {
      moves((m) => ({ ...m, bulk: { from, to, pending: true, moved: 0, left: [] } }));
      const all = versionsById((await queryClient.query(templatesQuery(orgId))).templates);
      const [source, target] = [all.get(from), all.get(to)];
      // Read now: each move is held to the version read, so one edited since is refused, not overwritten.
      const spots = (await queryClient.query({ ...spotsQuery(orgId), staleTime: 0 })).spots.filter((s) => s.templateVersionId === from);
      let moved = 0;
      const left: BulkMove['left'] = [];
      for (const spot of spots) {
        const needs = source && target ? movingAsks(movePreview(draftOf(spot), spot.sampleFields, source, target).edit, target) : [];
        if (needs.length) {
          left.push({ spotId: spot.id, name: spot.name, needs, error: null });
          continue;
        }
        try {
          const saved = (await callTool('save_spot', { spotId: spot.id, templateVersionId: to, ifVersion: spot.version })).spot;
          queryClient.setQueryData(spotKeys.one(orgId, spot.id), saved);
          moved += 1;
        } catch (err) {
          left.push({ spotId: spot.id, name: spot.name, needs: [], error: toolMessage(err) });
        }
      }
      moves((m) => ({ ...m, bulk: { from, to, pending: false, moved, left } }));
      await queryClient.invalidateQueries({ queryKey: spotKeys.all(orgId), exact: true });
      void queryClient.invalidateQueries({ queryKey: overviewKey(orgId) });
    },

    closeBulkMove: () => moves((m) => ({ ...m, bulk: null })),
  };
};
