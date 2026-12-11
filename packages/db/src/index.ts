/**
 * `@signforge/db`: the D1 schema and the only code allowed to query tenant tables.
 *
 * Handlers get a `scoped(db, orgId)` and nothing else. The table objects in `./schema` are not
 * exported, and `test/boundary.test.ts` fails if anything outside this package imports them.
 */
import type * as s from './schema';

export {
  brandStateOf,
  handedInPollKey,
  scoped,
  LABEL_LIMITS,
  NotInOrgError,
  type OrgScope,
  type NewRow,
  type PlaceSource,
  type RowPatch,
  type RolloutCount,
} from './scoped';
export { imagesMonth, imagesTransformsUsed, takeImagesTransforms } from './images-usage';
export { countReached, type CountWindow, expireLimitCounts, giveBackCount, takeCount } from './limit-counts';
export { platform, PlayerReleaseRefused, releaseRow, type PlatformScope } from './platform';
export { newId } from './ids';
export { whatRefused, StaleVersionError, type CommitRefusal, type Staged, type Write } from './writes';
export { published, draftChanged, contentJson, type DraftRow, type PublishedPlaylist } from './drafts';
export { findDeviceScreen, type DeviceScreen, type ScreenRelease } from './device';
export { claimDueDataSources, findConnections, findPushSources, othersHoldGrant } from './poller';
export { PUSH_FORMATS } from './schema';
export {
  collectPairing,
  handOffPairing,
  openHandoffCodes,
  pairingStatus,
  startPairing,
  PAIRING_TTL_MS,
  type PairingCollected,
  type PairingStatus,
} from './pairing';
export { findMembership, isLastOwnerRefusal, memberOrgNames, memberships, organizationExists, orgMembers, startingOrg } from './members';
export {
  AGENT_GRANT_IDLE_MS,
  agentGrantForToken,
  FIRST_PARTY_CLIENT_IDS,
  grantOfToken,
  liveAgentGrant,
  pruneUnconsentedClients,
  refreshTokenStored,
  UNCONSENTED_CLIENT_MS,
} from './agent-grants';
export { refuseStuckSubmissions, SUBMISSION_BUILD_MS } from './template-submissions';
export { findAlertWork, findUnfinishedRollouts, type AlertWork } from './alerts';
export {
  AUDIT_ROWS_PER_RUN,
  DEFAULT_AUDIT_RETENTION_DAYS,
  expireAlertDeliveries,
  expirePublishRequests,
  expireAuditRows,
  expiredFeedImages,
  expireIdempotencyKeys,
  pendingFeedImageDeletes,
} from './retention';
export {
  DEFAULT_PHOTO_BUDGET,
  DELETE_LEASE_MS,
  DeleteInFlightError,
  type Delivery,
  FAIL_WAIT_MS,
  FEED_IMAGE_DELETE_GRACE_MS,
  FEED_IMAGE_TTL_MS,
  HOLD_MS,
  NEW_PER_ORG_PER_DAY,
  NEW_PER_SOURCE_PER_DAY,
  PHOTOS_PER_SOURCE,
  type PhotoBudget,
  type PhotoRead,
  photoRead,
  type PollPhotos,
  RECHECK_MS,
  RETRY_MS,
} from './feed-photos';
export { alertChannelsOf, claimDueAlertDeliveries, settleAlertDeliveries, type AttemptResult } from './deliveries';

// Row shapes, as types only.
export type Screen = typeof s.screens.$inferSelect;
export type ScreenGroup = typeof s.screenGroups.$inferSelect;
export type ScreenCredential = typeof s.screenCredentials.$inferSelect;
export type Asset = typeof s.assets.$inferSelect;
export type AssetRendition = typeof s.assetRenditions.$inferSelect;
export type Template = typeof s.templates.$inferSelect;
export type TemplateVersion = typeof s.templateVersions.$inferSelect;
export type TemplateSubmission = typeof s.templateSubmissions.$inferSelect;
export type SpotRow = typeof s.spots.$inferSelect;
export type PlaylistRow = typeof s.playlists.$inferSelect;
export type AgentGrantRow = typeof s.agentGrants.$inferSelect;
export type PublishRequestRow = typeof s.publishRequests.$inferSelect;
export type ScheduleEntryRow = typeof s.scheduleEntries.$inferSelect;
export type Publish = typeof s.publishes.$inferSelect;
export type DataSourceRow = typeof s.dataSources.$inferSelect;
export type DataSnapshotRow = typeof s.dataSnapshots.$inferSelect;
export type FeedImageRow = typeof s.feedImages.$inferSelect;
export type AuditEntry = typeof s.auditLog.$inferSelect;
export type PlatformAuditEntry = typeof s.platformAuditLog.$inferSelect;
export type PlayCountRow = typeof s.playCounts.$inferSelect;
export type OrgSettings = typeof s.orgSettings.$inferSelect;
export type BrandKitRow = typeof s.brandKits.$inferSelect;
export type BrandAssignment = typeof s.brandAssignments.$inferSelect;
export type AlertChannelRow = typeof s.alertChannels.$inferSelect;
export type AiProviderRow = typeof s.orgAiProviders.$inferSelect;
export type AlertDeliveryRow = typeof s.alertDeliveries.$inferSelect;
export { nothingDue, orgsWithStorageDue, rollbackOpen, STORAGE_GRACE_MS, STORAGE_LEASE_MS, type StorageDue, type StoredManifest } from './storage';
