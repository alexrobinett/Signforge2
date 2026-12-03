#!/bin/sh
# Signs <dir>/manifest.json as the release workflow's `publish` job would, with only the openssl command: Ed25519 (as
# today) and ML-DSA-65, each over the file's bytes exactly (-rawin), with the spike's test-only keys. Writes
# <dir>/signature and <dir>/mldsa65-signature, standard base64. The Ed25519 key is the contract's test-only one.
#
#   sh sign.sh <dir>
set -eu
here=$(cd "$(dirname "$0")" && pwd)
vector=$here/../../packages/contract/test/player-release
dir=$1
openssl version
openssl pkeyutl -sign -rawin -inkey "$vector/test-only.key.pem" -in "$dir/manifest.json" -out "$dir/signature.bin"
openssl base64 -A -in "$dir/signature.bin" > "$dir/signature"
echo "Ed25519: signed"
openssl pkeyutl -sign -rawin -inkey "$here/keys/mldsa65.test-only.key.pem" -in "$dir/manifest.json" -out "$dir/mldsa65-signature.bin"
openssl base64 -A -in "$dir/mldsa65-signature.bin" > "$dir/mldsa65-signature"
echo "ML-DSA-65: signed, $(wc -c < "$dir/mldsa65-signature.bin" | tr -d ' ') bytes, $(wc -c < "$dir/mldsa65-signature" | tr -d ' ') base64 characters"
