import { environmentManager, QueryClient } from '@tanstack/react-query';
import { createRouter } from '@tanstack/react-router';
import { getGlobalStartContext } from '@tanstack/react-start';
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query';
import { PageSkeleton } from './components/pending';
import { parseSearch, stringifySearch } from './lib/pair-link';
import { RouteError } from './components/route-error';
import { retryUnlessRedirect } from './queries/retry';
import { routeTree } from './routeTree.gen';
import { StoreProvider } from './state/provider';
import { createAppStore } from './state/store';

/**
 * Called once per request on the server and once per page in the browser, so each gets its own
 * store and its own Query cache (server data, docs/research/cms-data-layer.md).
 */
export function getRouter() {
  // Query's own retries (three in the browser, none on the server), less a redirect's. Loaders'
  // reads (`queryClient.query`) take them too: any default `retry` replaces their none.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { staleTime: 10_000, retry: environmentManager.isServer() ? 0 : retryUnlessRedirect(3) } },
  });
  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // A QR code's `?code=` is read as the address has it, never as JSON (src/lib/pair-link.ts).
    parseSearch,
    stringifySearch,
    defaultPreload: 'intent',
    // The page's script nonce (start.ts); in the browser the router reads it back from the page.
    ssr: { nonce: pageNonce() },
    defaultErrorComponent: RouteError,
    // A page still loading past 300 ms shows its skeleton (#376), for at least 300 ms so it does not flash.
    defaultPendingComponent: PageSkeleton,
    defaultPendingMs: 300,
    defaultPendingMinMs: 300,
    // biome-ignore lint/correctness/noComponentHookFactories: made once per router, so its identity never changes and nothing remounts.
    Wrap: ({ children }) => <StoreProvider store={store}>{children}</StoreProvider>,
  });
  const store = createAppStore({ router, queryClient });
  setupRouterSsrQueryIntegration({ router, queryClient });
  return router;
}

/**
 * Start also builds a router outside any request, only to resolve a server function's redirect: there the context
 * read throws, and no page is rendered, so no nonce is needed.
 */
function pageNonce() {
  try {
    return getGlobalStartContext()?.policy.nonce;
  } catch {
    return undefined;
  }
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof getRouter>;
  }
}
