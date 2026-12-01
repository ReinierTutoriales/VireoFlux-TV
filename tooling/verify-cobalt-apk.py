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
        if archive.testzip() is not None:
            raise ValueError("APK ZIP integrity check failed")
    print(f"Verified APK integrity and native ABI: {abi}")

if __name__ == "__main__":
    verify(Path(sys.argv[1]))
