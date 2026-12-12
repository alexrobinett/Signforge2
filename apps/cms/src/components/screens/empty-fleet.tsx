/**
 * The Screens page of an org with no screens (canvas board "Empty fleet", research idea 10): one
 * path, pairing, with the code input on the page. "Open a test screen" (a player in a browser tab,
 * M3-41) is its first step when given `testScreenHref`, and names the screen to pair "Test screen"
 * unless a name is typed already.
 */
import { ExternalLinkIcon } from 'lucide-react';
import type { GroupView } from '~/lib/screen-types';
import { useAppStore } from '~/state/provider';
import { PairScreenForm } from './pair-screen-form';

export function EmptyFleet({ groups, canManage, testScreenHref }: { groups: GroupView[]; canManage: boolean; testScreenHref?: string }) {
  const named = useAppStore((s) => s.screens.pairing.name !== '');
  const nameNewScreen = useAppStore((s) => s.nameNewScreen);
  return (
    <section aria-labelledby="empty-fleet" className="flex flex-wrap items-center gap-9 rounded-xl border bg-card p-5 sm:p-9">
      <div className="flex max-w-xl min-w-0 flex-[1_1_26rem] flex-col gap-6">
        <div className="space-y-2">
          <h2 id="empty-fleet" className="text-2xl font-semibold tracking-tight">
            See your first spot on a screen
          </h2>
          <p className="text-md leading-relaxed text-foreground/85">
            Turn on a screen with the SignForge player. It shows a pairing code; type it here and the screen is yours. A test screen in a browser tab runs the
            same player and pairs the same way.
          </p>
        </div>
        {canManage ? (
          <ol className="flex flex-col gap-6">
            {testScreenHref && (
              <li className="flex gap-3.5">
                <Step n={1} />
                <a
                  href={testScreenHref}
                  target="_blank"
                  // No window handle either way: the test screen shares this origin, and holds only its own credential.
                  rel="noopener noreferrer"
                  onClick={() => named || nameNewScreen('Test screen')}
                  data-slot="button"
                  data-variant="default"
                  className="inline-flex h-11 items-center gap-2 self-start rounded-lg bg-primary px-4 text-md font-semibold text-primary-foreground focus-visible:outline-hidden focus-visible:ring-3 focus-visible:ring-ring"
                >
                  Open a test screen <ExternalLinkIcon className="size-4" aria-hidden />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </li>
            )}
            <li className="flex gap-3.5">
              {testScreenHref && <Step n={2} />}
              <div className="min-w-0 flex-1">
                <PairScreenForm groups={groups} compact />
              </div>
            </li>
          </ol>
        ) : (
          <p className="text-sm text-muted-foreground">Ask an editor or owner of this organization to pair a screen.</p>
        )}
        <p className="border-t pt-4 text-sm leading-relaxed text-foreground/85">
          Pairing a real screen? You need a Raspberry Pi 4 with the SignForge image. It shows its code when it starts.
        </p>
      </div>

      <figure className="m-0 flex min-w-0 flex-[1_1_24rem] flex-col gap-2.5">
        <div className="overflow-hidden rounded-xl border border-border-strong bg-card">
          <div aria-hidden className="flex h-10 items-center gap-2.5 border-b bg-muted px-3 text-xs text-muted-foreground">
            <span className="rounded-md bg-card px-2.5 py-1">SignForge player</span>
            <span className="flex-1 truncate rounded-md bg-card px-2.5 py-1 font-mono">…/player/pair</span>
          </div>
          {/* An example, never a code: bullets no code has, so none can be copied from it into the form (#852). */}
          <div
            role="img"
            aria-label="Example: a screen showing its pairing code"
            className="relative flex aspect-video flex-col items-center justify-center gap-3 bg-stage text-stage-foreground"
          >
            <span className="absolute top-3 left-3 rounded-md bg-stage-control px-2 py-0.5 text-meta font-semibold text-stage-foreground">Example</span>
            <span className="text-md">Pair this screen</span>
            <span className="font-mono text-4xl font-semibold tracking-[0.08em] sm:text-5xl">••• •••</span>
            <span className="text-meta text-stage-muted-foreground">Enter this code in SignForge to add the screen</span>
          </div>
        </div>
        <figcaption className="text-meta text-muted-foreground">
          What a screen shows until it is paired. Each screen shows its own code: type the one on your screen. After pairing it plays what you publish to it,
          and appears here with its status.
        </figcaption>
      </figure>
    </section>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span aria-hidden className="grid size-7 flex-none place-items-center rounded-full bg-primary text-meta font-semibold text-primary-foreground">
      {n}
    </span>
  );
}
