/**
 * The modules a test that runs the app store imports and never reaches: the page's server functions and the tab's org
 * header need a running app, and the Worker's bindings a Worker. The oracle config sets it up for every oracle file;
 * a unit test imports it before what it tests.
 */
import { vi } from 'vitest';

vi.mock('~/lib/tab-org', () => ({ tabOrgHeaders: async () => ({}) }));
vi.mock('~/server/playlists.functions', () => ({ getPlaylists: vi.fn(), getPlaylist: vi.fn() }));
vi.mock('~/server/spots.functions', () => ({ getBrandKits: vi.fn(), getSpot: vi.fn(), getSpotPreview: vi.fn(), getSpots: vi.fn(), getTemplates: vi.fn() }));
vi.mock('~/server/assets.functions', () => ({ getAssets: vi.fn() }));
vi.mock('cloudflare:workers', () => ({ env: {} }));
