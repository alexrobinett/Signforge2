/**
 * The preview channel as the CMS speaks it (M3-36, contract `PREVIEW_PROTOCOL`): the player build
 * the CMS serves for previews, and what that player says back. The spot and playlist editors'
 * stage and the brand kit's previews use it.
 */
import { PREVIEW_PROTOCOL, parseTemplateFit, type TemplateFit } from '@signforge/contract';

/** The player build at /player/ (apps/cms README), taking drafts posted from this origin. */
export const PLAYER_URL = '/player/index.html?source=preview';

/** A field its template reports drawn below this share of its size is shrunk too far to read well: the editor warns (#456). */
export const FIT_FLOOR = 0.6;

/** What the player says over the preview channel (contract `PreviewPlayerMessage`), read field by field. */
export function playerMessage(
  data: unknown,
):
  | { type: 'listening' }
  | { type: 'playing'; spot: string | null }
  | { type: 'error'; message: string }
  | { type: 'fit'; spot: string; fit: TemplateFit }
  | undefined {
  if (typeof data !== 'object' || data === null || !('sfPreview' in data) || data.sfPreview !== PREVIEW_PROTOCOL || !('type' in data)) return undefined;
  if (data.type === 'listening') return { type: 'listening' };
  if (data.type === 'playing') return { type: 'playing', spot: 'spot' in data && typeof data.spot === 'string' ? data.spot : null };
  if (data.type === 'error')
    return { type: 'error', message: 'message' in data && typeof data.message === 'string' ? data.message : 'The player could not show it.' };
  if (data.type === 'fit' && 'spot' in data && typeof data.spot === 'string') {
    const fit = parseTemplateFit(data);
    return fit.ok ? { type: 'fit', spot: data.spot, fit: fit.value } : undefined;
  }
  return undefined;
}
