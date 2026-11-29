#!/bin/bash
# Installs the device release's tools into <dir>, each at a pinned version checked against its sha256:
#   ./device/release/tools.sh <dir>
# syft writes the SBOMs, grype scans them, and oras pushes the installer ISO to GHCR (docs/ci.md, "Device OS images").
set -euo pipefail

dir=${1:?usage: tools.sh <dir>}
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) arch=amd64 ;;
  Linux-aarch64) arch=arm64 ;;
  *) echo "tools.sh: Linux on x86_64 or arm64 only" >&2; exit 1 ;;
esac
mkdir -p "$dir"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

while read -r name repo version amd64 arm64; do
  sum=$amd64
  [ "$arch" = arm64 ] && sum=$arm64
  tarball=${name}_${version}_linux_$arch.tar.gz
  curl -fsSL --proto '=https' -o "$tmp/$tarball" "https://github.com/$repo/releases/download/v$version/$tarball"
  echo "$sum  $tmp/$tarball" | sha256sum -c --quiet
  tar -xzf "$tmp/$tarball" -C "$tmp" "$name"
  install -m 755 "$tmp/$name" "$dir/$name"
done <<'TOOLS'
syft anchore/syft 1.57.0 9c077a7d43029b3b13e98a8db720661e700c4d58db6352153a06395ae4a2a704 410cbfa0ae0f63246bc0057843760b1de2833cd23919e025e368fd7681308cdb
grype anchore/grype 0.121.2 9c8965ced9df657e5e851c14021bae838802f711edd7a48f9bc3c923a8d28f12 d7d2e160255b0f087280feabf6f213cf4c45d475690f3f1fe5dc336eb1037bf0
oras oras-project/oras 1.3.6 66fb0ad7206f3f6fa77ed5b552049d364ccf4b50b1684554f731f76302b52ca0 b84269e78dfc2d5329a4aab373da3200de95e6c138338cf6c66c10c0a3f248c1
TOOLS
