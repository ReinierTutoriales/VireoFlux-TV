#!/usr/bin/env python3
"""Read-only freshness report. New releases are candidates, not compatible pins."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import subprocess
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

def workflow_actions():
    """Pinned workflow actions as {repository: {version comment or untagged SHA}}."""
    pins = {}
    for path in sorted((ROOT / ".github/workflows").glob("*.yml")):
        for match in re.finditer(r"uses:\s*([\w.-]+/[\w.-]+)@([0-9a-f]{40})(?:[ \t]*#[ \t]*(v\d+(?:\.\d+)*))?", path.read_text()):
            repo, sha, tag = match.groups()
            pins.setdefault(repo, set()).add(tag or "untagged " + sha[:12])
    return pins

def sccache_binary():
    text = (ROOT / ".github/workflows/cobalt-engine-job.yml").read_text()
    match = re.search(r"sccache-action@[0-9a-f]{40}[^\n]*\n(?:[^\n]*\n){0,4}?\s*version:\s*(v\d+\.\d+\.\d+)", text)
    if not match:
        raise ValueError("sccache binary version not found")
    return match.group(1)

def index_path(name):
    """Path of a crate in the crates.io sparse index."""
    name = name.lower()
    if len(name) <= 2:
        return f"{len(name)}/{name}"
    if len(name) == 3:
        return f"3/{name[0]}/{name}"
    return f"{name[:2]}/{name[2:4]}/{name}"

def yanked_crates():
    """Check registry dependencies and the upstream version of the local matcher."""
    lock = (ROOT / "engine/content-filter/Cargo.lock").read_text()
    packages = [
        (pkg["name"], pkg["version"]) for pkg in tomllib.loads(lock)["package"]
        if pkg.get("source", "").startswith("registry+") or pkg["name"] == "adblock"
    ]
    def check(package):
        name, locked = package
        for line in fetch("https://index.crates.io/" + index_path(name)).decode().splitlines():
            entry = json.loads(line)
            if entry["vers"] == locked:
                return entry["yanked"]
        raise ValueError(f"{name} {locked} not in the index")
    with ThreadPoolExecutor(max_workers=8) as pool:
        flags = list(pool.map(check, packages))
    return len(packages), [package for package, yanked in zip(packages, flags) if yanked]

def node_stable():
    stable = [entry["version"] for entry in json.loads(fetch("https://nodejs.org/dist/index.json"))
              if re.fullmatch(r"v\d+\.\d+\.\d+", entry["version"])]
    return max(stable, key=version).lstrip("v")

def npm_stable():
    return json.loads(fetch("https://registry.npmjs.org/npm"))["dist-tags"]["latest"]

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

# Pins that move only with a Cobalt update. SDK, Build Tools and NDK come from the Cobalt
# DEPS CIPD pins the APK build uses. A new sccache binary starts a cold compiler cache,
# as a Cobalt update does, so both share one cold build (docs/BUILD.md).
COBALT_COUPLED = frozenset({"SDK", "Build Tools", "NDK", "sccache binary"})


def cobalt_release(pin):
    major = re.escape(pin.split(".", 1)[0])
    return release("youtube/cobalt", rf"{major}\.lts\.[1-9]\d*")


def open_proposals(repo):
    """Include unmerged fixes without rendering contributor-controlled PR text."""
    try:
        pulls = json.loads(fetch(f"https://api.github.com/repos/{repo}/pulls?state=open&sort=updated&direction=desc&per_page=100"))
        numbers = [pr["number"] for pr in pulls if type(pr.get("number")) is int
                   and pr.get("user", {}).get("type") != "Bot"]
        return " ".join(f"[#{n}](https://github.com/{repo}/pull/{n})" for n in numbers[:20]) or "None"
    except Exception as error:
        return f"Unavailable ({type(error).__name__})"


def development_report(lock, npm, cargo):
    """Report upstream changes separately. Never use a development ref to resolve a pin."""
    lts = lock["release"].rsplit(".", 1)[0]
    tools = npm["devDependencies"]
    matcher = "v" + cargo["dependencies"]["adblock"]["version"].lstrip("=")
    branches = [
        ("youtube/cobalt", lts, lock["commit"]),
        ("youtube/cobalt", "main", lock["commit"]),
        ("brave/adblock-rust", "master", matcher),
        ("brave/adblock-rust", "0.14.x", matcher),
        ("ajayyy/SponsorBlockServer", "master", None),
        ("ajayyy/SponsorBlock", "master", None),
        ("ajayyy/DeArrow", "master", None),
        ("ajayyy/DeArrowThumbnailCache", "master", None),
        ("microsoft/TypeScript", "main", "v" + tools["typescript"]),
        ("evanw/esbuild", "main", "v" + tools["esbuild"]),
        ("vitest-dev/vitest", "main", "v" + tools["vitest"]),
        ("oxc-project/oxc", "main", "oxlint_v" + tools["oxlint"]),
        ("mozilla/sccache", "main", sccache_binary()),
    ]

    def inspect(entry):
        repo, branch, base = entry
        url = f"https://github.com/{repo}"
        label = f"[{repo}/{branch}]({url}/commits/{branch})"
        try:
            sha = json.loads(fetch(f"https://api.github.com/repos/{repo}/commits/{branch}"))["sha"]
            if not re.fullmatch(r"[0-9a-f]{40}", sha):
                raise ValueError("Invalid commit")
            head = f"[{sha[:10]}]({url}/commit/{sha})"
            if base is None:
                review = "API contract only"
            elif base == sha:
                review = "At pin"
            else:
                compare = json.loads(fetch(f"https://api.github.com/repos/{repo}/compare/{base}...{sha}"))
                recent = [c["commit"]["message"].splitlines()[0].replace("|", "\\|")
                          for c in reversed(compare.get("commits", [])[-5:])]
                review = (f"[{compare['ahead_by']} commits after the pin]({url}/compare/{base}...{sha})"
                          + "".join("<br>" + subject for subject in recent))
            return f"| {label} | {head} | {review} |"
        except Exception as error:
            return f"| {label} | Unavailable | {type(error).__name__} |"

    lines = ["", "## Development watch (advisory)", "",
             "Review applicable fixes and benchmarks before adoption. Branch tips do not change stable pins.",
             "", "| Upstream | Head | Review |", "|---|---|---|"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        lines.extend(pool.map(inspect, branches))
        repos = ["brave/adblock-rust"] + [repo for repo, _, base in branches if base is None]
        lines.extend(["", "Recent open proposals (up to 20 per project, excluding bots)", ""])
        for repo, links in zip(repos, pool.map(open_proposals, repos)):
            lines.append(f"- {repo}: {links}")
    return "\n".join(lines)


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
            elif candidate > pinned and name in COBALT_COUPLED:
                action = "Review with the next Cobalt update (coupled pin)"
            else:
                action = "Review update" if candidate > pinned else "No newer candidate detected"
            rows.append((name, str(current), latest, action))
        except Exception as error:
            print(f"{name}: {error}")
            failures.append(name)
            rows.append((name, str(current), "Unavailable", type(error).__name__))
    check("Cobalt", lock["release"], lambda: cobalt_release(lock["release"]))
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
    releases = {}
    def latest_action(repo):
        if repo not in releases:
            releases[repo] = release(repo, r"v\d+\.\d+\.\d+")
        return releases[repo]
    for repo, tags in sorted(workflow_actions().items()):
        for tag in sorted(tags):
            if tag.startswith("untagged"):
                rows.append(("Action:" + repo, tag, "-", "Add the release tag comment to the SHA pin"))
                continue
            check("Action:" + repo, tag, lambda repo=repo: latest_action(repo))
        if len(tags) > 1:
            rows.append(("Action:" + repo, ", ".join(sorted(tags)), "-", "Align every workflow on one pin"))
    check("sccache binary", sccache_binary(), lambda: release("mozilla/sccache", r"v\d+\.\d+\.\d+"))
    check("Node.js", re.sub(r"^[^\d]*", "", npm.get("engines", {}).get("node", "")), node_stable)
    npm_engine = re.sub(r"^[^\d]*", "", npm.get("engines", {}).get("npm", ""))
    check("npm", npm_engine, npm_stable)
    npm_pins = {pin for path in (ROOT / ".github/workflows").glob("*.yml")
                for pin in re.findall(r"npm install -g npm@(\S+)", path.read_text())}
    if npm_pins and npm_pins != {npm_engine}:
        rows.append(("npm (workflows)", ", ".join(sorted(npm_pins)), npm_engine, "Align workflow npm pins with engines.npm"))
    try:
        result = subprocess.run(["cargo", "update", "--dry-run"], cwd=ROOT / "engine/content-filter",
                                capture_output=True, text=True, timeout=900)
        if result.returncode:
            raise RuntimeError((result.stderr.strip().splitlines() or ["exit " + str(result.returncode)])[-1])
        updates = sorted(set(re.findall(r"Updating (\S+) v(\S+) -> v(\S+)", result.stderr)))
        for dep, locked, candidate in updates:
            rows.append(("Cargo.lock:" + dep, locked, candidate, "Refresh lockfile (compatible range)"))
        if not updates:
            rows.append(("Cargo.lock (transitive)", "locked", "-", "No newer compatible version"))
    except Exception as error:
        print(f"Cargo.lock: {error}")
        failures.append("Cargo.lock")
        rows.append(("Cargo.lock (transitive)", "locked", "Unavailable", type(error).__name__))
    try:
        count, yanked = yanked_crates()
        for name, locked in yanked:
            rows.append(("Cargo.lock:" + name, locked, "yanked", "Replace the yanked version"))
        if not yanked:
            rows.append(("Cargo.lock (yanked)", f"{count} crate versions", "-", "None yanked"))
    except Exception as error:
        print(f"Cargo.lock yanked check: {error}")
        failures.append("Cargo.lock yanked check")
        rows.append(("Cargo.lock (yanked)", "locked", "Unavailable", type(error).__name__))
    try:
        if not (ROOT / "node_modules").is_dir():
            raise RuntimeError("node_modules missing; run npm ci first")
        # Exit status 1 only means that something is outdated.
        result = subprocess.run(["npm", "outdated", "--all", "--parseable"], cwd=ROOT,
                                capture_output=True, text=True, timeout=900)
        if result.returncode not in (0, 1) or (result.returncode == 1 and not result.stdout.strip()):
            raise RuntimeError((result.stderr.strip().splitlines() or ["exit " + str(result.returncode)])[-1])
        found = set()
        for line in result.stdout.splitlines():
            fields = line.split(":")
            if len(fields) < 5 or fields[2] == "MISSING":
                continue
            name, wanted = fields[1].rsplit("@", 1)
            current, latest = fields[2].rsplit("@", 1)[1], fields[3].rsplit("@", 1)[1]
            if name in npm.get("devDependencies", {}):
                continue
            if current != wanted:
                found.add(("package-lock.json:" + name, current, wanted, "Refresh lockfile (compatible range)"))
            elif version(latest) > version(current):
                found.add(("package-lock.json:" + name, current, latest, "Outside the range of " + fields[4] + "; follows its upstream"))

        # npm outdated omits current versions for packages that cannot install on the runner.
        # Compare those locked versions to the registry, without assuming range compatibility.
        packages = json.loads((ROOT / "package-lock.json").read_text())["packages"]
        absent = {(entry.get("name", path.rsplit("node_modules/", 1)[-1]), entry["version"])
                  for path, entry in packages.items()
                  if path and "version" in entry and not (ROOT / path / "package.json").is_file()}
        def lookup_absent(package):
            name, current = package
            try:
                latest = json.loads(fetch("https://registry.npmjs.org/" + quote(name, safe="") + "/latest"))["version"]
                return name, current, latest, None
            except Exception as error:
                return name, current, "", error
        with ThreadPoolExecutor(max_workers=12) as pool:
            for name, current, latest, error in pool.map(lookup_absent, sorted(absent)):
                if error:
                    print(f"package-lock.json:{name}: {error}")
                    failures.append(name)
                    found.add(("package-lock.json:" + name, current, "Unavailable", type(error).__name__))
                elif version(latest) > version(current):
                    found.add(("package-lock.json:" + name, current, latest, "Platform package; review with its parent"))
        rows.extend(sorted(found))
        if not found:
            rows.append(("package-lock.json (transitive)", "locked", "-", "No newer version"))
    except Exception as error:
        print(f"package-lock.json: {error}")
        failures.append("package-lock.json")
        rows.append(("package-lock.json (transitive)", "locked", "Unavailable", type(error).__name__))
    try:
        rows.append(segment_categories())
    except Exception as error:
        print(f"SponsorBlock categories: {error}")
        failures.append("SponsorBlock categories")
        rows.append(("SponsorBlock categories", "configuration-store.ts", "Unavailable", type(error).__name__))
    rows.append(("Chromium / V8 / GN / Ninja / depot_tools / CIPD / clang / JDK / Debian base image", "Cobalt lock", "Coupled upstream pins", "Review against candidate Cobalt DEPS and Dockerfile; do not update independently"))
    report = "\n".join(["# Upstream dependency freshness", "", "| Component | Pinned | Stable candidate | Action |", "|---|---|---|---|"] + ["| " + " | ".join(row) + " |" for row in rows])
    report += "\n" + development_report(lock, npm, cargo)
    print(report)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(report + "\n")
    return int(bool(failures))

if __name__ == "__main__":
    raise SystemExit(main())
