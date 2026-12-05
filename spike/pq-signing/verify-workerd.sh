#!/bin/sh
# Runs worker/ in workerd through the API's own wrangler (apps/api), once with the API's flags as they are and once with
# webcrypto_modern_algorithms, and posts <dir>/manifest.json, then the same with one byte added, with both signatures
# (sign.sh). Each answer says, per library and algorithm, whether the signature verified or why it could not be checked.
#
#   sh verify-workerd.sh <dir>
set -eu
here=$(cd "$(dirname "$0")" && pwd)
dir=$1
wrangler="$here/../../apps/api/node_modules/.bin/wrangler"
der() { openssl pkey -pubin -in "$1" -outform DER | openssl base64 -A; }
ed_key=$(der "$here/../../packages/contract/test/player-release/test-only.pub.pem")
pq_key=$(der "$here/keys/mldsa65.test-only.pub.pem")
cp "$dir/manifest.json" "$dir/tampered.json"
printf ' ' >> "$dir/tampered.json"
echo "wrangler $("$wrangler" --version)"
WRANGLER_DIR=$(cd "$here/../../apps/api/node_modules/wrangler" && pwd -P) node -e '
  const { createRequire } = require("node:module");
  const miniflare = createRequire(process.env.WRANGLER_DIR + "/package.json").resolve("miniflare/package.json");
  console.log("workerd", createRequire(miniflare)("workerd/package.json").version);'
port=8797
for config in wrangler.api-flags.jsonc wrangler.jsonc; do
  "$wrangler" dev --config "$here/worker/$config" --port $port --ip 127.0.0.1 > "$dir/wrangler.log" 2>&1 &
  pid=$!
  i=0
  until curl -s -o /dev/null "http://127.0.0.1:$port/"; do
    i=$((i + 1))
    [ $i -lt 60 ] || { cat "$dir/wrangler.log"; kill $pid; exit 1; }
    sleep 1
  done
  for body in manifest.json tampered.json; do
    echo "== $config, $body"
    curl -s -X POST --data-binary "@$dir/$body" "http://127.0.0.1:$port/" \
      -H "x-ed25519-key: $ed_key" -H "x-ed25519-signature: $(cat "$dir/signature")" \
      -H "x-mldsa65-key: $pq_key" -H "x-mldsa65-signature: $(cat "$dir/mldsa65-signature")" | jq -c .
  done
  kill $pid
  wait $pid 2>/dev/null || true
done
