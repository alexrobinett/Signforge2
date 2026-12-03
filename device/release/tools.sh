#!/bin/bash
# Installs syft and grype into <dir>, each at a pinned version checked against its sha256 (docs/ci.md, "Device OS
# image"):
#   ./device/release/tools.sh <dir>
# Linux for CI; macOS on Apple silicon to run the scan by hand.
set -euo pipefail

dir=${1:?usage: tools.sh <dir>}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) platform=linux_amd64 ;;
  Linux-aarch64) platform=linux_arm64 ;;
  Darwin-arm64) platform=darwin_arm64 ;;
  *) echo "tools.sh: Linux on x86_64 or arm64, or macOS on arm64, only" >&2; exit 1 ;;
esac
mkdir -p "$dir"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

while read -r name repo version file sum; do
  [ "$file" = "$platform" ] || continue
  tarball=${name}_${version}_$platform.tar.gz
  curl -fsSL --proto '=https' -o "$tmp/$tarball" "https://github.com/$repo/releases/download/v$version/$tarball"
  echo "$sum  $tmp/$tarball" | shasum -a 256 -c --quiet
  tar -xzf "$tmp/$tarball" -C "$tmp" "$name"
  install -m 755 "$tmp/$name" "$dir/$name"
done <<'TOOLS'
syft anchore/syft 1.57.2 linux_amd64 ad92bd3ec1b94a3df01d4d0aec199afa9c42b72e86da436ff5f837914d32706b
syft anchore/syft 1.57.2 linux_arm64 8efe605309c98798e1ee0cffdcf8c05ca26819b4cd44c0b03650f1e963e9bdb6
syft anchore/syft 1.57.2 darwin_arm64 38afbcc03a9d9afac2d7572432fd2c435e051e03930582ea90f4710ffb515224
grype anchore/grype 0.122.1 linux_amd64 f1ba7e2917ee1395618de20a98da0aa7c0fb1788927797651047c50502a37538
grype anchore/grype 0.122.1 linux_arm64 819e5be3d9516432fedb7b6b56df7306c3a16607606dfc05826eefbb00e471da
grype anchore/grype 0.122.1 darwin_arm64 8bbb3c01695d1e954875cf9f7403c5d3cdb652caf763867955fad520e3cd6c00
TOOLS
