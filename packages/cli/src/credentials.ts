/**
 * Where `sf login` keeps its tokens: `~/.config/signforge/credentials.json`, mode 0600 in a 0700
 * folder, one login per API and org. Written whole to a file beside it and renamed over it, so a
 * reader never sees half a file and the mode holds from the first byte.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';

const login = z.object({
  orgName: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  /** When the access token stops working, in ms since the epoch. */
  expiresAt: z.number(),
});
export type Login = z.infer<typeof login>;

/** Logins by the API's origin, then by org id. */
const logins = z.record(z.string(), z.record(z.string(), login));
type Logins = z.infer<typeof logins>;

const DEFAULT_CREDENTIALS = join(homedir(), '.config', 'signforge', 'credentials.json');

/** The API as the store keys it: its origin, so `http://host:8787/` and `http://host:8787` are one. */
export const apiKey = (api: string) => new URL(api).origin;

export class CredentialStore {
  constructor(readonly path = DEFAULT_CREDENTIALS) {}

  private read(): Logins {
    return existsSync(this.path) ? logins.parse(JSON.parse(readFileSync(this.path, 'utf8'))) : {};
  }

  private write(all: Logins) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    // mkdirSync's mode applies only to a folder it creates: one already there may be open to others.
    chmodSync(dirname(this.path), 0o700);
    const next = `${this.path}.${process.pid}.tmp`;
    writeFileSync(next, `${JSON.stringify(all, null, 2)}\n`, { mode: 0o600 });
    // writeFileSync's mode applies only to a file it creates, and the umask may narrow it: set it outright.
    chmodSync(next, 0o600);
    renameSync(next, this.path);
  }

  get(api: string, orgId: string): Login | undefined {
    return this.read()[apiKey(api)]?.[orgId];
  }

  /** The API's logins, by org id. */
  list(api: string): Record<string, Login> {
    return this.read()[apiKey(api)] ?? {};
  }

  set(api: string, orgId: string, value: Login) {
    const all = this.read();
    all[apiKey(api)] = { ...all[apiKey(api)], [orgId]: value };
    this.write(all);
  }

  delete(api: string, orgId: string) {
    const all = this.read();
    const { [orgId]: _gone, ...rest } = all[apiKey(api)] ?? {};
    if (Object.keys(rest).length) all[apiKey(api)] = rest;
    else delete all[apiKey(api)];
    this.write(all);
  }
}
