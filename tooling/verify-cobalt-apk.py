#!/usr/bin/env python3
"""Validate the generated APK against its build manifest."""
import hashlib
import json
from pathlib import Path
import sys
import zipfile

def verify(out: Path) -> None:
    apk = out / "apks" / "Cobalt.apk"
    manifest = json.loads((out / "vireoflux-artifact-manifest.json").read_text())
    if manifest["apk_file"] != apk.name or manifest["apk_size_bytes"] != apk.stat().st_size:
        raise ValueError("APK name or size mismatch")
    with apk.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != manifest["apk_sha256"]:
            raise ValueError("APK SHA-256 mismatch")
    abi = {"android-arm64": "arm64-v8a", "android-arm": "armeabi-v7a", "android-x86": "x86"}[manifest["platform"]]
    with zipfile.ZipFile(apk) as archive:
        names = archive.namelist()
        if "AndroidManifest.xml" not in names or not any(n.startswith(f"lib/{abi}/") and n.endswith(".so") for n in names):
            raise ValueError("APK manifest or expected native ABI missing")
        content_filter = f"lib/{abi}/libvireoflux_content_filter.so"
        if names.count(content_filter) != 1:
            raise ValueError("Content filter module missing or duplicated")
        with archive.open(content_filter) as stream:
            if stream.read(4) != b"\x7fELF":
                raise ValueError("Content filter module is not an ELF shared object")
        rules_path = "assets/vireoflux/default-rules.txt"
        if names.count(rules_path) != 1:
            raise ValueError("Bundled rules missing or duplicated")
        rules = archive.getinfo(rules_path)
        if rules.compress_type != zipfile.ZIP_STORED:
            raise ValueError("Bundled rules must be uncompressed for memory mapping")
        digest_file = Path(__file__).resolve().parents[1] / "engine/content-filter/lists/default-rules.sha256"
        with archive.open(rules) as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != digest_file.read_text().strip():
                raise ValueError("Bundled rules SHA-256 mismatch")
        module_dir = "assets/vireoflux/modules/"
        bundle = module_dir + "vireoflux-modules.js"
        metadata = module_dir + "manifest.json"
        if names.count(bundle) != 1 or names.count(metadata) != 1:
            raise ValueError("Module assets missing or duplicated")
        raw_metadata = archive.read(metadata)
        if hashlib.sha256(raw_metadata).hexdigest() != manifest["module_manifest_sha256"]:
            raise ValueError("Module manifest SHA-256 mismatch")
        expected = json.loads(raw_metadata)
        with archive.open(bundle) as stream:
            if hashlib.file_digest(stream, "sha256").hexdigest() != expected["bundleSha256"]:
                raise ValueError("Module bundle SHA-256 mismatch")
        if archive.testzip() is not None:
            raise ValueError("APK ZIP integrity check failed")
    print(f"Verified APK integrity, native ABI {abi} and content filter module")

if __name__ == "__main__":
    verify(Path(sys.argv[1]))
