#!/usr/bin/env bash
set -euo pipefail

log="$(mktemp)"
trap 'rm -f -- "$log"' EXIT

set +e
"$@" 2>&1 | tee "$log"
statuses=("${PIPESTATUS[@]}")
set -e

# 75 means the build budget ran out with resumable state; it is not a failure.
if (( statuses[0] == 75 )); then
  printf '::notice title=Cobalt build::Build budget exhausted; the next segment resumes from saved state.\n'
  exit 75
fi

if (( statuses[0] != 0 )); then
  rendered=0
  while IFS= read -r diagnostic; do
    diagnostic="${diagnostic//%/%25}"
    diagnostic="${diagnostic//$'\r'/%0D}"
    printf '::error title=Cobalt build::%s\n' "$diagnostic"
    rendered=1
  done < <(awk '
    /^FAILED:/ {
      if (target) exit
      print substr($0, 1, 1000)
      target = 1
      next
    }
    /(^|[[:space:]])([Ff]atal )?[Ee]rror:|^ERROR[[:space:]]|^\[  FAILED  \]|No space left on device/ && !reason++ {
      print substr($0, 1, 1000)
      recorded_reason = 1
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
    target && /^ninja: build stopped/ { exit }
    target && !recorded_reason && NF && length($0) <= 500 {
      context[(++context_count - 1) % 12] = $0
    }
    target && recorded_reason { exit }
    END {
      if (!recorded_reason && !dependency_check) {
        start = context_count > 12 ? context_count - 12 : 0
        for (i = start; i < context_count; i++) print context[i % 12]
      }
    }
  ' "$log")
  if (( rendered == 0 )); then
    printf '::error title=Cobalt build::Build command exited with code %s without a recognized diagnostic.\n' "${statuses[0]}"
  fi
  exit "${statuses[0]}"
fi

exit "${statuses[1]}"
