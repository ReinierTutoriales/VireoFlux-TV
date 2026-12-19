#!/usr/bin/env python3
"""Read-only upstream fix watch for the Cobalt patch series.

Lists Cobalt main commits that touch files our patches change, or the Android TV playback
code, and are not in the pinned LTS branch; lists every LTS commit after the pin; applies the
series to candidate upstream revisions, and reports patches upstream already contains or whose
removal condition names a PR the LTS branch now has.
Findings are advisory: nothing here changes a pin or a patch.
"""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
PATCHES = ROOT / "engine/cobalt/patches"
REPO = "youtube/cobalt"
MAX_ROWS = 60
# Upstream code the APK runs for playback on Android TV, watched beyond the patched files.
PLAYBACK_PATHS = (
    "starboard/android/shared",
    "cobalt/android/apk/app/src/main/java/dev/cobalt/media",
    "media/starboard",
)


def fetch(url):
    headers = {"User-Agent": "VireoFlux-upstream-fix-watch"}
    if url.startswith("https://api.github.com/") and os.getenv("GH_TOKEN"):
        headers["Authorization"] = "Bearer " + os.environ["GH_TOKEN"]
    with urlopen(Request(url, headers=headers), timeout=30) as response:
        return response.read()


def api(endpoint, **params):
    query = "?" + urlencode(params) if params else ""
    return json.loads(fetch(f"https://api.github.com/repos/{REPO}/{endpoint}{query}"))


def api_pages(endpoint, **params):
    page = 1
    while True:
        batch = api(endpoint, per_page=100, page=page, **params)
        yield from batch
        if len(batch) < 100:
            return
        page += 1


def series():
    """Patch names in SERIES order with their removal conditions."""
    entries, condition = [], []
    for line in (PATCHES / "SERIES").read_text().splitlines():
        if line.startswith("# Removal condition:"):
            condition = [line.split(":", 1)[1].strip()]
        elif condition and re.match(r"#\s{3,}\S", line):
            condition.append(line[1:].strip())
        elif line.strip() and not line.startswith("#"):
            entries.append((line.strip(), " ".join(condition)))
            condition = []
    return entries


def patched_files(names):
    """Upstream paths each patch modifies or deletes; files a patch creates are left out."""
    files = {}
    for name in names:
        for section in re.split(r"^(?=diff --git )", (PATCHES / name).read_text(), flags=re.M)[1:]:
            if not re.search(r"^new file mode ", section, re.M):
                files.setdefault(section.split()[2][2:], []).append(name)
    return files


def pr_numbers(message):
    return set(re.findall(r"#(\d{3,6})\b", message))


def first_pr(message):
    match = re.search(r"\(#(\d+)\)", message.splitlines()[0] if message else "")
    return match.group(1) if match else None


def fix_candidates(files, since, lts_prs, main):
    """Main commits touching patched files whose PR number the LTS branch does not mention."""
    found = {}
    for path in sorted(files):
        for commit in api_pages("commits", sha=main, path=path, since=since):
            message = commit["commit"]["message"]
            pr = first_pr(message)
            if pr and pr in lts_prs:
                continue
            entry = found.setdefault(commit["sha"], {
                "date": commit["commit"]["committer"]["date"][:10],
                "subject": message.splitlines()[0],
                "pr": pr,
                "files": set(),
            })
            entry["files"].add(path)
    return sorted(found.items(), key=lambda item: item[1]["date"], reverse=True)


def git(cwd, *args, check=True):
    return subprocess.run(["git", *args], cwd=cwd, capture_output=True, text=True, check=check)


def failing_files(stderr):
    files = set()
    for line in stderr.splitlines():
        match = re.match(r"error: (?:patch failed: )?(\S+?)(?::\d+)?:(?: |$)", line)
        if match:
            files.add(match.group(1))
    return sorted(files)


def compatibility(revision, files, names):
    """Applies the series to upstream files at |revision|; returns per-patch results."""
    results = []
    with tempfile.TemporaryDirectory() as directory:
        tree = Path(directory)
        missing = []
        for path in files:
            try:
                body = fetch(f"https://raw.githubusercontent.com/{REPO}/{revision}/{path}")
            except HTTPError as error:
                if error.code != 404:
                    raise
                missing.append(path)
                continue
            target = tree / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
        git(tree, "init", "-q")
        git(tree, "add", "-A")  # Patches apply to the index only; no commit, so no identity.
        for name in names:
            patch = str(PATCHES / name)
            # Upstream already contains the whole patch when it applies in reverse.
            reverse = git(tree, "apply", "--cached", "--check", "-R", patch, check=False).returncode == 0
            forward = git(tree, "apply", "--cached", "--check", patch, check=False)
            if forward.returncode == 0:
                git(tree, "apply", "--cached", patch)
            results.append((name, forward.returncode == 0, failing_files(forward.stderr), reverse))
    return results, missing


def removal_status(conditions, lts_prs):
    """Per patch: "met" or "pending" when its removal condition names PRs, else "manual"."""
    statuses = []
    for name, text in conditions:
        prs = pr_numbers(text)
        if not prs:
            statuses.append((name, "manual", []))
        else:
            statuses.append((name, "met" if prs <= lts_prs else "pending", sorted(prs)))
    return statuses


def report(lock):
    entries = series()
    names = [name for name, _ in entries]
    files = patched_files(names)
    pin = lock["commit"]
    lts = lock["release"].rsplit(".", 1)[0]
    main = api("commits/main")["sha"]
    lts_head = api(f"commits/{lts}")["sha"]
    since = api(f"compare/{pin}...{main}")["merge_base_commit"]["commit"]["committer"]["date"]
    lts_prs = set()
    for commit in api_pages("commits", sha=lts_head, since=since):
        lts_prs |= pr_numbers(commit["commit"]["message"])

    lines = ["# Upstream fix watch (advisory)", "",
             f"Pin `{pin[:10]}` ({lock['release']}); `{lts}` head `{lts_head[:10]}`; main `{main[:10]}`; "
             f"branch point {since[:10]}. {len(files)} upstream files are patched.", ""]
    lines += ["## Removal conditions", "",
              f"`met`: {lts} now mentions the PRs the condition names; check whether the patch can be dropped. "
              "`pending`: those PRs are not in it yet. `manual`: the condition names no PR, so this watch "
              "cannot evaluate it; a conflict or an already-upstream result below is the signal to review it.", "",
              "| Patch | Status | PRs | Condition |", "|---|---|---|---|"]
    for (name, status, prs), (_, text) in zip(removal_status(entries, lts_prs), entries):
        condition = " ".join(text.split()).replace("|", "\\|")
        lines.append(f"| `{name}` | {status} | {', '.join(f'#{pr}' for pr in prs) or '-'} | {condition} |")

    revisions = [("main", main)] + ([(lts, lts_head)] if lts_head != pin else [])
    for label, revision in revisions:
        results, missing = compatibility(revision, files, names)
        lines += ["", f"## Series against {label} `{revision[:10]}`", "",
                  "| Patch | Applies | Conflicting files | Already upstream |", "|---|---|---|---|"]
        for name, applies, failing, reverse in results:
            lines.append(f"| `{name}` | {'yes' if applies else 'no'} | "
                         f"{', '.join(f'`{f}`' for f in failing) or '-'} | {'yes' if reverse else '-'} |")
        if missing:
            lines += ["", "Removed or moved upstream: " + ", ".join(f"`{f}`" for f in missing)]
        lines += ["", "A patch is checked after the earlier ones that apply, so it can also fail because "
                  "an earlier patch did not apply."]

    if lts_head != pin:
        after = api(f"compare/{pin}...{lts_head}").get("commits", [])
        lines += ["", f"## {lts} commits after the pin ({len(after)})", "",
                  "They ship with the next LTS release; adopt that release rather than single commits.", ""]
        for commit in reversed(after[-MAX_ROWS:]):
            subject = commit["commit"]["message"].splitlines()[0].replace("|", "\\|")
            lines.append(f"- [{commit['sha'][:10]}](https://github.com/{REPO}/commit/{commit['sha']}) {subject}")

    candidates = fix_candidates(files, since, lts_prs, main)
    lines += ["", f"## Main commits on patched files, not in {lts} ({len(candidates)})", "",
              "Review each for fixes to adopt and conflicts to prepare.", "",
              "| Date | Change | Patched files | Patches |", "|---|---|---|---|"]
    for sha, entry in candidates[:MAX_ROWS]:
        link = (f"[#{entry['pr']}](https://github.com/{REPO}/pull/{entry['pr']})" if entry["pr"]
                else f"[{sha[:10]}](https://github.com/{REPO}/commit/{sha})")
        subject = entry["subject"].replace("|", "\\|")
        patches = sorted({name for path in entry["files"] for name in files[path]})
        lines.append(f"| {entry['date']} | {link} {subject} | {len(entry['files'])} | "
                     + ", ".join(p.split("-", 1)[0] for p in patches) + " |")
    if len(candidates) > MAX_ROWS:
        lines.append(f"| | {len(candidates) - MAX_ROWS} older commits not shown | | |")

    # PRs a removal condition names are already carried by a patch.
    adopted = set().union(*(pr_numbers(text) for _, text in entries))
    seen = {sha for sha, _ in candidates}
    playback = [(sha, entry) for sha, entry in fix_candidates(dict.fromkeys(PLAYBACK_PATHS), since, lts_prs, main)
                if sha not in seen and entry["pr"] not in adopted]
    lines += ["", f"## Main commits on Android TV playback code, not in {lts} or a patch ({len(playback)})", "",
              "Check whether each fixes behavior the APK shows; most experiments are off by default.", "",
              "| Date | Change | Paths |", "|---|---|---|"]
    for sha, entry in playback[:MAX_ROWS]:
        link = (f"[#{entry['pr']}](https://github.com/{REPO}/pull/{entry['pr']})" if entry["pr"]
                else f"[{sha[:10]}](https://github.com/{REPO}/commit/{sha})")
        subject = entry["subject"].replace("|", "\\|")
        lines.append(f"| {entry['date']} | {link} {subject} | {', '.join(f'`{p}`' for p in sorted(entry['files']))} |")
    if len(playback) > MAX_ROWS:
        lines.append(f"| | {len(playback) - MAX_ROWS} older commits not shown | |")
    return "\n".join(lines)


def main():
    lock = json.loads((ROOT / "engine/cobalt/upstream.lock").read_text())
    try:
        text = report(lock)
    except Exception as error:
        print(f"Upstream fix watch unavailable: {type(error).__name__}: {error}", file=sys.stderr)
        return 1
    print(text)
    if os.getenv("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a") as stream:
            stream.write(text + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
