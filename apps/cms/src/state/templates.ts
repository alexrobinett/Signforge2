/**
 * The template catalogue (docs/proposals/cms-ui.md): approving or retiring a version, and the version page's
 * preview, a one-spot manifest of the version's defaults on the real player in an iframe, compiled in the browser
 * as the spot editor's stage is (`compilePreview`) and posted through the preview channel.
 *
 * A draft version plays on no screen, so a publish refuses a spot on one; the preview is of the bundle, not a
 * publish, so it compiles the version as approved. Only a person may approve (`set_template_version_status`).
 */
import { DEFAULT_FIT, sampleData } from '@signforge/compiler/draft';
import { PREVIEW_PROTOCOL, type Orientation } from '@signforge/contract';
import { playerMessage } from '~/lib/preview';
import { compilePreview, versionsById } from '~/lib/spots';
import { callTool, toolMessage } from '~/lib/tools';
import { spotPreviewQuery, templatesQuery } from '~/queries/spots';
import type { SliceCreator } from './store';

/** The preview's player and the version it plays: from the preview component, which reads them from the page. */
export interface TemplatePreviewTarget {
  frame: Window;
  orgId: string;
  versionId: string;
  orientation: Orientation;
}

interface TemplatesState {
  /** The version whose status change is on its way. While one is, another is ignored. */
  pending: string | null;
  /** Why the last status change was refused, for the version it was for. */
  actionError: { versionId: string; text: string } | null;
  /** What the player last said about the preview: whether it plays, and what went wrong. */
  preview: { playing: boolean; error: string | null };
  /** The width the preview has on the page, for scaling the screen to fit; null until measured. */
  previewWidth: number | null;
}

export interface TemplatesSlice {
  templates: TemplatesState;
  /** Approves a draft version, or retires an approved one, then reads the catalogue again. */
  setVersionStatus: (orgId: string, versionId: string, status: 'approved' | 'retired') => Promise<void>;
  /** The preview's iframe and the version it plays; null when it unmounts. */
  attachTemplatePreview: (target: TemplatePreviewTarget | null) => void;
  measureTemplatePreview: (width: number) => void;
}

const initial: TemplatesState = { pending: null, actionError: null, preview: { playing: false, error: null }, previewWidth: null };

export const createTemplatesSlice: SliceCreator<TemplatesSlice> = (set, get, { queryClient }) => {
  const templates = (change: (t: TemplatesState) => TemplatesState) => set((s) => ({ templates: change(s.templates) }));
  let target: TemplatePreviewTarget | null = null;
  let hearing = false;

  async function draw(t: TemplatePreviewTarget) {
    try {
      const [{ templates: all }, preview] = await Promise.all([
        queryClient.query(templatesQuery(t.orgId)),
        queryClient.query(spotPreviewQuery(t.orgId, { orientation: t.orientation, templateVersionId: t.versionId })),
      ]);
      const version = versionsById(all).get(t.versionId);
      if (!version) return;
      const spot = { id: 'template-preview', name: version.manifest.name, kind: 'template' } as const;
      const result = await compilePreview({
        spot,
        draft: {
          name: version.manifest.name,
          templateVersionId: version.id,
          durationMs: version.manifest.duration.defaultMs,
          data: sampleData(version.manifest),
          assets: {},
          bindings: {},
          assetId: null,
          fit: DEFAULT_FIT,
          url: '',
        },
        versions: new Map([[version.id, { ...version, status: 'approved' }]]),
        preview: preview.preview,
        timezone: preview.timezone,
        assets: [],
        orientation: t.orientation,
        live: false,
      });
      // A player that moved on to another version, or away, is not sent this one's.
      if (target !== t) return;
      if (!result.manifest) {
        templates((s) => ({ ...s, preview: { playing: false, error: `the compiler refused it (${result.problems.join('; ')})` } }));
        return;
      }
      t.frame.postMessage({ sfPreview: PREVIEW_PROTOCOL, type: 'draft', manifest: result.manifest, data: [] }, location.origin);
    } catch (err) {
      if (target === t) templates((s) => ({ ...s, preview: { playing: false, error: `what it needs did not load (${toolMessage(err)})` } }));
    }
  }

  /** What the preview's player says. Only the attached frame, on this origin, is listened to. */
  const hear = (e: MessageEvent) => {
    if (e.origin !== location.origin || !target || e.source !== target.frame) return;
    const msg = playerMessage(e.data);
    if (msg?.type === 'listening') void draw(target);
    else if (msg?.type === 'playing') templates((s) => ({ ...s, preview: { playing: true, error: null } }));
    else if (msg?.type === 'error') templates((s) => ({ ...s, preview: { playing: false, error: msg.message } }));
  };

  return {
    templates: initial,

    async setVersionStatus(orgId, versionId, status) {
      if (get().templates.pending !== null) return;
      templates((t) => ({ ...t, pending: versionId, actionError: null }));
      try {
        await callTool('set_template_version_status', { templateVersionId: versionId, status });
        await queryClient.invalidateQueries({ queryKey: templatesQuery(orgId).queryKey, exact: true });
      } catch (err) {
        templates((t) => ({ ...t, actionError: { versionId, text: toolMessage(err) } }));
      } finally {
        templates((t) => ({ ...t, pending: null }));
      }
    },

    attachTemplatePreview(next) {
      // Called from a ref callback, so only in the browser; the listener is added once.
      if (next && !hearing) {
        window.addEventListener('message', hear);
        hearing = true;
      }
      target = next;
      templates((t) => ({ ...t, preview: { playing: false, error: null } }));
    },

    measureTemplatePreview: (previewWidth) => templates((t) => (t.previewWidth === previewWidth ? t : { ...t, previewWidth })),
  };
};
