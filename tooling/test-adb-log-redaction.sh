#!/usr/bin/env bash
set -euo pipefail

# Checks tooling/adb-log-redact.sed on token shapes found in Android logs.
rules="$(dirname "$0")/adb-log-redact.sed"
fail=0
check() {
  local got
  got="$(printf '%s\n' "$1" | sed -E -f "$rules")"
  if [[ "$got" != "$2" ]]; then
    printf 'FAIL: %s\n  got:  %s\n  want: %s\n' "$1" "$got" "$2" >&2
    fail=1
  fi
}
check 'Authorization: Bearer ya29.a0Af-x_y' 'Authorization: Bearer [REDACTED]'
check 'authorization: bearer   tok123' 'authorization: bearer [REDACTED]'
check 'Authorization: Basic dXNlcjpwYXNz' 'Authorization: Basic [REDACTED]'
check 'access_token=xyz&b=1' 'access_token=[REDACTED]&b=1'
check '{"refresh_token": "r1-2", "x":1}' '{"refresh_token": "[REDACTED]", "x":1}'
check "id_token:'abc'" "id_token:'[REDACTED]'"
check 'Cookie: SID=s1; HSID=h1; __Secure-3PSID=p3' 'Cookie: SID=[REDACTED]; HSID=[REDACTED]; __Secure-3PSID=[REDACTED]'
check 'device_code = 4/abc user_code: ABCD-EFGH' 'device_code = [REDACTED] user_code: [REDACTED]'
check 'mail from someone.name+tag@example.org here' 'mail from [REDACTED_EMAIL] here'
check 'D/Display: Basic mode 1920x1080 accepted' 'D/Display: Basic mode 1920x1080 accepted'
check 'I/VireoFlux: frame rate 24 accepted' 'I/VireoFlux: frame rate 24 accepted'
check 'MediaCodec: c2.realtek.vp9.decoder size 1920x1080' 'MediaCodec: c2.realtek.vp9.decoder size 1920x1080'
[[ "$fail" -eq 0 ]] || exit 1
echo "adb log redaction: all checks passed"
