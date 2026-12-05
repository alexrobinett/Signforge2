#!/bin/sh
# Prints the CMS's generated Wrangler config (apps/cms/dist/server/wrangler.json) as
# apps/cms/deploy/wrangler.demo.expected.json holds it: keys sorted, and the two paths the Cloudflare Vite plugin
# records as absolute (configPath, userConfigPath) written relative to the checkout when they are this checkout's
# apps/cms/wrangler.jsonc. Run from the repository root. Any other value stays as it is, so it shows as a difference.
#
#   sh scripts/cms-deploy-config.sh apps/cms/dist/server/wrangler.json
set -eu
jq -S --arg config "$(pwd -P)/apps/cms/wrangler.jsonc" '
  def relative: if . == $config then "apps/cms/wrangler.jsonc" else . end;
  .configPath |= relative | .userConfigPath |= relative' "${1:?generated wrangler.json}"
