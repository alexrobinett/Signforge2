import type { TemplateCheckName } from '@signforge/contract';
import { CircleCheckIcon, CircleXIcon, TriangleAlertIcon } from 'lucide-react';
import type { TemplateVersionView } from '~/lib/spots';

const CHECKS: Record<TemplateCheckName, string> = {
  manifest: 'The manifest is valid',
  'forbidden-css': 'No CSS the player forbids',
  size: 'Within the size limit',
  network: 'Asks for nothing from the network',
  'source-code': 'Source code uses nothing the sandbox forbids',
  scripts: 'Scripts are only what the player runs',
};

const kB = (bytes: number) => `${(bytes / 1000).toFixed(1)} kB`;
const ms = (n: number) => `${Math.round(n).toLocaleString('en')} ms`;

function Mark({ ok }: { ok: boolean }) {
  return ok ? (
    <CircleCheckIcon className="mt-0.5 size-4 shrink-0 text-status-online" aria-label="Passed" />
  ) : (
    <CircleXIcon className="mt-0.5 size-4 shrink-0 text-status-needs-you" aria-label="Failed" />
  );
}

/** What the server checked a version for when it was registered: the lint, then the render in the player's sandbox. */
export function CheckReport({ report }: { report: NonNullable<TemplateVersionView['checkReport']> }) {
  const { runtime } = report;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm">
        <strong className="font-semibold">{report.ok && (runtime?.ok ?? true) ? 'Every check passed.' : 'A check failed.'}</strong> Checked{' '}
        {new Date(report.checkedAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} · bundle {kB(report.bundleBytes)}.
      </p>
      <ul className="flex flex-col gap-2">
        {report.checks.map((c) => (
          <li key={c.check} className="flex items-start gap-2 text-sm">
            <Mark ok={c.ok} />
            <span>
              {CHECKS[c.check]}
              {c.problems.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                  {c.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </span>
          </li>
        ))}
      </ul>
      {report.warnings && report.warnings.length > 0 && (
        <div className="flex flex-col gap-1.5">
          <h3 className="inline-flex items-center gap-1.5 text-sm font-semibold">
            <TriangleAlertIcon className="size-4 text-status-updating" aria-hidden /> Warnings
          </h3>
          <ul className="list-disc pl-5 text-sm text-muted-foreground">
            {report.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      )}
      {runtime && (
        <div className="flex flex-col gap-2 border-t pt-4">
          <h3 className="flex items-start gap-2 text-sm font-semibold">
            <Mark ok={runtime.ok} /> Rendered with no network, in the player’s sandbox
          </h3>
          <p className="text-sm text-muted-foreground">
            {runtime.runner.browser} in {runtime.runner.image}
          </p>
          {runtime.problems.length > 0 && (
            <ul className="list-disc pl-5 text-sm">
              {runtime.problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
          <ul className="flex flex-col gap-1 text-sm">
            {runtime.renders.map((r) => (
              <li key={r.orientation}>
                <span className="font-medium capitalize">{r.orientation}</span> {r.viewport.width} × {r.viewport.height}:{' '}
                {r.readyMs === null ? 'never ready' : `ready in ${ms(r.readyMs)}`}
                {r.frames && `, ${r.frames.count} frames in the first second, the longest ${ms(r.frames.longestMs)}`}
              </li>
            ))}
          </ul>
          <p className="text-meta text-muted-foreground">
            The check took {ms(runtime.cost.checkMs)}, after {ms(runtime.cost.startMs)} to start its container.
          </p>
        </div>
      )}
    </div>
  );
}
