#!/bin/bash
# The device release's security scan (docs/ci.md, "Security scans"), with syft and grype on PATH (tools.sh):
#
#   scan.sh sbom <syft source> <name> <dir>   the SBOM of an image's contents, <name>.spdx.json, and grype's report on
#                                             it, <name>.vulns.json and <name>.vulns.txt. Findings never fail it.
#   scan.sh count <name>.vulns.json           one line: what blocks promotion to stable in a report, and what does not.
#   scan.sh gate <name>.spdx.json...          fails when what blocks promotion is in any SBOM, against grype's
#                                             database as it is now.
#
# What blocks: a critical vulnerability in one of the distribution's own packages (rpm or deb) with a fix released,
# which a rebuild picks up. A match in a Go module or Python library inside a distribution's binary is reported, not
# blocking: its fix is upstream's, and reaches the image only when the distribution rebuilds that package.
set -euo pipefail

critical_fixed='[.matches[] | select(.vulnerability.severity == "Critical" and .vulnerability.fix.state == "fixed")]'
blocking="$critical_fixed | map(select(.artifact.type == \"rpm\" or .artifact.type == \"deb\"))"
# Raspberry Pi's Chromium is Debian's, rebuilt, with an epoch Debian's has not: 1:156.0.8078.114-1~deb13u1+rpt1 for
# Debian's 156.0.8078.114-1~deb13u1. The epoch sorts it after every Debian version, so grype would report nothing for
# the screen's most exposed program (seen: no match, where an older Chromium without the epoch has 2974). grype is
# given it as Debian's version; the SBOM kept with the release has the real one.
as_debian='(.packages[]? | select((.name | startswith("chromium")) and ((.versionInfo // "") | test("^1:.*\\+rpt[0-9]+$")))) |= (
  .versionInfo |= sub("^1:(?<v>.*)\\+rpt[0-9]+$"; .v)
  | .externalRefs |= map(if .referenceType == "purl" then .referenceLocator |= sub("@1%3A(?<v>[^?]*)%2Brpt[0-9]+"; "@\(.v)") else . end))'
matchable=$(mktemp)
trap 'rm -f "$matchable"' EXIT

case "${1:-}" in
  sbom)
    [ $# -eq 4 ] || { echo "usage: scan.sh sbom <syft source> <name> <dir>" >&2; exit 2; }
    source=$2 name=$3 dir=$4
    mkdir -p "$dir"
    syft scan "$source" --source-name "$name" -o "spdx-json=$dir/$name.spdx.json"
    jq "$as_debian" "$dir/$name.spdx.json" > "$matchable"
    grype "sbom:$matchable" -o "json=$dir/$name.vulns.json" -o "table=$dir/$name.vulns.txt"
    # One line per severity: how many have a fix released and how many do not.
    jq -r '.matches | group_by(.vulnerability.severity)[]
      | "\(.[0].vulnerability.severity): \(length), \([.[] | select(.vulnerability.fix.state == "fixed")] | length) with a fix"' \
      "$dir/$name.vulns.json"
    "$0" count "$dir/$name.vulns.json"
    ;;
  count)
    [ $# -eq 2 ] || { echo "usage: scan.sh count <vulns.json>" >&2; exit 2; }
    blocks=$(jq "$blocking | length" "$2") critical=$(jq "$critical_fixed | length" "$2") all=$(jq '.matches | length' "$2")
    echo "$blocks critical with a fix in the OS's packages (blocks stable), $((critical - blocks)) other critical with a fix, $all in all"
    ;;
  gate)
    shift
    [ $# -ge 1 ] || { echo "usage: scan.sh gate <sbom>..." >&2; exit 2; }
    grype db update
    blocked=0
    for sbom in "$@"; do
      jq "$as_debian" "$sbom" > "$matchable"
      report=$(GRYPE_DB_AUTO_UPDATE=false grype "sbom:$matchable" -o json)
      found=$(jq -r "$blocking | .[] | \"\(.vulnerability.id) \(.artifact.name) \(.artifact.version), fixed in \(.vulnerability.fix.versions | join(\" or \"))\"" <<< "$report")
      if [ -n "$found" ]; then
        blocked=1
        echo "$(basename "$sbom"): critical with a fix in the OS's packages:"
        echo "$found"
      else
        echo "$(basename "$sbom"): no critical with a fix in the OS's packages"
      fi
    done
    exit "$blocked"
    ;;
  *)
    echo "usage: scan.sh sbom <syft source> <name> <dir> | scan.sh count <vulns.json> | scan.sh gate <sbom>..." >&2
    exit 2
    ;;
esac
