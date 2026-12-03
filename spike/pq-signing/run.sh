#!/bin/sh
# Every run behind RESULTS.md that needs no device: the contract's test manifest signed in the CI runner's distribution,
# then verified in Node, in workerd, in Python on the screens' two distributions, and by today's supervisor. Linux runs
# are Docker containers of the distributions' own packages, never pip's. Needs docker, jq, node, pnpm install.
#
#   sh spike/pq-signing/run.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../.." && pwd)
# Under $HOME: Colima, like Docker Desktop, shares it with its VM by default, and not macOS's $TMPDIR.
mkdir -p "$HOME/.cache"
out=$(mktemp -d "$HOME/.cache/pq-signing.XXXXXX")
jq -j .manifest "$repo/packages/contract/test/player-release/vector.json" > "$out/manifest.json"
in_docker() {
  image=$1
  shift
  docker run --rm -v "$repo:/repo:ro" -v "$out:/out" "$image" sh -c "$*"
}
apt='apt-get update -qq >/dev/null && apt-get install -y -qq openssl python3-cryptography >/dev/null 2>&1'
dnf='dnf -y -q install openssl python3-cryptography >/dev/null 2>&1'

echo "### Signer: GitHub's ubuntu-24.04 runner's distribution (the release workflow's today)"
in_docker ubuntu:24.04 "$apt && sh /repo/spike/pq-signing/sign.sh /out" || echo "(cannot sign ML-DSA-65 here)"
echo "### Signer: ubuntu-26.04"
in_docker ubuntu:26.04 "$apt && sh /repo/spike/pq-signing/sign.sh /out"
[ "$(cat "$out/signature")" = "$(jq -r .signature "$repo/packages/contract/test/player-release/vector.json")" ] &&
  echo "Ed25519 signature = the contract vector's"

echo "### Node, this machine"
node "$here/verify.mjs" "$out"
echo "### Node, the official node:26 image"
in_docker node:26 "node /repo/spike/pq-signing/verify.mjs /out"

echo "### workerd"
sh "$here/verify-workerd.sh" "$out"

echo "### Python, Debian 13 trixie (what Raspberry Pi OS Trixie builds on)"
in_docker debian:trixie "$apt && python3 -I /repo/spike/pq-signing/verify.py /out"
echo "### Python, Fedora 44 (the signage OS's base)"
in_docker fedora:44 "$dnf && python3 -I /repo/spike/pq-signing/verify.py /out"

echo "### Today's supervisor, on trixie, offered the dual-signed release"
in_docker debian:trixie "$apt && python3 -I /repo/spike/pq-signing/old_supervisor.py /out"
rm -rf "$out"
