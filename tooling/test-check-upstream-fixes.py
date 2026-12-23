"""Host checks for tooling/check-upstream-fixes.py with recorded upstream data, offline."""
import importlib.util
import json
from pathlib import Path

spec = importlib.util.spec_from_file_location(
    "watch", Path(__file__).resolve().parent / "check-upstream-fixes.py")
watch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(watch)

spec = importlib.util.spec_from_file_location(
    "versions", Path(__file__).resolve().parent / "check-upstream-versions.py")
versions = importlib.util.module_from_spec(spec)
spec.loader.exec_module(versions)

versions.fetch = lambda _: json.dumps([
    {"tag_name": tag, "draft": draft, "prerelease": preview}
    for tag, draft, preview in [
        ("27.lts.20", False, False), ("27.lts.22", False, False),
        ("27.lts.30", True, False), ("27.lts.31", False, True), ("28.lts.10", False, False)]
])
assert versions.cobalt_release("27.lts.20") == "27.lts.22"
versions.fetch = lambda _: b'[{"number":780},{"number":"bad"}]'
assert versions.open_proposals("brave/adblock-rust") == "[#780](https://github.com/brave/adblock-rust/pull/780)"

versions.fetch = lambda _: b'[{"number":1,"user":{"type":"Bot"}},{"number":2557,"title":"untrusted"}]'
assert versions.open_proposals("ajayyy/SponsorBlock") == "[#2557](https://github.com/ajayyy/SponsorBlock/pull/2557)"
versions.fetch = lambda _: b'invalid'
assert versions.open_proposals("ajayyy/DeArrow").startswith("Unavailable")

def proposals(url):
    start = 101 if url.endswith("&page=2") else 1
    return json.dumps([{"number": i} for i in range(start, min(start + 100, 102))])


versions.fetch = proposals
assert "[#101]" in versions.open_proposals("ajayyy/DeArrow")
head = "b" * 40
versions.fetch = lambda _: json.dumps([{"name": n, "commit": {"sha": head}}
                                       for n in ("master", "dependabot/test", "thumbnail-cache")])
assert versions.provider_branches("ajayyy/DeArrow") == (
    f"[thumbnail-cache](https://github.com/ajayyy/DeArrow/compare/master...{head})")
entry = ("ajayyy/DeArrow", "master", "a" * 40, "FluxClarity")
versions.fetch = lambda url: json.dumps({"sha": head} if "/commits/" in url else {
    "ahead_by": 8, "behind_by": 1,
    "commits": [{"sha": str(i) * 40, "commit": {"message": "title <untrusted>"}} for i in range(7)],
})
row = versions.compare_source(entry)
assert "8 ahead, 1 behind" in row and "title 0000000" in row and "partial list" in row
assert "<untrusted>" not in row
versions.fetch = lambda _: json.dumps([{"id": head}])
sea = ("redox-os/seahash", None, "a" * 40, "cargo")
assert "gitlab.redox-os.org/redox-os/seahash/-/compare/" in versions.compare_source(sea)
versions.fetch = lambda _: b"invalid"
assert "Unavailable" in versions.compare_source(sea)
assert "Unavailable" in versions.compare_source(entry)

sources, missing = versions.source_inventory()
assert not any(pin.startswith(("libc@", "smallvec@", "psl@")) for pin in missing), missing
for repo, branch in (("rust-lang/libc", "libc-0.2"), ("smallvec/smallvec", "v1")):
    tracked = {ref: sha for name, ref, sha, _ in sources if name == repo}
    assert tracked.get(branch) and tracked[branch] == tracked[None], tracked

entries = watch.series()
names = [name for name, _ in entries]
assert names[0].startswith("0001-") and len(names) == len(set(names))
conditions = dict(entries)
assert all(conditions.values()), "every patch in SERIES needs a removal condition"

files = watch.patched_files(names)
# Modified and deleted upstream files count; files a patch creates do not.
assert "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java" in files
assert "cobalt/shell/android/java/res/mipmap-hdpi/ic_app.png" in files
assert not any(path.endswith("vireoplay_backup_rules.xml") for path in files)

assert watch.first_pr("android: Fix X (#14074)\n\nFollow-up to #13394") == "14074"
assert watch.first_pr("Update DEPS") is None
assert watch.pr_numbers("Cherry pick PR #13663 (#14010)") == {"13663", "14010"}
assert watch.failing_files(
    "error: patch failed: a/b.cc:51\nerror: a/b.cc: patch does not apply\nerror: c/d.png: No such file or directory\n"
) == ["a/b.cc", "c/d.png"]

# Recorded on 2026-12-13: main touched patched files through #14372, which the LTS branch lacks,
# and #13156, which it has.
def commit(sha, date, message):
    return {"sha": sha, "commit": {"message": message, "committer": {"date": date + "T00:00:00Z"}}}

def fake_pages(endpoint, **params):
    if params.get("sha") == "lts":
        return iter([commit("l1", "2026-12-10", "Update version.h for 27.lts.30 (#14593)"),
                     commit("l2", "2026-11-04", "Cherry pick PR #13156: android: Support 10-bit SDR video")])
    # Recorded on 2026-12-18: playback commits on main; #14601 is carried by patch 0010, #13156 is
    # in the LTS branch and m1 already appears under the patched files.
    if params.get("path") == "starboard/android/shared":
        return iter([commit("p1", "2026-12-18", "android: Init video color_metadata_ in ctor (#14152)"),
                     commit("p2", "2026-12-15", "android: Skip non-advancing frames in frame rates (#14601)"),
                     commit("m2", "2026-11-03", "android: Support 10-bit SDR video (#13156)"),
                     commit("m1", "2026-12-02", "cobalt/browser: Make startup origin preconnect default on Android (#14372)")])
    if params.get("path") == "cobalt/browser/cobalt_browser_main_parts.cc":
        return iter([commit("m1", "2026-12-02", "cobalt/browser: Make startup origin preconnect default on Android (#14372)"),
                     commit("m2", "2026-11-03", "android: Support 10-bit SDR video (#13156)")])
    return iter([])

watch.api_pages = fake_pages
lts_prs = set()
for item in fake_pages("commits", sha="lts"):
    lts_prs |= watch.pr_numbers(item["commit"]["message"])
found = watch.fix_candidates(files, "2026-03-11T00:00:00Z", lts_prs, "main")
assert [entry["pr"] for _, entry in found] == ["14372"], found
tracked = entries + [("0010-example.patch", "The pinned Cobalt LTS includes PR #14372.")]
statuses = {name: (status, prs) for name, status, prs in watch.removal_status(tracked, {"14372"})}
assert statuses["0010-example.patch"] == ("met", ["14372"])
assert statuses["0001-vireoplay-content-engine.patch"] == ("manual", [])
assert watch.removal_status(tracked, lts_prs)[-1] == ("0010-example.patch", "pending", ["14372"])

pair = [("pair.patch", "Requires #14372 and #13156")]
assert watch.removal_status(pair, lts_prs) == [("pair.patch", "pending", ["13156", "14372"])]
assert watch.removal_status(pair, lts_prs | {"14372"})[0][1] == "met"

# The report renders from recorded answers without network access.
def fake_api(endpoint, **params):
    if endpoint == "compare/pin...lts":
        return {"commits": [commit("c1", "2026-12-09", "Cherry pick PR #14553: android: Report session closed for unprovisioned DRM sessions"),
                            commit("c2", "2026-12-14", "Update version.h for 27.lts.31 (#14619)")]}
    if endpoint.startswith("compare/"):
        return {"merge_base_commit": {"commit": {"committer": {"date": "2026-03-11T00:00:00Z"}}}}
    return {"sha": "lts" if endpoint.endswith(".lts") else "main"}

watch.api = fake_api
watch.compatibility = lambda revision, paths, patch_names: (
    [(name, name != "0006-vireoplay-native-services.patch",
      ["cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java"] if name.startswith("0006") else [],
      name.startswith("0003")) for name in patch_names], [])
text = watch.report({"commit": "pin", "release": "27.lts.30"})
assert "| `0006-vireoplay-native-services.patch` | no | `cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java` | - |" in text
assert "| `0003-package-local-modules.patch` | yes | - | yes |" in text
assert "[#14372](https://github.com/youtube/cobalt/pull/14372)" in text
assert "| `0002-tv-launcher-identity.patch` | manual | - | Upstream exposes" in text
assert "## Series against 27.lts" in text  # the LTS head moved past the pin
# Every LTS commit after the pin is listed, newest first.
lts_section = text.split("## 27.lts commits after the pin (2)")[1]
assert lts_section.index("27.lts.31") < lts_section.index("unprovisioned DRM sessions")
# Playback commits on main: only the one not in the LTS branch, a patch or the patched-files table.
playback = text.split("## Main commits on Android TV playback code, not in 27.lts or a patch (1)")[1]
assert "[#14152](https://github.com/youtube/cobalt/pull/14152)" in playback
assert "#14601" not in playback and "#13156" not in playback and "#14372" not in playback
print("Upstream fix watch: host checks passed")
