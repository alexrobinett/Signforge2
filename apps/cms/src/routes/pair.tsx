/**
 * The page a screen's QR code opens on its default pairing server, `/pair?code=X#token=Y` (#797), signed out. The head
 * script has taken the token out of the address before this runs (src/lib/pair-link.ts). The member says which
 * SignForge their organisation is on: this one goes on to the Screens page here, another is typed, checked and
 * confirmed by its host before the code goes there (src/state/pair.ts). Opened again after the code went to another
 * server, it says where.
 */
import { createFileRoute } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { ArrowLeftIcon, CheckCircle2Icon, LoaderCircleIcon, MonitorIcon, SendIcon, ServerIcon, TriangleAlertIcon } from 'lucide-react';
import { type ReactNode, type SubmitEvent, useId } from 'react';
import { Logo } from '~/components/logo';
import { Alert, AlertDescription } from '~/components/ui/alert';
import { Button } from '~/components/ui/button';
import { choiceVariants } from '~/components/ui/choice';
import { Input } from '~/components/ui/input';
import { Label } from '~/components/ui/label';
import { useHydrated } from '~/lib/hydrated';
import { pageHeaders } from '~/lib/page-policy';
import { normaliseCode, PAIRING_CODE_LENGTH } from '~/lib/pair-link';
import { useAppStore } from '~/state/provider';

export const Route = createFileRoute('/pair')({
  validateSearch: (search: Record<string, unknown>): { code?: string } => (typeof search.code === 'string' ? { code: search.code } : {}),
  // Never framed, and it may ask any https server whether it is SignForge (src/lib/pair-server.ts `checkServer`).
  headers: () => {
    const policy = getGlobalStartContext()?.policy;
    return policy && { ...pageHeaders(policy, "'none'", 'https:'), 'X-Frame-Options': 'DENY' };
  },
  head: () => ({ meta: [{ title: 'Pair a screen · SignForge' }] }),
  component: PairPage,
});

function PairPage() {
  const code = normaliseCode(Route.useSearch().code ?? '');
  // What the page shows depends on this phone (its remembered server, the tab's token), which the server can't see.
  const hydrated = useHydrated();
  return (
    <div className="flex min-h-dvh flex-col items-center gap-5 bg-background px-4 py-10 text-foreground sm:py-12">
      <Logo />
      <main className="flex w-full max-w-[520px] flex-col gap-5 rounded-xl border bg-card p-5 sm:p-7">
        <div className="flex items-center gap-3.5">
          <span aria-hidden className="flex size-9 flex-none items-center justify-center rounded-lg bg-foreground text-background">
            <MonitorIcon className="size-4" />
          </span>
          <div className="flex flex-col gap-0.5">
            <h1 className="text-2xl font-semibold tracking-tight">Pair this screen</h1>
            {code.length === PAIRING_CODE_LENGTH ? (
              <span className="text-sm text-muted-foreground">
                Code <span className="font-mono font-semibold tracking-wider text-foreground">{`${code.slice(0, 3)} ${code.slice(3)}`}</span>
              </span>
            ) : null}
          </div>
        </div>
        {code.length !== PAIRING_CODE_LENGTH ? (
          <p className="text-sm text-muted-foreground">This page opens from the QR code on a screen. Scan the code the screen shows again.</p>
        ) : hydrated ? (
          <PairSteps code={code} />
        ) : (
          <Waiting text="Checking this code…" />
        )}
      </main>
    </div>
  );
}

function Waiting({ text }: { text: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <LoaderCircleIcon className="size-4 animate-spin" aria-hidden />
      {text}
    </p>
  );
}

function PairSteps({ code }: { code: string }) {
  const status = useAppStore((s) => s.pair.status);
  const step = useAppStore((s) => s.pair.step);
  const pending = useAppStore((s) => s.pair.pending);
  const error = useAppStore((s) => s.pair.error);

  if (status.is === 'looking') return <Waiting text="Checking this code…" />;
  if (status.is === 'sent')
    return (
      <Outcome icon={<SendIcon className="size-4" />} title="Sent to another SignForge">
        This code went to the SignForge whose device API is at <strong className="font-mono break-all text-foreground">{status.host}</strong>. A member there
        may still be finishing pairing it. To pair the screen somewhere else, remove it there, then scan the new code the screen shows.
      </Outcome>
    );
  if (status.is === 'paired')
    return (
      <Outcome icon={<CheckCircle2Icon className="size-4" />} title="Paired here">
        This screen is paired on this SignForge. Find it on the Screens page.
      </Outcome>
    );
  if (status.is === 'closed')
    return (
      <Outcome icon={<TriangleAlertIcon className="size-4" />} title="This code is no longer open">
        Codes last 15 minutes. If the screen shows a new code, scan its QR code again.
      </Outcome>
    );
  if (pending === 'leave') return <Waiting text="Opening your SignForge…" />;
  return (
    <>
      {step === 'choose' ? <Choose code={code} /> : step === 'address' ? <Address code={code} /> : <Confirm code={code} />}
      {/* One live region, always there, so a refusal is announced. */}
      <div role="alert" className="empty:-mt-5">
        {error ? (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
      </div>
    </>
  );
}

function Outcome({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div role="status" className="flex flex-col gap-2">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <span aria-hidden>{icon}</span>
        {title}
      </h2>
      <p className="text-sm leading-relaxed text-muted-foreground">{children}</p>
    </div>
  );
}

function Choose({ code }: { code: string }) {
  const here = useAppStore((s) => s.pair.here);
  const remembered = useAppStore((s) => s.pair.remembered);
  const choosing = useAppStore((s) => s.pair.choosing);
  const pending = useAppStore((s) => s.pair.pending);
  const pairHere = useAppStore((s) => s.pairHere);
  const chooseAnotherServer = useAppStore((s) => s.chooseAnotherServer);
  const pairWithRemembered = useAppStore((s) => s.pairWithRemembered);
  const useDifferentServer = useAppStore((s) => s.useDifferentServer);
  const busy = pending !== null;

  if (remembered && !choosing)
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-muted-foreground">
          Last time, this phone paired a screen with {remembered === here ? 'this SignForge' : 'another SignForge'}.
        </p>
        <ServerFacts host={remembered} hostLabel="Your server" />
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="lg" className="flex-[1_1_12rem]" aria-disabled={busy} onClick={busy ? undefined : () => void pairWithRemembered(code)}>
            {pending === 'check' ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : null}
            Pair with this server
          </Button>
          <Button type="button" variant="outline" size="lg" className="flex-[1_1_10rem]" aria-disabled={busy} onClick={busy ? undefined : useDifferentServer}>
            Use a different server
          </Button>
        </div>
      </div>
    );

  const choice = choiceVariants({ className: 'flex w-full items-start gap-3 rounded-lg p-4 text-left' });
  return (
    <div className="flex flex-col gap-3">
      <h2 className="font-semibold">Which SignForge is your organisation on?</h2>
      <button type="button" className={choice} aria-disabled={busy} onClick={busy ? undefined : () => pairHere(code)}>
        <MonitorIcon className="mt-0.5 size-4 flex-none" aria-hidden />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">This SignForge</span>
          <span className="text-meta break-all text-muted-foreground">
            Your organisation signs in at <span className="font-mono">{here}</span>.
          </span>
        </span>
      </button>
      <button type="button" className={choice} aria-disabled={busy} onClick={busy ? undefined : chooseAnotherServer}>
        <ServerIcon className="mt-0.5 size-4 flex-none" aria-hidden />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold">Another SignForge</span>
          <span className="text-meta text-muted-foreground">Your organisation runs its own, or uses one at another address.</span>
        </span>
      </button>
    </div>
  );
}

function Address({ code }: { code: string }) {
  const id = useId();
  const address = useAppStore((s) => s.pair.address);
  const pending = useAppStore((s) => s.pair.pending);
  const typeServerAddress = useAppStore((s) => s.typeServerAddress);
  const checkServerAddress = useAppStore((s) => s.checkServerAddress);
  const backToChoices = useAppStore((s) => s.backToChoices);
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    void checkServerAddress(code);
  };
  return (
    <form className="flex flex-col gap-3" onSubmit={submit} noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={id}>Your organisation’s SignForge address</Label>
        <Input
          id={id}
          type="text"
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="url"
          placeholder="signage.example.com"
          value={address}
          onChange={(e) => typeServerAddress(e.target.value)}
          aria-describedby={`${id}-hint`}
          autoFocus
        />
        <span id={`${id}-hint`} className="text-meta text-muted-foreground">
          Only the address is checked first. The code goes there once you confirm.
        </span>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="lg" onClick={backToChoices}>
          <ArrowLeftIcon aria-hidden />
          Back
        </Button>
        <Button type="submit" size="lg" aria-disabled={pending !== null}>
          {pending === 'check' ? <LoaderCircleIcon className="animate-spin" aria-hidden /> : null}
          Continue
        </Button>
      </div>
    </form>
  );
}

function Confirm({ code }: { code: string }) {
  const server = useAppStore((s) => s.pair.server);
  const sendToServer = useAppStore((s) => s.sendToServer);
  const backToChoices = useAppStore((s) => s.backToChoices);
  if (!server) return null;
  return (
    <div className="flex flex-col gap-4">
      <h2 className="text-lg leading-snug font-semibold">Pair this screen with this server?</h2>
      <ServerFacts name={server.name} host={server.host} hostLabel="Address" />
      <p className="flex gap-2.5 rounded-lg border border-status-updating bg-status-updating-muted px-3.5 py-3 text-sm leading-snug text-status-updating-foreground">
        <TriangleAlertIcon className="mt-0.5 size-4 flex-none" aria-hidden />
        <span>
          Only continue if <span className="font-mono font-semibold break-all">{server.host}</span> is your organisation’s SignForge. Whoever runs it will
          control what this screen shows.
        </span>
      </p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" size="lg" onClick={backToChoices}>
          <ArrowLeftIcon aria-hidden />
          Back
        </Button>
        <Button type="button" size="lg" onClick={() => sendToServer(code)}>
          Pair with this server
        </Button>
      </div>
    </div>
  );
}

/**
 * Which server, in full: its name quoted, and its host on a line of its own, wrapped anywhere, so a long host is never
 * cut short and a name that reads as a host can't run into the real one.
 */
function ServerFacts({ name, host, hostLabel }: { name?: string; host: string; hostLabel: string }) {
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 rounded-lg border bg-muted/40 px-3.5 py-3 text-sm">
      {name === undefined ? null : (
        <>
          <dt className="text-muted-foreground">Name</dt>
          <dd className="break-words">
            “<bdi>{name}</bdi>”
          </dd>
        </>
      )}
      <dt className="text-muted-foreground">{hostLabel}</dt>
      <dd className="font-mono font-semibold break-all">{host}</dd>
    </dl>
  );
}
