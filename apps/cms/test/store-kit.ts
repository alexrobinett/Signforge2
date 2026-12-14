// What the store tests of a slice whose tools are stubbed share: the org they act in, a Query client
// whose invalidations are watched, and the toasts as sonner holds them.
import { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { vi } from 'vitest';
import type { PlaylistView } from '../src/lib/playlists';

export const ORG = 'org_1';

/** A Query client, and the invalidations made on it. */
export function watchedQueries() {
  const queryClient = new QueryClient();
  return { queryClient, invalidated: vi.spyOn(queryClient, 'invalidateQueries') };
}

/** The toast titled `title` as sonner holds it. */
export const toastTitled = (title: string) => toast.getToasts().find((t) => 'title' in t && t.title === title);

/** A playlist as the playlist tools return it, named by its id, with a cut and nothing published. */
export const playlistView = (id: string, version: number, spotIds: string[]): PlaylistView => ({
  id,
  name: id,
  transition: { type: 'cut' },
  spotIds,
  version,
  isDefault: false,
  published: false,
  draftChanged: true,
  publishedSpotCount: 0,
  publishedAt: null,
  createdAt: 0,
  updatedAt: 0,
});

/** The stage's iframe, its box in the page's view (top left, 600 by 400), and how many drafts it was posted. */
export function stageFrame() {
  let posted = 0;
  const frame = {
    postMessage: () => void (posted += 1),
    frameElement: { getBoundingClientRect: () => ({ top: 0, left: 0, bottom: 400, right: 600 }) },
  } as unknown as Window;
  return { frame, posted: () => posted };
}
