#!/usr/bin/env bash
set -euo pipefail

# ADB diagnostic capture for VireoPlayTV. Notes the TV clock, waits while the tester does one
# action on the TV (for example: play a video, open Description, press Back), then writes one
# report with the app's own VireoPlayTV lines, video surface resizes, crashes and memory, from the
# lines logged after that moment. Does not clear log buffers, install APKs, inject key events, or
# change TV settings. The .log file holds every process's lines of that window (codec and display
# lines are needed), so it is written readable by the owner only and stays private: e-mails and
# tokens are redacted, but other apps' lines remain. Share the .txt report instead: it keeps this
# app's lines, video surface lines, the crash buffer of every process and memory, without the TV
# address. Review it before sharing: it is not fully anonymized.
#
#   ADB_DEVICE=<tv-ip>:5555 tooling/collect-tv-diagnostics.sh resize-test

device="${ADB_DEVICE:?Set ADB_DEVICE to the TV address, for example ADB_DEVICE=<tv-ip>:5555}"
pkg="com.reiniertutoriales.vireofluxtv"
label="${1:-capture}"
[[ "$label" =~ ^[A-Za-z0-9_-]{1,40}$ ]] || { echo "Label must be 1-40 letters, digits, - or _" >&2; exit 2; }
out_dir="${OUT_DIR:-.}"
mkdir -p "$out_dir"
stamp="$(date +%Y%m%d-%H%M%S)"
report="$out_dir/tv-diagnostics-${label}-${stamp}.txt"
logfile="$out_dir/tv-diagnostics-${label}-${stamp}.log"

adb connect "$device" >/dev/null
run() { adb -s "$device" "$@"; }

rules="$(dirname "$0")/adb-log-redact.sed"
redact() { sed -E -f "$rules"; }
umask 077

# logcat -t with a time prints the lines logged since then and exits, so no buffer is cleared.
# adb shell joins its arguments into one remote command line: quote the format for the TV shell.
since="$(run shell "date '+%m-%d %H:%M:%S.000'" | tr -d '\r')"
[[ "$since" =~ ^[0-9]{2}-[0-9]{2}\ [0-9:.]{12}$ ]] || { echo "Could not read the TV clock: $since" >&2; exit 1; }
printf 'Capturing from %s (TV time %s). Do the action on the TV now, then press ENTER here...\n' "$device" "$since"
read -r _

run logcat -d -t "$since" | tr -d '\r' | redact > "$logfile"
crashes="$(run logcat -b crash -d -t "$since" | tr -d '\r' | redact || true)"
memory="$(run shell dumpsys meminfo "$pkg" | tr -d '\r' || true)"

count() { grep -c -F -- "$1" "$logfile" || true; }
count_re() { grep -c -E -- "$1" "$logfile" || true; }
{
  printf 'VireoPlayTV diagnostics (%s) - %s\n' "$label" "$(date -Iseconds)"
  printf 'Device: model %s | Android %s\n' \
    "$(run shell getprop ro.product.model | tr -d '\r')" \
    "$(run shell getprop ro.build.version.release | tr -d '\r')"
  grep -m2 -E "versionName|versionCode" <<<"$(run shell dumpsys package "$pkg" | tr -d '\r')" || true

  printf '\n== Summary ==\n'
  printf 'Video bounds changes ("Set bounds to"): %s\n' "$(count 'Set bounds to')"
  printf 'Video surface resizes ("Video surface changed"): %s\n' "$(count 'Video surface changed')"
  printf 'VireoFlux lines: %s\n' "$(count_re ' [VDIWEF] VireoFlux *:')"
  printf 'Crash buffer lines: %s\n' "$(printf '%s' "$crashes" | grep -c . || true)"
  grep -m1 -E 'TOTAL PSS:' <<<"$memory" || true

  printf '\n== VireoPlayTV (app and page) ==\n'
  grep -E ' [VDIWEF] VireoFlux *:' "$logfile" || echo '(none: build without diagnostics, or app not started)'

  printf '\n== Video bounds and surface ==\n'
  grep -E 'Set bounds to|Video surface changed' "$logfile" || echo '(none)'

  printf '\n== Crash buffer ==\n'
  printf '%s\n' "${crashes:-(empty)}"

  printf '\n== Memory ==\n'
  grep -E 'TOTAL PSS:|TOTAL RSS:|Native Heap|Dalvik Heap|Graphics|GL mtrack' <<<"$memory" || true
} > "$report"

cat "$report"
printf '\nSaved report (review, then share): %s\nSaved sanitized logcat (private, all processes): %s\n' "$report" "$logfile"
