#!/usr/bin/env python3
"""Runs the release-apk "Draft or publish the release" step against a stand-in `gh` and `git`.

The script is taken verbatim from .github/workflows/release-apk.yml. The stand-ins answer from a
scenario and record every call, so the test checks what the step would do on GitHub: nothing is
created or made public when the tag names another commit, a reviewed draft is promoted in place,
and a published release is accepted on retry only with the same asset digest and notes.
"""

from __future__ import annotations

import hashlib
import json
import os
import pathlib
import subprocess
import sys
import tempfile


ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKFLOW = ROOT / ".github/workflows/release-apk.yml"
STEP = "Draft or publish the release"
SHA = "a" * 40
OTHER_SHA = "b" * 40
APK = "VireoFlux-TV-9.9.9-armeabi-v7a-gold.apk"
APK_BYTES = b"apk bytes for the release promotion test"
TAG = "v9.9.9"

FAKE_GH = r'''#!/usr/bin/env python3
import json, os, sys
state = json.load(open(os.environ["FAKE_STATE"]))
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(" ".join(sys.argv[1:]) + "\n")
args = sys.argv[1:]
tag = state["tag"]
def out(value):
    print(value if isinstance(value, str) else json.dumps(value))
    sys.exit(0)
if args[:2] == ["release", "view"]:
    sys.exit(0 if state.get("release") else 1)
if args[:2] in (["release", "create"], ["release", "edit"]):
    sys.exit(0)
if args[0] == "api":
    path = next(a for a in args[1:] if not a.startswith("-") and a not in ("GET", "DELETE"))
    if path.endswith(f"/git/ref/tags/{tag}"):
        sys.exit(0 if state.get("tag_sha") else 1)
    if path.endswith(f"/commits/{tag}"):
        if state.get("tag_sha"):
            out(state["tag_sha"])
        # After a publish the tag exists at the release target.
        if state.get("published_tag_sha"):
            out(state["published_tag_sha"])
        sys.exit(1)
    if "/releases?per_page=100" in path:
        out([state["release"]] if state.get("release") else [])
    if path.endswith(f"/releases/tags/{tag}"):
        out({"tag_name": tag, "name": "x", "draft": False, "prerelease": False,
             "published_at": "2026-12-16T00:00:00Z", "body": "notes", "assets": []})
sys.stderr.write("unexpected gh call: " + " ".join(args) + "\n")
sys.exit(2)
'''

FAKE_GIT = r'''#!/usr/bin/env bash
echo "git $*" >> "$FAKE_LOG"
case "$1" in
  init) mkdir -p "${@: -1}" ;;
  diff) exit 1 ;;  # the mirror file always changes in these scenarios
  -c) [[ " $* " == *" fetch "* ]] && exit 1 ;;
esac
exit 0
'''


def step_script() -> str:
    """The step's `run: |` block, dedented (plain text parsing: no YAML module on the runner)."""
    lines = WORKFLOW.read_text().splitlines()
    try:
        start = next(i for i, line in enumerate(lines) if line.strip() == f"- name: {STEP}")
        run = next(i for i in range(start + 1, len(lines)) if lines[i].strip() == "run: |")
    except StopIteration:
        sys.exit(f"step {STEP!r} with a run block not found")
    indent = None
    body = []
    for line in lines[run + 1 :]:
        if line.strip():
            width = len(line) - len(line.lstrip(" "))
            if indent is None:
                indent = width
            if width < indent:
                break
        body.append(line[indent:] if indent is not None and line.strip() else "")
    return "\n".join(body).rstrip() + "\n"


def run(scenario: dict, publish: bool) -> tuple[int, list[str]]:
    digest = hashlib.sha256(APK_BYTES).hexdigest()
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        out = tmp_path / "out"
        (out / "apks").mkdir(parents=True)
        (out / "apks" / APK).write_bytes(APK_BYTES)
        (out / "vireoflux-artifact-manifest.json").write_text(
            json.dumps({"apk_file": APK, "apk_sha256": digest})
        )
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        for name, body in (("gh", FAKE_GH), ("git", FAKE_GIT)):
            path = bin_dir / name
            path.write_text(body)
            path.chmod(0o755)
        release = scenario.get("release")
        if release is not None:
            release = {
                "tag_name": TAG,
                "draft": release["draft"],
                "target_commitish": release.get("target", SHA),
                "body": release.get("body", f"text\n{digest}  {APK}\n"),
                "assets": [{
                    "name": APK,
                    "size": release.get("size", len(APK_BYTES)),
                    "digest": release.get("digest", f"sha256:{digest}"),
                }],
            }
        state = {"tag": TAG, "tag_sha": scenario.get("tag_sha"), "release": release,
                 "published_tag_sha": scenario.get("published_tag_sha", SHA)}
        (tmp_path / "state.json").write_text(json.dumps(state))
        log = tmp_path / "calls.log"
        log.touch()
        script = tmp_path / "step.sh"
        script.write_text(step_script())
        env = {
            **os.environ,
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "OUT": str(out),
            "SHA": SHA,
            "GH_REPO": "owner/repo",
            "GH_TOKEN": "token",
            "PUBLISH": "true" if publish else "false",
            "CHANNEL_BRANCH": "rules-channel",
            "RUNNER_TEMP": str(tmp_path),
            "GITHUB_STEP_SUMMARY": str(tmp_path / "summary.md"),
            "RUN_ID": "1",
            "FAKE_STATE": str(tmp_path / "state.json"),
            "FAKE_LOG": str(log),
        }
        result = subprocess.run(["bash", str(script)], cwd=ROOT, env=env, capture_output=True, text=True)
        return result.returncode, log.read_text().splitlines()


def publishing(calls: list[str]) -> list[str]:
    return [c for c in calls if c.startswith(("release create", "release edit")) or "-X DELETE" in c]


def main() -> None:
    failures = 0

    def check(ok: bool, what: str, calls: list[str]) -> None:
        nonlocal failures
        if not ok:
            failures += 1
            print(f"FAIL: {what}\n  calls: {calls}", file=sys.stderr)

    code, calls = run({"tag_sha": OTHER_SHA, "release": {"draft": True}}, publish=True)
    check(code != 0 and not publishing(calls), "tag at another commit: no promotion of the draft", calls)

    code, calls = run({"tag_sha": OTHER_SHA}, publish=True)
    check(code != 0 and not publishing(calls), "tag at another commit: no new release", calls)

    code, calls = run({"tag_sha": OTHER_SHA}, publish=False)
    check(code != 0 and not publishing(calls), "tag at another commit: no draft", calls)

    code, calls = run({"release": {"draft": True}}, publish=True)
    edits = [c for c in calls if c.startswith("release edit")]
    check(code == 0 and len(edits) == 1 and "--draft=false" in edits[0] and not
          [c for c in publishing(calls) if not c.startswith("release edit")],
          "matching draft: promoted in place, never deleted or recreated", calls)
    check(any(c.startswith("git ") and "push" in c for c in calls), "matching draft: mirror updated", calls)

    code, calls = run({"release": {"draft": True, "digest": "sha256:" + "0" * 64}}, publish=True)
    check(code != 0 and not publishing(calls), "draft with other bytes: left as is", calls)

    code, calls = run({"tag_sha": SHA, "release": {"draft": False}}, publish=True)
    check(code == 0 and not publishing(calls), "published retry with the same build: mirror only", calls)

    code, calls = run({"tag_sha": SHA, "release": {"draft": False, "body": "notes without the digest"}}, publish=True)
    check(code != 0 and not publishing(calls), "published retry without the digest line: refused", calls)

    code, calls = run({}, publish=False)
    creates = [c for c in calls if c.startswith("release create")]
    check(code == 0 and len(creates) == 1 and "--draft" in creates[0], "new build: one draft", calls)

    code, calls = run({"published_tag_sha": OTHER_SHA}, publish=True)
    check(code != 0, "tag created at another commit during publish: the mirror is not updated", calls)
    check(not any(c.startswith("git ") and "push" in c for c in calls), "no mirror push after a wrong tag", calls)

    if failures:
        sys.exit(1)
    print("release promotion: all scenarios passed")


if __name__ == "__main__":
    main()
