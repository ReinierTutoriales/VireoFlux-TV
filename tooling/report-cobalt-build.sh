#!/usr/bin/env bash
set -euo pipefail

log="$(mktemp)"
trap 'rm -f -- "$log"' EXIT

set +e
"$@" 2>&1 | tee "$log"
statuses=("${PIPESTATUS[@]}")
set -e

if (( statuses[0] != 0 )); then
  rendered=0
  while IFS= read -r diagnostic; do
    diagnostic="${diagnostic//%/%25}"
    diagnostic="${diagnostic//$'\r'/%0D}"
    printf '::error title=Cobalt build::%s\n' "$diagnostic"
    rendered=1
  done < <(awk '
    /^FAILED:/ && !target++ { print substr($0, 1, 1000) }
    /(^|[[:space:]])([Ff]atal )?[Ee]rror:|^ERROR[[:space:]]|^\[  FAILED  \]|No space left on device/ && !reason++ {
      print substr($0, 1, 1000)
    }
    /^=+ Dependency Checks Failed =+$/ {
      print substr($0, 1, 1000)
      dependency_check = 1
      next
    }
    dependency_check {
      if (!/^(Target: |Direct classpath is incomplete| [*] |     [*][*] )/) exit
      print substr($0, 1, 1000)
      if (++dependency_lines == 10) exit
      next
    }
    target && reason { exit }
  ' "$log")
  if (( rendered == 0 )); then
    printf '::error title=Cobalt build::Build command exited with code %s without a recognized diagnostic.\n' "${statuses[0]}"
  fi
  exit "${statuses[0]}"
fi

exit "${statuses[1]}"
