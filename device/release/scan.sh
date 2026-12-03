#!/bin/bash
# The signage OS image's vulnerability scan (docs/ci.md, "Device OS image"), with syft and grype on PATH (tools.sh):
#
#   scan.sh report <image>@sha256:<digest> <dir>   reads the image from its registry and writes its SBOM,
#                                                  signforge-os.spdx.json; grype's report on it, signforge-os.vulns.json
#                                                  and .vulns.txt; and summary.md, also printed. Findings never fail it.
#   scan.sh gate <vulns.json>                      fails when the report holds what blocks promotion to :stable.
#   scan.sh fixable <vulns.json>                   prints one line per critical or high with a fix in a Fedora package,
#                                                  which a rebuild picks up; nothing when there is none.
#
# What blocks: a critical in one of Fedora's own packages (an rpm) with a fix released, since a rebuild picks it up.
# A match in a Go module or Python library inside a Fedora binary is reported, not blocking: its fix is upstream's,
# and reaches the image only when Fedora rebuilds that package.
set -euo pipefail

# One match per vulnerability and package version: grype reports one per copy, as podman's Go modules in each binary.
matches='(.matches | unique_by([.vulnerability.id, .artifact.type, .artifact.name, .artifact.version]))'
fixed="${matches}[] | select(.vulnerability.fix.state == \"fixed\")"
blocking="[$fixed | select(.vulnerability.severity == \"Critical\" and .artifact.type == \"rpm\")]"
line='"\(.vulnerability.severity) \(.vulnerability.id) \(.artifact.name) \(.artifact.version), fixed in \(.vulnerability.fix.versions | join(" or "))"'

case "${1:-}" in
  report)
    [ $# -eq 3 ] && [[ $2 == *@sha256:* ]] || { echo "usage: scan.sh report <image>@sha256:<digest> <dir>" >&2; exit 2; }
    image=$2 dir=$3
    mkdir -p "$dir"
    syft scan "registry:$image" -q --source-name "$image" -o "spdx-json=$dir/signforge-os.spdx.json"
    grype "sbom:$dir/signforge-os.spdx.json" -q -o "json=$dir/signforge-os.vulns.json" -o "table=$dir/signforge-os.vulns.txt"
    jq -r --arg image "$image" "
      ($blocking | length) as \$blocks
      | \"### \(\$image)\",
        \"\",
        \"| Severity | Matches | With a fix |\",
        \"| --- | ---: | ---: |\",
        ($matches | group_by(.vulnerability.severity)
          | sort_by(.[0].vulnerability.severity as \$s | [\"Critical\", \"High\", \"Medium\", \"Low\", \"Negligible\", \"Unknown\"] | index(\$s))[]
          | \"| \(.[0].vulnerability.severity) | \(length) | \([.[] | select(.vulnerability.fix.state == \"fixed\")] | length) |\"),
        \"\",
        (if \$blocks > 0 then \"**\(\$blocks) critical with a fix in Fedora's packages: blocks promotion to :stable.**\"
         else \"No critical with a fix in Fedora's packages: nothing blocks promotion to :stable.\" end),
        \"\",
        \"#### Critical and high with a fix\",
        \"\",
        \"| Severity | Vulnerability | Package | Type | Installed | Fixed in |\",
        \"| --- | --- | --- | --- | --- | --- |\",
        ([$fixed | select(.vulnerability.severity == \"Critical\" or .vulnerability.severity == \"High\")]
          | sort_by(.vulnerability.severity, .artifact.name)[]
          | \"| \(.vulnerability.severity) | \(.vulnerability.id) | \(.artifact.name) | \(.artifact.type) | \(.artifact.version) | \(.vulnerability.fix.versions | join(\", \")) |\")
    " "$dir/signforge-os.vulns.json" | tee "$dir/summary.md"
    ;;
  gate)
    [ $# -eq 2 ] || { echo "usage: scan.sh gate <vulns.json>" >&2; exit 2; }
    found=$(jq -r "${blocking}[] | $line" "$2")
    if [ -n "$found" ]; then
      echo "Critical with a fix in Fedora's packages; rebuild before promoting:"
      echo "$found"
      exit 1
    fi
    echo "No critical with a fix in Fedora's packages"
    ;;
  fixable)
    [ $# -eq 2 ] || { echo "usage: scan.sh fixable <vulns.json>" >&2; exit 2; }
    jq -r "[$fixed | select(.artifact.type == \"rpm\" and (.vulnerability.severity == \"Critical\" or .vulnerability.severity == \"High\"))]
      | sort_by(.vulnerability.severity, .artifact.name)[] | $line" "$2"
    ;;
  *)
    echo "usage: scan.sh report <image>@sha256:<digest> <dir> | scan.sh gate <vulns.json> | scan.sh fixable <vulns.json>" >&2
    exit 2
    ;;
esac
