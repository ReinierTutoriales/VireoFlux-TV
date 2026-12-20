#!/usr/bin/env python3
"""Runs the release-apk "Draft or publish the release" step against a stand-in `gh` and `git`.

The script is taken verbatim from .github/workflows/release-apk.yml. The stand-in `gh` keeps the
tag, the release and its asset in a state file and changes them as GitHub would (creating a
public release without --verify-tag also creates a missing tag at its target), and every call
is recorded. The test checks what the step would change on GitHub: nothing when the tag names
another commit or cannot be read, a reviewed draft promoted in place after the tag is pinned,
and a mirror written only from a public release whose notes FluxUpdate reads as this APK.

With --emit-mirror DIR, run only the two publishing scenarios and write their mirrors to
DIR for tests/regression/release-mirror-contract.test.ts, which reads them with FluxUpdate.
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
REPO = "ReinierTutoriales/VireoFlux-TV"
SHA = "a" * 40
OTHER_SHA = "b" * 40
VERSION = "9.9.9"
ABI = "armeabi-v7a"
APK = f"VireoFlux-TV-{VERSION}-{ABI}-gold.apk"
APK_BYTES = b"apk bytes for the release promotion test"
DIGEST = hashlib.sha256(APK_BYTES).hexdigest()
TAG = f"v{VERSION}"
URL = f"https://github.com/{REPO}/releases/download/{TAG}/{APK}"

FAKE_GH = r'''#!/usr/bin/env python3
import hashlib, json, os, sys
state_path = os.environ["FAKE_STATE"]
state = json.load(open(state_path))
args = sys.argv[1:]
with open(os.environ["FAKE_LOG"], "a") as log:
    log.write(" ".join(args) + "\n")
tag, repo = state["tag"], state["repo"]

def save():
    json.dump(state, open(state_path, "w"))

def out(value):
    print(value if isinstance(value, str) else json.dumps(value))
    sys.exit(0)

def fail(message):
    sys.stderr.write(message + "\n")
    sys.exit(1)

def flag(name):
    return args[args.index(name) + 1] if name in args else None

def public(release):
    body = state.get("public_body", release["body"])
    return {"tag_name": tag, "name": release["name"], "draft": release["draft"], "prerelease": False,
            "target_commitish": release["target_commitish"], "published_at": "2026-12-16T00:00:00Z",
            "body": body, "assets": release["assets"]}

if args[:2] == ["release", "view"]:
    sys.exit(0 if state.get("release") else 1)
if args[:2] == ["release", "create"]:
    draft = "--draft" in args
    if not draft:
        if state.get("tag_sha") is None:
            if "--verify-tag" in args:
                fail(f"tag {tag} doesn't exist in the repo, aborting due to --verify-tag flag")
            state["tag_sha"] = flag("--target") or "main"
    apk_path = args[-1]
    data = open(apk_path, "rb").read()
    name = os.path.basename(apk_path)
    state["release"] = {
        "draft": draft, "name": flag("--title"), "target_commitish": flag("--target") or state.get("tag_sha"),
        "body": open(flag("--notes-file")).read(),
        "assets": [{"name": name, "size": len(data), "digest": "sha256:" + hashlib.sha256(data).hexdigest(),
                    "browser_download_url": f"https://github.com/{repo}/releases/download/{tag}/{name}"}],
    }
    save()
    sys.exit(0)
if args[:2] == ["release", "edit"]:
    release = state["release"]
    if "--draft=false" in args:
        if state.get("tag_sha") is None:
            state["tag_sha"] = release["target_commitish"]
        release["draft"] = False
    if flag("--notes-file"):
        release["body"] = open(flag("--notes-file")).read()
    save()
    sys.exit(0)
if args[0] == "api":
    path = next(a for a in args[1:] if a.startswith("repos/"))
    if path.endswith(f"/git/ref/tags/{tag}"):
        if state.get("tag_error"):
            fail(f"gh: {state['tag_error']}")
        if state.get("tag_sha") is None:
            fail("gh: Not Found (HTTP 404)")
        out({"ref": f"refs/tags/{tag}", "object": {"type": "commit", "sha": state["tag_sha"]}})
    if path.endswith(f"/commits/{tag}"):
        if state.get("tag_error"):
            fail(f"gh: {state['tag_error']}")
        if state.get("tag_sha") is None:
            fail("gh: No commit found for SHA: " + tag + " (HTTP 422)")
        out(state["tag_sha"])
    if path.endswith("/git/refs") and "POST" in args:
        if state.get("tag_sha") is not None:
            fail("gh: Reference already exists (HTTP 422)")
        # A tag pushed by someone else at the same moment wins the race.
        fields = dict(a.split("=", 1) for a in args if "=" in a and a.split("=", 1)[0] in ("ref", "sha"))
        state["tag_sha"] = state.get("race_tag_sha") or fields["sha"]
        save()
        out({"ref": fields["ref"]})
    if "/releases?per_page=100" in path:
        release = state.get("release")
        out([dict(public(release), tag_name=tag)] if release else [])
    if path.endswith(f"/releases/tags/{tag}"):
        release = state.get("release")
        if not release or release["draft"]:
            fail("gh: Not Found (HTTP 404)")
        out(public(release))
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


def notes(*lines: str) -> str:
    return "Release notes\n```\n" + "\n".join(lines) + "\n```\n"


def release(draft: bool, **overrides) -> dict:
    value = {
        "draft": draft,
        "name": f"VireoFlux TV {VERSION}",
        "target_commitish": SHA,
        "body": notes(f"{DIGEST}  {APK}"),
        "assets": [{"name": APK, "size": len(APK_BYTES), "digest": f"sha256:{DIGEST}",
                    "browser_download_url": URL}],
    }
    value.update(overrides)
    return value


class Result:
    def __init__(self, code: int, calls: list[str], state: dict, mirror: str | None, stderr: str):
        self.code, self.calls, self.state, self.mirror, self.stderr = code, calls, state, mirror, stderr

    @property
    def mutations(self) -> list[str]:
        return [c for c in self.calls
                if c.startswith(("release create", "release edit", "release delete", "release upload"))
                or ("api" in c.split()[:1] and ("POST" in c or "PATCH" in c or "DELETE" in c))]

    @property
    def mirror_pushed(self) -> bool:
        return any(c.startswith("git ") and " push " in f" {c} " for c in self.calls)


def run(scenario: dict, publish: bool) -> Result:
    with tempfile.TemporaryDirectory() as tmp:
        tmp_path = pathlib.Path(tmp)
        out = tmp_path / "out"
        (out / "apks").mkdir(parents=True)
        (out / "apks" / APK).write_bytes(APK_BYTES)
        (out / "vireoflux-artifact-manifest.json").write_text(json.dumps({"apk_file": APK, "apk_sha256": DIGEST}))
        bin_dir = tmp_path / "bin"
        bin_dir.mkdir()
        for name, body in (("gh", FAKE_GH), ("git", FAKE_GIT)):
            path = bin_dir / name
            path.write_text(body)
            path.chmod(0o755)
        state = {"tag": TAG, "repo": REPO, **scenario}
        state_path = tmp_path / "state.json"
        state_path.write_text(json.dumps(state))
        log = tmp_path / "calls.log"
        log.touch()
        script = tmp_path / "step.sh"
        script.write_text(step_script())
        env = {
            **os.environ,
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "OUT": str(out),
            "SHA": SHA,
            "GH_REPO": REPO,
            "GH_TOKEN": "token",
            "PUBLISH": "true" if publish else "false",
            "CHANNEL_BRANCH": "rules-channel",
            "RUNNER_TEMP": str(tmp_path),
            "GITHUB_STEP_SUMMARY": str(tmp_path / "summary.md"),
            "RUN_ID": "1",
            "FAKE_STATE": str(state_path),
            "FAKE_LOG": str(log),
        }
        result = subprocess.run(["bash", str(script)], cwd=ROOT, env=env, capture_output=True, text=True)
        mirror_path = tmp_path / "latest-release.json"
        mirror = mirror_path.read_text() if mirror_path.exists() else None
        return Result(result.returncode, log.read_text().splitlines(), json.loads(state_path.read_text()),
                      mirror, result.stderr)


def main() -> None:
    emit_dir = None
    if len(sys.argv) == 3 and sys.argv[1] == "--emit-mirror":
        emit_dir = pathlib.Path(sys.argv[2])
        emit_dir.mkdir(parents=True, exist_ok=True)
    elif len(sys.argv) != 1:
        sys.exit("usage: test-release-promotion.py [--emit-mirror DIR]")
    failures = 0

    def check(ok: bool, what: str, result: Result) -> None:
        nonlocal failures
        if not ok:
            failures += 1
            print(f"FAIL: {what}\n  exit: {result.code}\n  calls: {result.calls}\n  stderr: {result.stderr.strip()}",
                  file=sys.stderr)

    def untouched(result: Result, what: str) -> None:
        check(result.code != 0 and not result.mutations and not result.mirror_pushed,
              f"{what}: step fails with no change on GitHub and no mirror", result)

    # A reviewed draft: the tag is pinned first, then the draft is promoted in place.
    result = run({"release": release(True)}, publish=True)
    edits = [c for c in result.calls if c.startswith("release edit")]
    pin = next((i for i, c in enumerate(result.calls) if "git/refs" in c and "POST" in c), None)
    edit = next((i for i, c in enumerate(result.calls) if c.startswith("release edit")), None)
    check(result.code == 0 and len(edits) == 1 and "--draft=false" in edits[0]
          and not [c for c in result.mutations if c.startswith(("release create", "release delete"))],
          "matching draft: promoted in place, never deleted or recreated", result)
    check(pin is not None and edit is not None and pin < edit and result.state["tag_sha"] == SHA,
          "matching draft: tag pinned to the verified commit before the draft is made public", result)
    check(result.mirror_pushed and result.mirror is not None, "matching draft: mirror updated", result)
    if emit_dir and result.mirror:
        (emit_dir / "promoted-draft.json").write_text(result.mirror)

    # A new public release: tag pinned, then created with --verify-tag.
    result = run({}, publish=True)
    creates = [c for c in result.calls if c.startswith("release create")]
    check(result.code == 0 and len(creates) == 1 and "--verify-tag" in creates[0] and "--draft" not in creates[0]
          and result.state["tag_sha"] == SHA and result.mirror_pushed,
          "new release: tag pinned, created with --verify-tag, mirror updated", result)
    if emit_dir and result.mirror:
        (emit_dir / "new-release.json").write_text(result.mirror)

    if emit_dir:
        sys.exit(1 if failures else 0)

    # The tag names another commit.
    untouched(run({"tag_sha": OTHER_SHA, "release": release(True)}, publish=True), "tag at another commit, draft")
    untouched(run({"tag_sha": OTHER_SHA}, publish=True), "tag at another commit, new release")
    untouched(run({"tag_sha": OTHER_SHA}, publish=False), "tag at another commit, draft only")

    # The tag cannot be read: an error is not an absent tag.
    for error in ("Service Unavailable (HTTP 503)", "Bad credentials (HTTP 401)", "error connecting to api.github.com"):
        untouched(run({"tag_error": error, "release": release(True)}, publish=True), f"tag read error ({error}), draft")
        untouched(run({"tag_error": error}, publish=True), f"tag read error ({error}), new release")
        untouched(run({"tag_error": error}, publish=False), f"tag read error ({error}), draft only")

    untouched(run({"release": release(True, assets=[{"name": APK, "size": len(APK_BYTES),
                                                     "digest": "sha256:" + "0" * 64, "browser_download_url": URL}])},
                  publish=True), "draft with other bytes")

    # A tag pushed by someone else between the read and the pin: nothing is published.
    # The pin itself is the one change; nothing is published.
    result = run({"race_tag_sha": OTHER_SHA}, publish=True)
    check(result.code != 0 and not [c for c in result.mutations if c.startswith("release ")] and not result.mirror_pushed,
          "tag race: no release created or promoted", result)

    # A published retry with the same build changes nothing and completes the mirror.
    result = run({"tag_sha": SHA, "release": release(False)}, publish=True)
    check(result.code == 0 and not result.mutations and result.mirror_pushed,
          "published retry with the same build: mirror only", result)

    # Notes FluxUpdate would not read as this APK: no mirror, whatever the asset says.
    for what, body in (
        ("no digest line", "notes without the digest"),
        ("digest line for another file name", notes(f"{DIGEST}  {APK}.old")),
        ("a wrong digest before the right one", notes(f"{'0' * 64}  {APK}", f"{DIGEST}  {APK}")),
        ("the right digest twice", notes(f"{DIGEST}  {APK}", f"{DIGEST}  {APK}")),
        ("a wrong digest only", notes(f"{'0' * 64}  {APK}")),
    ):
        result = run({"tag_sha": SHA, "release": release(False, body=body)}, publish=True)
        check(result.code != 0 and not result.mutations and not result.mirror_pushed,
              f"published retry with {what}: refused", result)

    # The public answer after promotion differs from what was sent: the mirror is not written.
    result = run({"release": release(True), "public_body": notes(f"{'0' * 64}  {APK}")}, publish=True)
    check(result.code != 0 and not result.mirror_pushed, "public notes changed after promotion: no mirror", result)
    for what, asset in (
        ("another size", {"size": len(APK_BYTES) + 1}),
        ("another download URL", {"browser_download_url": URL + "?x"}),
    ):
        broken = dict(release(False)["assets"][0], **asset)
        result = run({"tag_sha": SHA, "release": release(False, assets=[broken])}, publish=True)
        check(result.code != 0 and not result.mirror_pushed, f"published asset with {what}: no mirror", result)
    result = run({"tag_sha": SHA, "release": release(False, assets=[])}, publish=True)
    check(result.code != 0 and not result.mirror_pushed, "published release without the APK: no mirror", result)

    # Draft only: one draft, no tag, no mirror.
    result = run({}, publish=False)
    creates = [c for c in result.calls if c.startswith("release create")]
    check(result.code == 0 and len(creates) == 1 and "--draft" in creates[0] and result.state.get("tag_sha") is None
          and not result.mirror_pushed, "new build without publish: one draft, no tag", result)

    if failures:
        sys.exit(1)
    print("release promotion: all scenarios passed")


if __name__ == "__main__":
    main()
