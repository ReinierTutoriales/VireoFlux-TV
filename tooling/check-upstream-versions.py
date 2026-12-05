#!/usr/bin/env python3
"""Read-only freshness report. New releases are candidates, not compatible pins."""
import json
import os
from pathlib import Path
import re
import tomllib
from urllib.parse import quote
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]

def fetch(url):
    headers = {"User-Agent": "VireoFlux-dependency-audit"}
    if url.startswith("https://api.github.com/") and os.getenv("GH_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
    with urlopen(Request(url, headers=headers), timeout=30) as response:
        return response.read()

def version(value):
    return tuple(map(int, re.findall(r"\d+", value)))

def release(repo, pattern):
    tags = []
    page = 1
    while True:
        data = json.loads(fetch(f"https://api.github.com/repos/{repo}/releases?per_page=100&page={page}"))
        tags.extend(r["tag_name"] for r in data if not r["draft"] and not r["prerelease"]
                    and re.fullmatch(pattern, r["tag_name"]))
        if len(data) < 100:
            break
        page += 1
    if not tags:
        raise ValueError("No matching stable releases")
    return max(tags, key=version)

def android():
    root = ET.fromstring(fetch("https://dl.google.com/android/repository/repository2-1.xml"))
    result = {}
    for element in root.iter():
        element.tag = element.tag.rsplit("}", 1)[-1]
    for package in root.findall(".//remotePackage"):
        path = package.attrib["path"]
        channel = package.find("channelRef")
        if channel is not None and channel.get("ref") != "channel-0":
            continue
        if package.find("obsolete") is not None:
            continue
        for kind, pattern in (("SDK", r"platforms;android-(\d+)"),
                              ("Build Tools", r"build-tools;(\d+\.\d+\.\d+)"),
                              ("NDK", r"ndk;(\d+\.\d+\.\d+)")):
            match = re.fullmatch(pattern, path)
            if match:
                candidate = match.group(1)
                if kind not in result or version(candidate) > version(result[kind]):
                    result[kind] = candidate
    return result

# Server categories that are not skip segments: a highlight point, chapters and a whole-video label.
NON_SKIP_CATEGORIES = {"poi_highlight", "chapter", "exclusive_access"}

def segment_categories():
    """Compares FluxSkip categories with the SponsorBlock server categoryList."""
    source = fetch("https://raw.githubusercontent.com/ajayyy/SponsorBlockServer/master/src/config.ts").decode()
    server = re.search(r"categoryList:\s*\[([^\]]*)\]", source)
    if not server:
        raise ValueError("categoryList not found")
    upstream = [c for c in re.findall(r'"([a-z_]+)"', server.group(1)) if c not in NON_SKIP_CATEGORIES]
    store = (ROOT / "core/configuration/configuration-store.ts").read_text()
    ours = re.search(r"ALL_SPONSOR_CATEGORIES: readonly SponsorCategory\[\] = \[([^\]]*)\]", store)
    if not ours:
        raise ValueError("ALL_SPONSOR_CATEGORIES not found")
    current = re.findall(r"'([a-z_]+)'", ours.group(1))
    missing = [c for c in upstream if c not in current]
    action = "Review update: add " + ", ".join(missing) if missing else "No newer candidate detected"
    return ("SponsorBlock categories", str(len(current)), str(len(upstream)), action)

def main():
    lock = json.loads((ROOT / "engine/cobalt/upstream.lock").read_text())
    rust = tomllib.loads((ROOT / "engine/content-filter/rust-toolchain.toml").read_text())
    sdk = lock["android_tv"]
    rows = []
    failures = []
    def check(name, current, getter):
        try:
            latest = getter()
            pinned = version(str(current))
            candidate = version(latest)
            if name == "NDK" and re.fullmatch(r"r\d+", str(current)) and candidate[0] == pinned[0]:
                action = "Exact installed revision required"
            else:
                action = "Review update" if candidate > pinned else "No newer candidate detected"
            rows.append((name, str(current), latest, action))
        except Exception as error:
            print(f"{name}: {error}")
            failures.append(name)
            rows.append((name, str(current), "Unavailable", type(error).__name__))
    check("Cobalt", lock["release"], lambda: release("youtube/cobalt", r"\d+\.lts\.\d+"))
    check("Rust", rust["toolchain"]["channel"], lambda: tomllib.loads(fetch("https://static.rust-lang.org/dist/channel-rust-stable.toml").decode())["pkg"]["rust"]["version"].split()[0])
    try:
        packages = android()
    except Exception as error:
        print(f"Android repository query failed: {error}")
        packages = {}
    for name, current in (("SDK", sdk["public_sdk_platform"]), ("Build Tools", sdk["public_build_tools"]), ("NDK", sdk["ndk_default"])):
        check(name, current, lambda: packages[name])
    npm = json.loads((ROOT / "package.json").read_text())
    for name, current in sorted(npm.get("devDependencies", {}).items()):
        check("npm:" + name, current,
              lambda name=name: json.loads(fetch(
                  "https://registry.npmjs.org/" + quote(name, safe="") + "/latest"
              ))["version"])
    cargo = tomllib.loads((ROOT / "engine/content-filter/Cargo.toml").read_text())
    for name, spec in sorted(cargo["dependencies"].items()):
        current = spec if isinstance(spec, str) else spec["version"]
        check("Cargo:" + name, current,
              lambda name=name: json.loads(fetch(
                  "https://crates.io/api/v1/crates/" + quote(name, safe="")
              ))["crate"]["max_stable_version"])
    try:
        rows.append(segment_categories())
    except Exception as error:
        print(f"SponsorBlock categories: {error}")
        failures.append("SponsorBlock categories")
        rows.append(("SponsorBlock categories", "configuration-store.ts", "Unavailable", type(error).__name__))
    rows.append(("Chromium / V8 / GN / Ninja / depot_tools / CIPD", "Cobalt lock", "Coupled upstream pins", "Review against candidate Cobalt DEPS; do not update independently"))
    report = "\n".join(["# Upstream dependency freshness", "", "| Component | Pinned | Stable candidate | Action |", "|---|---|---|---|"] + ["| " + " | ".join(row) + " |" for row in rows])
    print(report)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(report + "\n")
    return int(bool(failures))

if __name__ == "__main__":
    raise SystemExit(main())
