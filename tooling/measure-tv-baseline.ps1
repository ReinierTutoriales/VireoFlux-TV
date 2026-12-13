param(
  [string]$Device = "192.168.1.197:5555",
  [string]$Package = "com.reiniertutoriales.vireofluxtv",
  [string]$Activity = "dev.cobalt.app.MainActivity",
  [string]$Label = "baseline",
  [int]$Reps = 3,
  [int]$TopSamples = 5,
  [string]$VideoUrl = "",
  [string]$OutDir = ".",
  # One Cobalt feature to enable for this run, for example CobaltStartupPreconnect. Honored only by
  # non-gold builds (devel or qa); gold ignores intent arguments.
  [string]$EnableFeature = "",
  [ValidateRange(1, 60)][int]$PssSamples = 1
)

$ErrorActionPreference = "Stop"
if ($Reps -lt 1) { throw "Reps must be >= 1" }
if ($EnableFeature -and $EnableFeature -notmatch '^[A-Za-z][A-Za-z0-9]{0,63}$') { throw "EnableFeature must be one feature name" }
$StartArgs = @()
if ($EnableFeature) { $StartArgs = @("--esa", "commandLineArgs", "--enable-features=$EnableFeature") }

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$Report = Join-Path $OutDir "tv-measure-$Label-$Stamp.txt"
$LogFile = Join-Path $OutDir "tv-logcat-$Label-$Stamp.log"
$Component = "$Package/$Activity"

function Write-Section([string]$Title) {
  "`n==================== $Title ====================" | Tee-Object -FilePath $Report -Append
}

function Redact-Line([string]$Line) {
  $Line = $Line -replace '[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', '[REDACTED_EMAIL]'
  $Line = $Line -replace '(?i)(Bearer|access_token|refresh_token|id_token|SAPISID|HSID|SSID|SID|LOGIN_INFO|user_code|device_code)([=:\s]+)[^\s"&;]+', '$1$2[REDACTED]'
  return $Line
}

"VireoFlux TV ADB baseline measurement ($Label) - $(Get-Date -Format o)" | Set-Content -Path $Report -Encoding UTF8
adb connect $Device | Tee-Object -FilePath $Report -Append

Write-Section "0. Device and installed package"
foreach ($prop in "ro.product.model", "ro.build.version.release", "ro.build.version.sdk", "ro.product.cpu.abilist") {
  "$prop = $((adb -s $Device shell getprop $prop).Trim())" | Tee-Object -FilePath $Report -Append
}
adb -s $Device shell dumpsys package $Package |
  Select-String -Pattern "versionCode|versionName|primaryCpuAbi|flags=\[" |
  ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

Write-Section "1. Cold start ($Reps repetitions)"
$Totals = @()
$Waits = @()
for ($i = 1; $i -le $Reps; $i++) {
  adb -s $Device shell am force-stop $Package
  Start-Sleep -Seconds 2
  adb -s $Device logcat -c
  $StartOut = adb -s $Device shell am start -W -n $Component @StartArgs
  "--- Rep $i ---" | Tee-Object -FilePath $Report -Append
  $StartOut | Tee-Object -FilePath $Report -Append
  $tMatch = ($StartOut | Select-String "TotalTime:\s*(\d+)")
  $wMatch = ($StartOut | Select-String "WaitTime:\s*(\d+)")
  if ($tMatch) { $Totals += [int]$tMatch.Matches[0].Groups[1].Value }
  if ($wMatch) { $Waits += [int]$wMatch.Matches[0].Groups[1].Value }
  Start-Sleep -Seconds 3
  # Non-gold builds log the native command line at startup. Record it, and refuse to report a
  # feature run whose feature did not reach it.
  $CmdLine = adb -s $Device logcat -d | Select-String -SimpleMatch "Native CommandLine:" | Select-Object -First 1
  $CmdText = if ($CmdLine) { $CmdLine.Line } else { "not logged (gold build?)" }
  "Command line: $CmdText" | Tee-Object -FilePath $Report -Append
  if ($EnableFeature -and $CmdText -notmatch "--enable-features=([^ ]*[,;])?$EnableFeature([,; ]|$)") {
    "INVALID: $EnableFeature is not on the native command line in rep $i; results not comparable." | Tee-Object -FilePath $Report -Append
    exit 3
  }
}

function Get-Median([int[]]$Values) {
  $Sorted = @($Values | Sort-Object)
  $Mid = [int][Math]::Floor($Sorted.Count / 2)
  if ($Sorted.Count % 2 -eq 1) { return $Sorted[$Mid] }
  return ($Sorted[$Mid - 1] + $Sorted[$Mid]) / 2
}

function Write-Summary([string]$Name, [int[]]$Values) {
  if ($Values.Count -eq 0) {
    "$Name (ms): not reported" | Tee-Object -FilePath $Report -Append
    return
  }
  $Sorted = @($Values | Sort-Object)
  "$Name (ms): [$($Values -join ', ')] | n=$($Values.Count) | median=$(Get-Median $Values) | range=$($Sorted[0])-$($Sorted[-1])" | Tee-Object -FilePath $Report -Append
}

Write-Summary "TotalTime" $Totals
Write-Summary "WaitTime " $Waits

Write-Section "2. Idle snapshot (after cold launch, autoplay previews off)"
Start-Sleep -Seconds 5
adb -s $Device shell dumpsys meminfo $Package |
  Select-String -Pattern "TOTAL PSS:|TOTAL RSS:|TOTAL SWAP|Native Heap|Dalvik Heap|Graphics|GL mtrack" |
  ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append
adb -s $Device shell top -b -n $TopSamples -d 1 |
  Select-String -Pattern "vireoflux|PID" -CaseSensitive:$false |
  ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

Write-Section "3. Playback capture (same video, autoplay previews off)"
adb -s $Device logcat -c
if ($VideoUrl -ne "") {
  adb -s $Device shell am start -W -a android.intent.action.VIEW -d $VideoUrl $Package | Tee-Object -FilePath $Report -Append
} else {
  Read-Host "Start the reference video and press ENTER when playback starts"
}

Start-Sleep -Seconds 30
$PeakKiB = 0
for ($i = 1; $i -le $PssSamples; $i++) {
  "--- dumpsys meminfo (playback $i/$PssSamples) ---" | Tee-Object -FilePath $Report -Append
  $Memory = adb -s $Device shell dumpsys meminfo $Package
  $Memory | Select-String -Pattern "TOTAL PSS:|TOTAL RSS:|TOTAL SWAP|Native Heap|Dalvik Heap|Graphics|GL mtrack" |
    ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append
  foreach ($Line in $Memory) {
    if ($Line -match 'TOTAL\s+PSS:\s*([0-9]+)') {
      $PeakKiB = [Math]::Max($PeakKiB, [int]$Matches[1])
    }
  }
  if ($i -lt $PssSamples) { Start-Sleep -Seconds 2 }
}
if ($PeakKiB -gt 0) {
  "Highest sampled playback PSS (KiB): $PeakKiB" | Tee-Object -FilePath $Report -Append
}

"--- top -b -n $TopSamples (playback) ---" | Tee-Object -FilePath $Report -Append
adb -s $Device shell top -b -n $TopSamples -d 1 |
  Select-String -Pattern "vireoflux|PID" -CaseSensitive:$false |
  ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

"--- dumpsys SurfaceFlinger (layers and active size) ---" | Tee-Object -FilePath $Report -Append
adb -s $Device shell dumpsys SurfaceFlinger |
  Select-String -Pattern "vireoflux|SurfaceView|BufferStateLayer|activeBuffer|frameRate|refresh-rate" -CaseSensitive:$false -Context 0,1 |
  ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

"--- dumpsys media.codec (active codecs) ---" | Tee-Object -FilePath $Report -Append
adb -s $Device shell dumpsys media.codec |
  Select-String -Pattern "c2\.|OMX\.|video/|frame|color|width|height" -CaseSensitive:$false |
  Select-Object -First 80 | ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

"--- logcat (MediaCodec, c2., decoded_frames, preroll) ---" | Tee-Object -FilePath $Report -Append
adb -s $Device logcat -d |
  ForEach-Object { Redact-Line $_ } |
  Set-Content -Path $LogFile -Encoding UTF8

Select-String -Path $LogFile -Pattern "MediaCodec|c2\.|decoded_frames|preroll|VireoFlux|Chromium|Starboard" |
  Select-Object -First 150 | ForEach-Object { $_.Line } | Tee-Object -FilePath $Report -Append

Write-Host "Saved report: $Report"
Write-Host "Saved sanitized logcat: $LogFile"
