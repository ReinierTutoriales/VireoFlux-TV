#!/usr/bin/env bash
set -euo pipefail

# Read-only ADB baseline and codec measurement script for VireoFlux TV.
# Does not install APKs, inject key events, or modify TV system settings.

device="${ADB_DEVICE:-192.168.1.197:5555}"
pkg="com.reiniertutoriales.vireofluxtv"
activity="dev.cobalt.app.MainActivity"
label="${1:-baseline}"
reps="${REPS:-3}"
top_samples="${TOP_SAMPLES:-5}"
video_url="${VIDEO_URL:-}"
pss_samples="${PSS_SAMPLES:-1}"
[[ "$pss_samples" =~ ^([1-9]|[1-5][0-9]|60)$ ]] || { echo "PSS_SAMPLES must be 1..60" >&2; exit 2; }
out_dir="${OUT_DIR:-.}"
# One Cobalt feature to enable for this run, for example CobaltStartupPreconnect. Honored only by
# non-gold builds (devel or qa); gold ignores intent arguments.
enable_feature="${ENABLE_FEATURE:-}"
start_args=()
if [[ -n "$enable_feature" ]]; then
  [[ "$enable_feature" =~ ^[A-Za-z][A-Za-z0-9]{0,63}$ ]] || { echo "ENABLE_FEATURE must be one feature name" >&2; exit 2; }
  start_args=(--esa commandLineArgs "--enable-features=$enable_feature")
fi

mkdir -p "$out_dir"
stamp="$(date +%Y%m%d-%H%M%S)"
report="$out_dir/tv-measure-${label}-${stamp}.txt"
logfile="$out_dir/tv-logcat-${label}-${stamp}.log"
component="$pkg/$activity"

section() {
  printf '\n==================== %s ====================\n' "$1" | tee -a "$report"
}

printf 'VireoFlux TV ADB baseline measurement (%s) - %s\n' "$label" "$(date -Iseconds)" > "$report"
adb connect "$device" | tee -a "$report"

section "0. Device and installed package"
for prop in ro.product.model ro.build.version.release ro.build.version.sdk ro.product.cpu.abilist; do
  printf '%s = %s\n' "$prop" "$(adb -s "$device" shell getprop "$prop" | tr -d '\r')" | tee -a "$report"
done
adb -s "$device" shell dumpsys package "$pkg" | grep -E "versionCode|versionName|primaryCpuAbi|flags=\[" | tee -a "$report" || true

section "1. Cold start ($reps repetitions)"
totals=()
waits=()
for ((i = 1; i <= reps; i++)); do
  adb -s "$device" shell am force-stop "$pkg"
  sleep 2
  adb -s "$device" logcat -c
  start_out="$(adb -s "$device" shell am start -W -n "$component" "${start_args[@]}" | tr -d '\r')"
  printf -- '--- Rep %d ---\n%s\n' "$i" "$start_out" | tee -a "$report"
  t="$(printf '%s\n' "$start_out" | awk -F': ' '/TotalTime:/{print $2; exit}')"
  w="$(printf '%s\n' "$start_out" | awk -F': ' '/WaitTime:/{print $2; exit}')"
  [[ "$t" =~ ^[0-9]+$ ]] && totals+=("$t")
  [[ "$w" =~ ^[0-9]+$ ]] && waits+=("$w")
  sleep 3
  # Non-gold builds log the native command line at startup. Record it, and refuse to report a
  # feature run whose feature did not reach it.
  cmdline="$(adb -s "$device" logcat -d | tr -d '\r' | grep -m1 'Native CommandLine:' || true)"
  printf 'Command line: %s\n' "${cmdline:-not logged (gold build?)}" | tee -a "$report"
  if [[ -n "$enable_feature" ]] && ! grep -Eq -- "--enable-features=([^ ]*[,;])?${enable_feature}([,; ]|\$)" <<<"$cmdline"; then
    echo "INVALID: $enable_feature is not on the native command line in rep $i; results not comparable." | tee -a "$report"
    exit 3
  fi
done

summary() {
  python3 - "$1" "$2" <<'PY'
import statistics, sys
name, raw = sys.argv[1], sys.argv[2]
values = [int(x) for x in raw.split(",") if x]
if values:
    print(f"{name} (ms): {values} | n={len(values)} | median={statistics.median(values)} | range={min(values)}-{max(values)}")
else:
    print(f"{name} (ms): not reported")
PY
}
summary "TotalTime" "$(IFS=,; echo "${totals[*]}")" | tee -a "$report"
summary "WaitTime " "$(IFS=,; echo "${waits[*]}")" | tee -a "$report"

section "2. Idle snapshot (after cold launch, autoplay previews off)"
sleep 5
adb -s "$device" shell dumpsys meminfo "$pkg" | grep -E "TOTAL PSS:|TOTAL RSS:|TOTAL SWAP|Native Heap|Dalvik Heap|Graphics|GL mtrack" | tee -a "$report" || true
adb -s "$device" shell top -b -n "$top_samples" -d 1 | grep -iE "vireoflux|PID" | tee -a "$report" || true

section "3. Playback capture (same video, autoplay previews off)"
adb -s "$device" logcat -c
if [[ -n "$video_url" ]]; then
  adb -s "$device" shell am start -W -a android.intent.action.VIEW -d "$video_url" "$pkg" | tee -a "$report"
else
  printf 'Start the reference video and press ENTER when playback starts...\n'
  read -r _
fi

sleep 30
peak=0
for ((i = 1; i <= pss_samples; i++)); do
  printf -- '--- dumpsys meminfo (playback %d/%d) ---\n' "$i" "$pss_samples" | tee -a "$report"
  memory=$(adb -s "$device" shell dumpsys meminfo "$pkg")
  grep -E "TOTAL PSS:|TOTAL RSS:|TOTAL SWAP|Native Heap|Dalvik Heap|Graphics|GL mtrack" <<< "$memory" | tee -a "$report" || true
  if [[ "$memory" =~ TOTAL[[:space:]]+PSS:[[:space:]]*([0-9]+) ]]; then
    value=${BASH_REMATCH[1]}
    if ((value > peak)); then peak=$value; fi
  fi
  if ((i < pss_samples)); then sleep 2; fi
done
if ((peak > 0)); then printf 'Highest sampled playback PSS (KiB): %d\n' "$peak" | tee -a "$report"; fi

printf -- "--- top -b -n %s (playback) ---\n" "$top_samples" | tee -a "$report"
adb -s "$device" shell top -b -n "$top_samples" -d 1 | grep -iE "vireoflux|PID" | tee -a "$report" || true

printf -- '--- dumpsys SurfaceFlinger ---\n' | tee -a "$report"
adb -s "$device" shell dumpsys SurfaceFlinger | grep -iE "vireoflux|SurfaceView|BufferStateLayer|activeBuffer|frameRate|refresh-rate" | tee -a "$report" || true

printf -- '--- dumpsys media.codec ---\n' | tee -a "$report"
adb -s "$device" shell dumpsys media.codec | grep -iE "c2\.|OMX\.|video/|frame|color|width|height" | head -n 80 | tee -a "$report" || true

printf -- '--- logcat (MediaCodec, c2., decoded_frames, preroll) ---\n' | tee -a "$report"
adb -s "$device" logcat -d | sed -E \
  -e 's/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/[REDACTED_EMAIL]/g' \
  -e 's/(Bearer|access_token|refresh_token|id_token|SAPISID|HSID|SSID|SID|LOGIN_INFO|user_code|device_code)([=:\s]+)[^[:space:]"&;]+/\1\2[REDACTED]/Ig' \
  > "$logfile"

grep -E "MediaCodec|c2\.|decoded_frames|preroll|VireoFlux|Chromium|Starboard" "$logfile" | head -n 150 | tee -a "$report" || true
printf 'Saved report: %s\nSaved sanitized logcat: %s\n' "$report" "$logfile"
