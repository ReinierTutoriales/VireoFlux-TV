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
        numbers = []
        for page in range(1, 6):
            pulls = json.loads(fetch(f"https://api.github.com/repos/{repo}/pulls?state=open&sort=updated&direction=desc&per_page=100&page={page}"))
            numbers.extend(pr["number"] for pr in pulls if type(pr.get("number")) is int
                           and pr.get("user", {}).get("type") != "Bot")
            if len(pulls) < 100:
                break
        links = " ".join(f"[#{n}](https://github.com/{repo}/pull/{n})" for n in dict.fromkeys(numbers))
        if len(pulls) == 100:
            return links + f" [Partial inventory after 500 results](https://github.com/{repo}/pulls)"
        return links or "None"
    except Exception as error:
        return f"Unavailable ({type(error).__name__})"


# Last reviewed service revisions. These are API references, never runtime dependencies.
PROVIDERS = {
    "ajayyy/SponsorBlock": ("c3005f7d2e25e834d48b627a680a47de16002d19", "FluxSkip"),
    "ajayyy/SponsorBlockServer": ("ecea80933fe0e43e6b12a78e15b90c868fc784d4", "FluxSkip / FluxClarity"),
    "ajayyy/DeArrow": ("f91a7d5989922bd25d200b4b4e5eee65035878cb", "FluxClarity"),
    "ajayyy/DeArrowThumbnailCache": ("bff85db180aa4c59d7168fe8171b0e9fc15edc4f", "FluxClarity thumbnails"),
}


def provider_branches(repo):
    """Expose side branches independently of open PRs. Compare against the service default."""
    try:
        branches = json.loads(fetch(f"https://api.github.com/repos/{repo}/branches?per_page=100"))
        links = []
        for item in branches:
            name, sha = item["name"], item["commit"]["sha"]
            if name == "master" or name.startswith(("dependabot/", "ci/")):
                continue
            if not re.fullmatch("[a-f0-9]{40}", sha):
                raise ValueError("Invalid branch head")
            label = sha[:10] if "/" in name else re.sub(r"[^a-zA-Z0-9_.-]", "_", name)[:60]
            links.append(f"[{label}](https://github.com/{repo}/compare/master...{sha})")
        if len(branches) == 100:
            links.append(f"[Possibly partial, all branches](https://github.com/{repo}/branches/all)")
        return " ".join(links) or "None"
    except Exception as error:
        return f"Unavailable ({type(error).__name__})"


# These default branches track a different major line. Also compare the supported
# series to the same crate revision so maintenance fixes are visible separately.
CARGO_MAINTENANCE = {
    "rust-lang/libc": ("libc@0.2.", "libc-0.2"),
    "smallvec/smallvec": ("smallvec@1.", "v1"),
}


def source_inventory():
    """Group platform binaries by their source package, only at the same version."""
    packages = json.loads((ROOT / "package-lock.json").read_text())["packages"]
    npm = set()
    for path, entry in packages.items():
        if not path:
            continue
        name = path.rsplit("node_modules/", 1)[-1]
        for prefix, parent in (("@esbuild/", "esbuild"), ("@typescript/", "typescript"),
                               ("@oxlint/", "oxlint"), ("@oxlint-tsgolint/", "oxlint-tsgolint"),
                               ("@rolldown/binding-", "rolldown"), ("@vitest/", "vitest"),
                               ("lightningcss-", "lightningcss")):
            if name.startswith(prefix) and packages.get("node_modules/" + parent, {}).get("version") == entry["version"]:
                name = parent
                break
        npm.add(name + "@" + entry["version"])
    lock = tomllib.loads((ROOT / "engine/content-filter/Cargo.lock").read_text())
    cargo = {p["name"] + "@" + p["version"] for p in lock["package"] if "source" in p}
    direct = json.loads((ROOT / "package.json").read_text())["devDependencies"]
    npm -= {n + "@" + direct[n] for n in ("typescript", "esbuild", "vitest", "oxlint", "oxlint-tsgolint")}
    # DefinitelyTyped publishes a content hash instead of gitHead. Track the directory
    # explicitly and label it as a reference, never as a verified package revision.
    entries = []
    for pin in sorted(npm):
        if pin.startswith("@types/"):
            entries.append(("DefinitelyTyped/DefinitelyTyped", None, None, pin))
            npm.remove(pin)
    remaining = {"npm": npm, "cargo": cargo}
    for row in (ROOT / "tooling/development-sources.txt").read_text().splitlines():
        if not row or row.startswith("#"):
            continue
        kind, repo, sha, *pins = row.split()
        if not re.fullmatch(r"[\w.-]+/[\w.-]+", repo) or not re.fullmatch("[a-f0-9]{40}", sha):
            raise ValueError("Invalid development source")
        active = remaining[kind].intersection(pins)
        if active:
            scope = kind + " " + ", ".join(sorted(active))
            entries.append((repo, None, sha, scope))
            if kind == "cargo" and repo in CARGO_MAINTENANCE:
                prefix, branch = CARGO_MAINTENANCE[repo]
                if any(pin.startswith(prefix) for pin in active):
                    entries.append((repo, branch, sha, scope + " maintenance"))
            remaining[kind] -= active
    return entries, sorted(npm | cargo)


def compare_source(entry):
    repo, branch, base, scope = entry
    url = f"https://github.com/{repo}"
    api = f"https://api.github.com/repos/{repo}"
    gitlab = repo == "redox-os/seahash"
    if gitlab:
        url = f"https://gitlab.redox-os.org/{repo}"
        api = f"https://gitlab.redox-os.org/api/v4/projects/{quote(repo, safe='')}/repository"
    label = f"[{repo}]({url})"
    try:
        if base is None:
            path = scope.rsplit("@", 1)[0][1:]
            head = json.loads(fetch(f"{api}/commits?path={quote(path)}&per_page=1"))[0]["sha"]
        elif branch:
            head = json.loads(fetch(f"{api}/commits/{branch}"))["sha"]
            label = f"[{repo}/{branch}]({url}/commits/{branch})"
        else:
            head = json.loads(fetch(f"{api}/commits?per_page=1"))[0]["id" if gitlab else "sha"]
        if not re.fullmatch("[a-f0-9]{40}", head):
            raise ValueError("Invalid revision")
        if gitlab:
            url += "/-"
        link = f"[{head[:10]}]({url}/commit/{head})"
        if base is None:
            return f"| {scope} | {label} | {link} | [Path only, no gitHead]({url}/commits/{head}/{path}) |"
        if head == base:
            return f"| {scope} | {label} | {link} | Unchanged |"
        ref = f"{base}...{head}"
        if gitlab:
            return f"| {scope} | {label} | {link} | [Compare changes]({url}/compare/{ref}) |"
        detail = repo in PROVIDERS or repo == "brave/adblock-rust"
        data = json.loads(fetch(f"{api}/compare/{ref}?per_page={100 if detail else 1}"))
        ahead, behind = int(data["ahead_by"]), int(data["behind_by"])
        review = f"[{ahead} ahead, {behind} behind]({url}/compare/{ref})"
        if detail:
            commits = data["commits"]
            for commit in commits:
                sha = commit["sha"]
                if not re.fullmatch("[a-f0-9]{40}", sha):
                    raise ValueError("Invalid commit")
                # Render only fixed categories and validated IDs from untrusted commits.
                subject = commit["commit"]["message"].partition("\n")[0].lower()
                topic = next((key for key in ("thumbnail", "title", "skip", "segment", "cache", "filter",
                                               "regex", "url", "fix", "perf", "test", "docs")
                              if key in subject), "review")
                review += f" [{topic} {sha[:7]}]({url}/commit/{sha})"
            if ahead > len(commits):
                review += f" (partial list, {ahead - len(commits)} more in comparison)"
        return f"| {scope} | {label} | {link} | {review} |"
    except Exception as error:
        return f"| {scope} | {label} | Unavailable | {type(error).__name__} |"


def development_report(lock, npm, cargo):
    lts = lock["release"].rsplit(".", 1)[0]
    tools = npm["devDependencies"]
    matcher = "v" + cargo["dependencies"]["adblock"]["version"].lstrip("=")
    branches = [
        ("youtube/cobalt", lts, lock["commit"], "Engine"),
        ("youtube/cobalt", "main", lock["commit"], "Engine"),
        ("brave/adblock-rust", "master", matcher, "FluxShield"),
        ("brave/adblock-rust", "0.14.x", matcher, "FluxShield"),
        *((repo, "master", sha, scope) for repo, (sha, scope) in PROVIDERS.items()),
        ("microsoft/TypeScript", "main", "v" + tools["typescript"], "Types"),
        ("evanw/esbuild", "main", "v" + tools["esbuild"], "Bundle"),
        ("vitest-dev/vitest", "main", "v" + tools["vitest"], "Tests"),
        ("oxc-project/oxc", "main", "oxlint_v" + tools["oxlint"], "Lint"),
        ("oxc-project/tsgolint", "main", "v" + tools["oxlint-tsgolint"], "Lint"),
        ("mozilla/sccache", "main", sccache_binary(), "Build"),
    ]
    sources, gaps = source_inventory()
    lines = ["", "## Development watch (advisory)", "",
             "Counts cover whole repositories. Check the affected path and reproduce before adopting a fix.",
             "Missing source comparison: " + (", ".join(gaps) or "none"),
             "", "| Consumer | Upstream | Head | Review |", "|---|---|---|---|"]
    with ThreadPoolExecutor(max_workers=4) as pool:
        lines.extend(pool.map(compare_source, branches + sources))
        lines.extend(["", "Service branch comparisons against master (excluding automation and CI prefixes)", ""])
        for repo, links in zip(PROVIDERS, pool.map(provider_branches, PROVIDERS)):
            lines.append(f"- {repo}: {links}")
        repos = ["brave/adblock-rust", *PROVIDERS]
        lines.extend(["", "Open proposals excluding bots", ""])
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
