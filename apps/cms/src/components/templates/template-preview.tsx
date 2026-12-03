/**
 * The version page's preview: the version's bundle on the real player, in an iframe at 1920 x 1080 (or 1080 x 1920),
 * scaled to the column. The store posts it the version's defaults (src/state/templates.ts).
 */
import { SCREEN_BOX, type Orientation } from '@signforge/contract';
import { useCallback } from 'react';
import { useHydrated } from '~/lib/hydrated';
import { useWidthRef } from '~/lib/measured';
import { PLAYER_URL } from '~/lib/preview';
import { useAppStore } from '~/state/provider';

export function TemplatePreview({ orgId, versionId, orientation, name }: { orgId: string; versionId: string; orientation: Orientation; name: string }) {
  const attach = useAppStore((s) => s.attachTemplatePreview);
  const measure = useAppStore((s) => s.measureTemplatePreview);
  const width = useAppStore((s) => s.templates.previewWidth);
  const status = useAppStore((s) => s.templates.preview);
  // The player says once that it is listening; a frame in the server's HTML could say it before the store hears.
  const hydrated = useHydrated();
  const size = SCREEN_BOX[orientation];
  const scale = width ? width / size.w : 0;

  const frameRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      const frame = el?.contentWindow;
      if (!frame) return;
      attach({ frame, orgId, versionId, orientation });
      return () => attach(null);
    },
    [attach, orgId, versionId, orientation],
  );
  const boxRef = useWidthRef(measure);

  return (
    <figure className="m-0 flex min-w-0 flex-col gap-1.5">
      <div
        ref={boxRef}
        className="relative w-full max-w-3xl overflow-hidden rounded-lg bg-letterbox ring-1 ring-border"
        style={{ aspectRatio: `${size.w} / ${size.h}`, maxWidth: orientation === 'portrait' ? '20rem' : undefined }}
      >
        {hydrated && (
          <iframe
            ref={frameRef}
            title={`${name}, as screens show it`}
            src={PLAYER_URL}
            width={size.w}
            height={size.h}
            className="absolute top-0 left-0 origin-top-left border-0"
            style={{ transform: `scale(${scale})`, visibility: width ? 'visible' : 'hidden' }}
          />
        )}
      </div>
      <figcaption role="status" aria-live="polite" className="text-meta text-muted-foreground">
        {status.error
          ? `The player could not show it: ${status.error}`
          : status.playing
            ? 'Preview ready: the version with its default values, a placeholder for each image and a date a week on, on the real player.'
            : 'Drawing…'}
      </figcaption>
    </figure>
  );
}
