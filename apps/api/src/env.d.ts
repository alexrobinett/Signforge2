// worker-configuration.d.ts is generated from the `dev` environment (`pnpm types`); demo and prod
// have the same bindings, and ENVIRONMENT is typed as a string because it differs between them.
// Secrets and optional settings. `wrangler types` only sees wrangler.jsonc, so these are declared
// here; set them with `wrangler secret put` (see docs/tickets/M3-09-better-auth-and-organizations.md).
interface AuthSettings {
  /** Better Auth's signing secret, 32+ random bytes. Required outside dev. */
  AUTH_SECRET?: string;
  /** GitHub OAuth app. GitHub sign-in is offered only when both are set. */
  GITHUB_CLIENT_ID?: string;
  GITHUB_CLIENT_SECRET?: string;
  /** The CMS's origin, if it differs from the API's: trusted for auth, and where invitation links point. */
  CMS_ORIGIN?: string;
  /** Messages the API may send a UTC day, all mail together (src/email `BudgetedEmailSender`), 100 when unset. Not used in dev. */
  EMAIL_DAILY_LIMIT?: string;
}
/** Direct uploads to R2 by presigned PUT (src/uploads.ts). Unset in dev, which uses the local bucket's S3 API. */
interface UploadSettings {
  /** `https://<account>.r2.cloudflarestorage.com` */
  R2_S3_ENDPOINT?: string;
  /** The name of the bucket bound as BLOBS. */
  R2_BUCKET_NAME?: string;
  /** An R2 API token's S3 credentials, with write access to that bucket only. Secrets. */
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
  /** Dev only: the origin the browser reaches this Worker's `wrangler dev` on, for the local bucket's S3 API. Default: the request's. */
  LOCAL_S3_ORIGIN?: string;
}
/** The data-source poller (src/data). */
interface DataSourceSettings {
  /**
   * Encrypts feed URLs and alert channels' URLs and signing secrets at rest, and seals every list's cursors (src/data/cipher.ts,
   * #345), 32+ random bytes. Required outside dev, by any paginated list too, so an environment's first deploy must set it;
   * changing it loses every stored URL and secret, and every cursor given out.
   */
  DATA_SOURCE_KEY?: string;
  /** Dev only: where `find_places` searches instead of Open-Meteo's geocoding (src/data/places.ts). The CMS e2e points it at a stub. */
  GEOCODING_URL?: string;
  /** Dev only: the origin that answers every feed fetch, path and query kept (src/data/fetch.ts `feedGuards`). The CMS e2e points it at its file server. */
  FEED_STUB_URL?: string;
  /** New feed photos an org may queue in a day (src/data/feed-photos.ts `photoBudget`), 60 when unset. The demo sets more for its real-feed test. */
  FEED_PHOTOS_ORG_DAILY?: string;
  /** New feed photos one source may queue in a day, 30 when unset. */
  FEED_PHOTOS_SOURCE_DAILY?: string;
  /** Queue messages the feed photos may send a UTC day, across orgs, rechecks and retries too (#339), 500 when unset. */
  FEED_PHOTOS_QUEUE_DAILY?: string;
  /** Images transformations the feed photos may ask for a UTC month (src/data/feed-photos.ts `monthlyTransforms`, #500), 4,500 when unset. */
  IMAGES_MONTHLY_TRANSFORMS?: string;
}
/** Connected accounts (src/connectors). */
interface ConnectorSettings {
  /**
   * Encrypts connections' credentials (OAuth grants, API keys), pending PKCE verifiers and orgs' model keys at rest
   * (src/connectors/vault.ts), 32+ random bytes, separate from DATA_SOURCE_KEY. Required outside dev;
   * changing it loses every connection's credentials (each then needs reconnecting).
   */
  CONNECTION_KEY?: string;
  /** Google Calendar's OAuth client (src/connectors/google-calendar.ts), a web application in the owner's Google Cloud project. Unset: not offered. */
  GOOGLE_CALENDAR_CLIENT_ID?: string;
  /** Its client secret. A secret. */
  GOOGLE_CALENDAR_CLIENT_SECRET?: string;
  /**
   * Square's application id (src/connectors/square.ts), from the owner's Square Developer Console: a sandbox
   * application's starts `sandbox-`, and reaches Square's sandbox. Unset: Square is not offered.
   */
  SQUARE_APPLICATION_ID?: string;
  /** Its application secret, for the token endpoint and for revoking a seller's grant. A secret. */
  SQUARE_APPLICATION_SECRET?: string;
  /** The signature key of the application's webhook subscription (src/connectors/square-webhook.ts). A secret. Unset: webhooks are refused. */
  SQUARE_WEBHOOK_SIGNATURE_KEY?: string;
}
/** The built-in agent's model providers (src/agent). */
interface AgentSettings {
  /** Dev only: where the Anthropic adapter sends its requests instead of Anthropic's API (src/agent/provider.ts). The CMS e2e points it at a stub. */
  ANTHROPIC_BASE_URL?: string;
}
/** Reading agents' calls back (src/agents/calls.ts): Analytics Engine's SQL API. Unset in dev, which keeps its calls in the process. */
interface AgentCallSettings {
  /** The Cloudflare account the AGENT_CALLS dataset is in. */
  ANALYTICS_ACCOUNT_ID?: string;
  /** An API token with Account Analytics: Read, for the SQL API. A secret. Without it, a deployed environment shows no call numbers. */
  ANALYTICS_TOKEN?: string;
}
/** Pairing through a default pairing server (src/device/pairing.ts, docs/proposals/screen-server.md). */
interface PairingSettings {
  /**
   * The default pairing server's device API base, such as https://pair.example.com/v1/device: where `claim_screen` hands a
   * code this server does not know. Unset or empty: codes pair only here. The default pairing server itself leaves it unset.
   */
  PAIR_DIRECTORY?: string;
  /**
   * This server's device API base as screens reach it, such as https://signage.example.com/v1/device: the address a
   * handoff names for the screen to collect its credential at. Required with `PAIR_DIRECTORY`. Configured, never read
   * from a request, so a server reached at two hostnames sends every screen to the same one.
   */
  DEVICE_API?: string;
  /**
   * What members of other servers see this server called when they pair a screen with it from a QR code's page
   * (`GET /v1/device/identity`), shown beside its host. Up to 60 characters. Unset: SignForge.
   */
  SERVER_NAME?: string;
}
interface Env extends AuthSettings, UploadSettings, DataSourceSettings, ConnectorSettings, AgentSettings, AgentCallSettings, PairingSettings {}
declare namespace Cloudflare {
  interface Env extends AuthSettings, UploadSettings, DataSourceSettings, ConnectorSettings, AgentSettings, AgentCallSettings, PairingSettings {}
}
