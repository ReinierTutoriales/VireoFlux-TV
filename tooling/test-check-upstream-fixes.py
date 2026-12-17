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

entries = watch.series()
names = [name for name, _ in entries]
assert names[0].startswith("0001-") and len(names) == len(set(names))
conditions = dict(entries)
assert all(conditions.values()), "every patch in SERIES needs a removal condition"

files = watch.patched_files(names)
# Modified and deleted upstream files count; files a patch creates do not.
assert "cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java" in files
assert "cobalt/shell/android/java/res/mipmap-hdpi/ic_app.png" in files
assert not any(path.endswith("vireoflux_backup_rules.xml") for path in files)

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
assert statuses["0001-vireoflux-content-engine.patch"] == ("manual", [])
assert watch.removal_status(tracked, lts_prs)[-1] == ("0010-example.patch", "pending", ["14372"])

pair = [("pair.patch", "Requires #14372 and #13156")]
assert watch.removal_status(pair, lts_prs) == [("pair.patch", "pending", ["13156", "14372"])]
assert watch.removal_status(pair, lts_prs | {"14372"})[0][1] == "met"

# The report renders from recorded answers without network access.
def fake_api(endpoint, **params):
    if endpoint.startswith("compare/"):
        return {"merge_base_commit": {"commit": {"committer": {"date": "2026-03-11T00:00:00Z"}}}}
    return {"sha": "lts" if endpoint.endswith(".lts") else "main"}

watch.api = fake_api
watch.compatibility = lambda revision, paths, patch_names: (
    [(name, name != "0006-vireoflux-native-services.patch",
      ["cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java"] if name.startswith("0006") else [],
      name.startswith("0003")) for name in patch_names], [])
text = watch.report({"commit": "pin", "release": "27.lts.30"})
assert "| `0006-vireoflux-native-services.patch` | no | `cobalt/android/apk/app/src/main/java/dev/cobalt/coat/CobaltActivity.java` | - |" in text
assert "| `0003-package-local-modules.patch` | yes | - | yes |" in text
assert "[#14372](https://github.com/youtube/cobalt/pull/14372)" in text
assert "| `0002-tv-launcher-identity.patch` | manual | - | Upstream exposes" in text
assert "## Series against 27.lts" in text  # the LTS head moved past the pin
print("Upstream fix watch: host checks passed")
