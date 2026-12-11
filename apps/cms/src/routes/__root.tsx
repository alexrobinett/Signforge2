import type { QueryClient } from '@tanstack/react-query';
import { PendingBar } from '~/components/pending';
import { createRootRouteWithContext, HeadContent, Outlet, Scripts, useRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import type { ReactNode } from 'react';
import { useHydrated } from '~/lib/hydrated';
import { pageHeaders } from '~/lib/page-policy';
import { pairLinkScript } from '~/lib/pair-link';
import { themeScript } from '~/lib/theme';
import styles from '~/styles.css?url';

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  head: () => ({
    meta: [
      { charSet: 'utf-8' },
      { name: 'viewport', content: 'width=device-width, initial-scale=1' },
      { title: 'SignForge' },
      { name: 'description', content: 'Manage the screens, content and schedules of your digital signage.' },
      { name: 'color-scheme', content: 'light dark' },
    ],
    links: [
      { rel: 'stylesheet', href: styles },
      { rel: 'icon', href: '/favicon.svg', type: 'image/svg+xml' },
    ],
  }),
  headers: () => {
    const policy = getGlobalStartContext()?.policy;
    return policy && pageHeaders(policy, "'self'");
  },
  component: () => (
    <RootDocument>
      <Outlet />
    </RootDocument>
  ),
  notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
  // `data-hydrated` tells tests (and anything else) when clicks reach React: before it, the page is
  // the server's HTML and a menu button does nothing.
  const hydrated = useHydrated();
  const nonce = useRouter().options.ssr?.nonce;
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* First of all: a QR code's pairing token leaves the address before the router can copy it anywhere (src/lib/pair-link.ts). */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: pairLinkScript is a constant, not user input. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: pairLinkScript }} />
        {/* Before first paint, so the page never flashes the wrong theme. */}
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: themeScript is a constant in this file, not user input. */}
        <script nonce={nonce} dangerouslySetInnerHTML={{ __html: themeScript }} />
        <HeadContent />
      </head>
      <body className="min-h-dvh" data-hydrated={hydrated ? '' : undefined}>
        <PendingBar />
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center p-6 text-center">
      <div className="space-y-3">
        <p className="text-sm font-medium text-primary">404</p>
        <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
        <p className="text-muted-foreground">
          <a className="font-medium text-primary underline-offset-4 hover:underline" href="/">
            Back to the dashboard
          </a>
        </p>
      </div>
    </main>
  );
}
