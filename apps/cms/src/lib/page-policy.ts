/**
 * The response headers of the CMS's own pages, set by the root route and, framed by no one, by `/connect` and
 * `/sign-in`. Pages only: what `/api/*` and `/v1/*` hand on from the API, and static assets such as the player's,
 * keep their own.
 *
 * Scripts run from this origin or with the page's nonce, which start.ts's request middleware makes and the router
 * writes on every script it emits (`getRouter`). Styles may be inline: React writes `style` attributes. Pages frame
 * only this origin, the player at `/player/`, which runs templates and URL spots under its own policy (vite.config.ts).
 * They connect to this origin and, for uploads, to `uploads` (start.ts). A page may add sources to `connect`: the QR
 * code's page (`/pair`) asks any https server whether it is SignForge.
 */
export type PolicyContext = { nonce: string; uploads: string };

export function pageHeaders({ nonce, uploads }: PolicyContext, framedBy: "'self'" | "'none'", connect = '') {
  return {
    'Content-Security-Policy': [
      "default-src 'self'",
      `script-src 'self' 'nonce-${nonce}'`,
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      `connect-src 'self' ${uploads}${connect ? ` ${connect}` : ''}`,
      "frame-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      `frame-ancestors ${framedBy}`,
    ].join('; '),
    'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  };
}
