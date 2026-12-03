/**
 * The template catalogue (docs/proposals/cms-ui.md): approving or retiring a version, and the version page's
 * preview, a one-spot manifest of the version's defaults on the real player in an iframe, compiled in the browser
 * as the spot editor's stage is (`compilePreview`) and posted through the preview channel.
 *
 * A draft version plays on no screen, so a publish refuses a spot on one; the preview is of the bundle, not a
 * publish, so it compiles the version as approved. Only a person may approve (`set_template_version_status`).
 *
 * A spot is refused until each image has an asset and each date is picked, and no default fits every template, so
 * the preview stands in as the template check does (apps/template-check's runner): a placeholder image, posted with
 * the draft, and a date a week on, within the field's range.
 */
import { DEFAULT_FIT, sampleData } from '@signforge/compiler/draft';
import { PREVIEW_PROTOCOL, type Orientation, type TemplateManifest } from '@signforge/contract';
import { Sha256 } from '@signforge/player-core/sha256';
import type { AssetView } from '~/lib/assets';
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

/** The image every image field shows in the preview: a picture frame, drawn at any size. */
const PLACEHOLDER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900"><rect width="1600" height="900" fill="#d4d4d8"/>' +
  '<path d="M560 640l180-220 130 150 90-100 140 170z" fill="#a1a1aa"/><circle cx="1000" cy="330" r="60" fill="#a1a1aa"/></svg>';
const placeholderSha = new Sha256().update(new TextEncoder().encode(PLACEHOLDER_SVG)).hex();
const placeholderSize = new TextEncoder().encode(PLACEHOLDER_SVG).length;
const placeholderRendition = (orientation: Orientation) => ({
  orientation,
  sha256: placeholderSha,
  size: placeholderSize,
  type: 'image/svg+xml',
  width: null,
  height: null,
  sample: null,
});
const PLACEHOLDER: AssetView = {
  id: 'template-preview-image',
  name: 'Placeholder',
  kind: 'image',
  status: 'verified',
  sha256: placeholderSha,
  type: 'image/svg+xml',
  size: placeholderSize,
  width: null,
  height: null,
  durationMs: null,
  renditions: [placeholderRendition('landscape'), placeholderRendition('portrait')],
  createdAt: 0,
  updatedAt: 0,
  usageCount: 0,
};

/**
 * The version's sample data with a date for each date or datetime it leaves unpicked, a week after `now` and moved
 * into the field's range, so a countdown counts down; and the placeholder for each image field.
 */
function standIns(m: TemplateManifest, now: Date): { data: Record<string, unknown>; assets: Record<string, string> } {
  const data = sampleData(m);
  const assets: Record<string, string> = {};
  const day = new Date(now.getTime() + 7 * 86_400_000).toISOString().slice(0, 10);
  for (const [name, def] of Object.entries(m.fields)) {
    if (def.type === 'image') assets[name] = PLACEHOLDER.id;
    if ((def.type === 'date' || def.type === 'datetime') && def.default === undefined && !data[name]) {
      const sample = def.type === 'date' ? day : `${day}T18:00`;
      data[name] = def.min !== undefined && sample < def.min ? def.min : def.max !== undefined && sample > def.max ? def.max : sample;
    }
  }
  return { data, assets };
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
      const { data, assets } = standIns(version.manifest, new Date());
      const result = await compilePreview({
        spot,
        draft: {
          name: version.manifest.name,
          templateVersionId: version.id,
          durationMs: version.manifest.duration.defaultMs,
          data,
          assets,
          bindings: {},
          assetId: null,
          fit: DEFAULT_FIT,
          url: '',
        },
        versions: new Map([[version.id, { ...version, status: 'approved' }]]),
        preview: preview.preview,
        timezone: preview.timezone,
        assets: [PLACEHOLDER],
        orientation: t.orientation,
        live: false,
      });
      // A player that moved on to another version, or away, is not sent this one's.
      if (target !== t) return;
      if (!result.manifest) {
        templates((s) => ({ ...s, preview: { playing: false, error: `the compiler refused it (${result.problems.join('; ')})` } }));
        return;
      }
      const files = Object.values(assets).length ? { [placeholderSha]: new Blob([PLACEHOLDER_SVG], { type: 'image/svg+xml' }) } : {};
      t.frame.postMessage({ sfPreview: PREVIEW_PROTOCOL, type: 'draft', manifest: result.manifest, files, data: [] }, location.origin);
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
      // A player already listening (its frame kept, another version or orientation) is posted at once; a new one says when it listens.
      if (next) void draw(next);
    },

    measureTemplatePreview: (previewWidth) => templates((t) => (t.previewWidth === previewWidth ? t : { ...t, previewWidth })),
  };
};
