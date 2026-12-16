# Redaction for ADB logs saved by collect-tv-diagnostics.sh and measure-tv-baseline.sh (GNU sed -E).
# POSIX bracket expressions do not know \s, so whitespace is written as [[:space:]].
s/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/[REDACTED_EMAIL]/g
s/(Bearer|Authorization:[[:space:]]*Basic)[[:space:]]+[^[:space:]"',;&]+/\1 [REDACTED]/Ig
s/(access_token|refresh_token|id_token|__Secure-[0-9A-Za-z_-]+|SAPISID|APISID|HSID|SSID|SID|LOGIN_INFO|user_code|device_code)(["']?[[:space:]]*[=:][[:space:]]*["']?)[^[:space:]"',;&]+/\1\2[REDACTED]/Ig
