# @signforge/cli: `sf`

Run from the repo root with `pnpm exec tsx packages/cli/src/sf.ts <command>`. `src/sf.ts` has every command; run it with no arguments for the list.

## Pushing a template to your org

```sh
sf login --api <site>
sf template push templates/clock --api <site> --org <org id>
sf logout --api <site> [--org <org id>]
```

`<site>` is the SignForge site, where the CMS and `/mcp` are: `https://signforge.example`, or locally the address `pnpm --filter @signforge/cms dev` prints, with the API under `wrangler dev` beside it ([apps/cms/README.md](../../apps/cms/README.md#run-it-locally)). Registering an org template locally needs the runtime check running too ([apps/template-check/README.md](../../apps/template-check/README.md#locally)).

- **`sf login`** opens your browser at the site's consent page (`/connect`). Sign in if asked, pick the org and what the CLI may do there (reading is always on, drafting on by default), and press Allow. The browser comes back to the CLI on `127.0.0.1`, and the CLI prints the org's name and id. It is the first-party OAuth client `sf-cli`: a public client with no secret, a loopback redirect on a port the system picks, and PKCE (RFC 8252). It shows in Settings › Connected agents as SignForge CLI. If the browser does not open, the CLI prints the address to open.
- **Tokens** are kept in `~/.config/signforge/credentials.json`, mode 0600 in a 0700 folder, one sign-in per site and org. The CLI never prints them. An access token lasts an hour and is refreshed before a push when it has less than a minute left; the refresh token lasts 30 days and is replaced on each refresh. Signing in again to an org you are signed in to replaces that sign-in and revokes the old one.
- **`sf template push <dir> --org <id>`** builds the template locally (as `sf build` would) and sends it over `/mcp` as any agent does: `create_template_upload`, a PUT of each file the org does not hold, then `register_template_version`, which repeats the build's checks and runs the runtime check in your org's container. The version is a draft; a person approves it in the CMS (`--approve` is refused here). Every call is in the org's audit log as the agent, client `sf-cli`.
- **`sf logout`** revokes the refresh token at the site, which ends the connection in Settings, and forgets it. Without `--org` it signs out of every org at that site. A sign-in the site had already ended (signed out before, removed from the org, revoked in Settings) is simply forgotten. If the site does not answer, fails, or refuses for another reason (an unknown client, a proxy's error), that org's sign-in is kept and named so you can run it again; the other orgs are signed out all the same.
- **Sign in again.** A push with no sign-in for the org, after `sf logout`, or after the connection was revoked in Settings or the 30 days ran out, fails with `sign in again with sf login --api <site>`.

## Commands that still use the deploy secret

`sf push` (a build to a screen), `sf template push` without `--org` (a base template), `sf template seed` and `sf fonts push` call the API's temporary `/admin` routes with the `ADMIN_TOKEN` deploy secret, read from `SF_ADMIN_TOKEN`. `docs/backend-plan.md` (What replaces `/admin`) says when each goes.
