# ADR 0001 — runtime selection

Status: official Cobalt selected by owner; Android TV source build selected as initial integration path, execution pending.

Use the official Google Cobalt Android TV source release recorded in [upstream.lock](../../engine/cobalt/upstream.lock). The initial decision used Cobalt 27.lts.20 at 2696eee848323a48fb4812923b61f63e7ed94409. The pinned official build-flavours document explicitly sets is_androidtv=true, use_starboard_media=true, use_evergreen=false and is_starboard=false for Android TV. Evergreen packages are published for modular third-party/AOSP configurations; do not assume they can replace the Android TV runtime. Avoid a custom Evergreen loader unless separately justified. Use the official Android TV build path first, with minimal independently authored patches and independently authored product code. Do not ship multiple engines.

Source: https://github.com/youtube/cobalt/blob/2696eee848323a48fb4812923b61f63e7ed94409/cobalt/doc/build_flavours.md

The revision and dependency manifest are pinned in engine/cobalt/upstream.lock. Initial source fetch helper does not sync dependencies or build. Gate: official dependency sync, clean build, authorized service integration, playback, remote control, audio/lifecycle, security, licensing and hardware benchmarks. No APK or runtime validation yet.
