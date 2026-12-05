import { createCsrfMiddleware, createMiddleware, createStart } from '@tanstack/react-start';
import { env } from 'cloudflare:workers';
import type { PolicyContext } from './lib/page-policy';
import { tabOrgHeaders } from './lib/tab-org';
import { refusalAdapter } from './lib/tools';

/** A server function called from the browser names the tab's org, which `callApi` passes on to the API (#129). */
const tabOrg = createMiddleware({ type: 'function' }).client(async ({ next }) => next({ headers: await tabOrgHeaders() }));

/**
 * What each page's headers need (src/lib/page-policy.ts): a fresh script nonce, and where uploads go, R2's S3 API, or
 * in dev the local API's, on a loopback port.
 */
const pagePolicy = createMiddleware().server(({ next }) => {
  // The generated Env is dev's, where ENVIRONMENT is the literal 'dev'; deployed it is 'demo' or 'prod'.
  const environment: string = env.ENVIRONMENT;
  const policy: PolicyContext = {
    nonce: btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))),
    uploads: environment === 'dev' ? 'http://localhost:* http://127.0.0.1:*' : 'https://*.r2.cloudflarestorage.com',
  };
  return next({ context: { policy } });
});

export const startInstance = createStart(() => ({
  // Start's own default, which a start file replaces: server functions answer same-origin requests only.
  requestMiddleware: [createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === 'serverFn' }), pagePolicy],
  functionMiddleware: [tabOrg],
  serializationAdapters: [refusalAdapter],
}));
