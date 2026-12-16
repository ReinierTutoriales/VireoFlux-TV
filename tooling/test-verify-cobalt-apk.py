"""Exercise the bundled rule contract against the final APK verifier."""
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
import zipfile

TOOLING = Path(__file__).resolve().parent
RULES = TOOLING.parent / "engine/content-filter/lists/default-rules.txt"


def shared_object(machine=183, stack_flags=6, relro=True, dynamic=((30, 8),)):
    """Build a minimal little-endian ELF64 shared object header for the verifier."""
    segments = [(0x6474E551, stack_flags, 0, 0)]
    if relro:
        segments.append((0x6474E552, 4, 0, 0))
    entries = b"".join(struct.pack("<qQ", tag, value) for tag, value in (*dynamic, (0, 0)))
    dynamic_offset = 64 + 56 * (len(segments) + 1)
    segments.append((2, 6, dynamic_offset, len(entries)))
    header = b"\x7fELF" + bytes([2, 1, 1]) + bytes(9) + struct.pack(
        "<HHIQQQIHHHHHH", 3, machine, 1, 0, 64, 0, 0, 64, 56, len(segments), 0, 0, 0)
    table = b"".join(struct.pack("<IIQQQQQQ", kind, flags, offset, 0, 0, size, size, 8)
                     for kind, flags, offset, size in segments)
    return header + table + entries


def write_library(archive, name, data, aligned=True):
    """Stores a native library the way zipalign -p does: its data starts on a page boundary."""
    info = zipfile.ZipInfo(name)
    data_offset = archive.fp.tell() + 30 + len(name.encode())
    info.extra = bytes((-data_offset) % 4096 + (0 if aligned else 1))
    archive.writestr(info, data)


FAKE_APKSIGNER = """#!/bin/sh
cat <<OUT
Verifies
Verified using v1 scheme (JAR signing): true
Verified using v2 scheme (APK Signature Scheme v2): $FAKE_V2
Number of signers: $FAKE_SIGNERS
Signer #1 certificate DN: CN=Fixture
Signer #1 certificate SHA-256 digest: $FAKE_DIGEST
OUT
exit $FAKE_EXIT
"""
RELEASE_DIGEST = "ab" * 32


MODULES = {
    "missing module": None,
    "non-ELF module": b"fixture",
    "foreign ABI module": shared_object(machine=62),
    "executable stack module": shared_object(stack_flags=7),
    "module without RELRO": shared_object(relro=False),
    "lazy binding module": shared_object(dynamic=()),
    "text relocation module": shared_object(dynamic=((30, 8), (22, 0))),
    "truncated module": shared_object()[:70],
}


class BundledRulesTest(unittest.TestCase):
    def test_packaging(self):
        rules = RULES.read_bytes()
        bundle = b"local runtime fixture"
        metadata = json.dumps({"bundleSha256": hashlib.sha256(bundle).hexdigest()}).encode()
        for label, data, compression, error in (
            ("valid", rules, zipfile.ZIP_STORED, None),
            ("unaligned library", rules, zipfile.ZIP_STORED, "not page aligned"),
            ("unnamed APK", rules, zipfile.ZIP_STORED, "does not state version, ABI arm64-v8a"),
            ("APK named for another ABI", rules, zipfile.ZIP_STORED, "does not state version, ABI arm64-v8a"),
            ("manifest without ABI", rules, zipfile.ZIP_STORED, "APK ABI or size mismatch"),
            ("missing bundle", rules, zipfile.ZIP_STORED, "Module assets missing"),
            ("changed bundle", rules, zipfile.ZIP_STORED, "Module bundle SHA-256"),
            ("changed metadata", rules, zipfile.ZIP_STORED, "Module manifest SHA-256"),
            ("missing", None, zipfile.ZIP_STORED, "missing"),
            ("compressed", rules, zipfile.ZIP_DEFLATED, "uncompressed"),
            ("modified", rules + b"!", zipfile.ZIP_STORED, "SHA-256"),
            ("missing module", rules, zipfile.ZIP_STORED, "Content filter module missing"),
            ("non-ELF module", rules, zipfile.ZIP_STORED, "not an ELF"),
            ("foreign ABI module", rules, zipfile.ZIP_STORED, "not an arm64-v8a shared object"),
            ("executable stack module", rules, zipfile.ZIP_STORED, "non-executable stack"),
            ("module without RELRO", rules, zipfile.ZIP_STORED, "lacks RELRO"),
            ("lazy binding module", rules, zipfile.ZIP_STORED, "lacks BIND_NOW"),
            ("text relocation module", rules, zipfile.ZIP_STORED, "text relocations"),
            ("truncated module", rules, zipfile.ZIP_STORED, "truncated"),
        ):
            with self.subTest(label=label), tempfile.TemporaryDirectory() as temp:
                out = Path(temp)
                apk = out / "apks" / {
                    "unnamed APK": "Cobalt.apk",
                    "APK named for another ABI": "VireoFlux-TV-0.1.0-armeabi-v7a-devel.apk",
                }.get(label, "VireoFlux-TV-0.1.0-arm64-v8a-devel.apk")
                apk.parent.mkdir()
                with zipfile.ZipFile(apk, "w") as archive:
                    archive.writestr("AndroidManifest.xml", b"fixture")
                    write_library(archive, "lib/arm64-v8a/libfixture.so", b"fixture",
                                  aligned=label != "unaligned library")
                    module = MODULES.get(label, shared_object())
                    if module is not None:
                        write_library(archive, "lib/arm64-v8a/libvireoflux_content_filter.so", module)
                    archive.writestr("assets/vireoflux/modules/manifest.json",
                                     metadata + b" " if label == "changed metadata" else metadata)
                    if label != "missing bundle":
                        archive.writestr("assets/vireoflux/modules/vireoflux-modules.js",
                                         b"other" if label == "changed bundle" else bundle)
                    if data is not None:
                        archive.writestr("assets/vireoflux/default-rules.txt", data, compression)
                manifest = dict(apk_file=apk.name, apk_size_bytes=apk.stat().st_size,
                                apk_sha256=hashlib.sha256(apk.read_bytes()).hexdigest(),
                                platform="android-arm64",
                                **({} if label == "manifest without ABI" else {"abi": "arm64-v8a"}),
                                module_manifest_sha256=hashlib.sha256(metadata).hexdigest())
                (out / "vireoflux-artifact-manifest.json").write_text(json.dumps(manifest))
                result = subprocess.run([sys.executable, TOOLING / "verify-cobalt-apk.py", out],
                                        capture_output=True, text=True)
                if error:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(error, result.stderr)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)
                    report = json.loads((out / "vireoflux-apk-size.json").read_text())
                    components = {item["component"]: item for item in report["components"]}
                    self.assertEqual(report["apk_size_bytes"], apk.stat().st_size)
                    with zipfile.ZipFile(apk) as archive:
                        self.assertEqual(sum(item["files"] for item in report["components"]),
                                         len(archive.infolist()))
                    self.assertIn("lib/arm64-v8a/libvireoflux_content_filter.so", components)
                    self.assertEqual(components["assets/vireoflux"]["files"], 3)
                    self.assertIn("| Component | Files |", result.stdout)


class SignatureTest(unittest.TestCase):
    def test_release_certificate(self):
        sys.path.insert(0, str(TOOLING))
        verifier = __import__("verify-cobalt-apk")
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            apksigner = temp / "apksigner"
            apksigner.write_text(FAKE_APKSIGNER)
            apksigner.chmod(0o755)
            expected = temp / "release-certificate.sha256"
            expected.write_text(":".join(RELEASE_DIGEST[i:i + 2] for i in range(0, 64, 2)).upper() + "\n")
            for label, env, cert, error in (
                ("release key", {}, expected, None),
                ("any key without expectation", {"FAKE_DIGEST": "cd" * 32}, None, None),
                ("debug key", {"FAKE_DIGEST": "cd" * 32}, expected, "is not the release certificate"),
                ("does not verify", {"FAKE_EXIT": "1"}, expected, "does not verify"),
                ("two signers", {"FAKE_SIGNERS": "2"}, expected, "exactly one signer"),
                ("v1 only", {"FAKE_V2": "false"}, expected, "v2 or v3"),
            ):
                with self.subTest(label=label):
                    values = {"FAKE_V2": "true", "FAKE_SIGNERS": "1", "FAKE_DIGEST": RELEASE_DIGEST,
                              "FAKE_EXIT": "0", **env}
                    old = {key: os.environ.get(key) for key in values}
                    os.environ.update(values)
                    try:
                        if error:
                            with self.assertRaisesRegex(ValueError, error):
                                verifier.check_signature(temp / "app.apk", apksigner, cert)
                        else:
                            self.assertEqual(verifier.check_signature(temp / "app.apk", apksigner, cert),
                                             values["FAKE_DIGEST"])
                    finally:
                        for key, value in old.items():
                            if value is None:
                                os.environ.pop(key, None)
                            else:
                                os.environ[key] = value


# Lines as aapt2 9.5.3 prints them for the published 0.1.12 APK, with the fields each case changes.
FAKE_AAPT2 = """#!/bin/sh
[ "$FAKE_AAPT2_EXIT" = 0 ] || { echo "ERROR: dump failed" >&2; exit 1; }
cat <<OUT
package: name='$FAKE_PACKAGE' versionCode='$FAKE_CODE' versionName='$FAKE_NAME' platformBuildVersionName='16' platformBuildVersionCode='36' compileSdkVersion='36' compileSdkVersionCodename='16'
targetSdkVersion:'36'
$FAKE_LAUNCHER
$FAKE_DEBUGGABLE
native-code: $FAKE_NATIVE
OUT
"""


class IdentityTest(unittest.TestCase):
    def test_manifest_identity(self):
        sys.path.insert(0, str(TOOLING))
        verifier = __import__("verify-cobalt-apk")
        with tempfile.TemporaryDirectory() as temp:
            temp = Path(temp)
            aapt2 = temp / "aapt2"
            aapt2.write_text(FAKE_AAPT2)
            aapt2.chmod(0o755)
            for label, env, error in (
                ("release candidate", {}, None),
                ("other application ID", {"FAKE_PACKAGE": "dev.cobalt.coat"}, "application ID"),
                ("versionName differs from the file name", {"FAKE_NAME": "0.1.12"}, "versionName"),
                ("versionCode not from the version", {"FAKE_CODE": "112"}, "versionCode 112 is not 113"),
                ("second ABI", {"FAKE_NATIVE": "'arm64-v8a' 'armeabi-v7a'"}, "only armeabi-v7a"),
                ("other ABI", {"FAKE_NATIVE": "'x86'"}, "only armeabi-v7a"),
                ("no TV launcher", {"FAKE_LAUNCHER": ""}, "leanback"),
                ("debuggable", {"FAKE_DEBUGGABLE": "application-debuggable"}, "debuggable"),
                ("unreadable APK", {"FAKE_AAPT2_EXIT": "1"}, "cannot read"),
            ):
                with self.subTest(label=label):
                    values = {"FAKE_AAPT2_EXIT": "0", "FAKE_PACKAGE": "com.reiniertutoriales.vireofluxtv",
                              "FAKE_CODE": "113", "FAKE_NAME": "0.1.13", "FAKE_NATIVE": "'armeabi-v7a'",
                              "FAKE_LAUNCHER": "leanback-launchable-activity: name='dev.cobalt.app.MainActivity'"
                                               "  label='' icon='' banner=''",
                              "FAKE_DEBUGGABLE": "", **env}
                    old = {key: os.environ.get(key) for key in values}
                    os.environ.update(values)
                    try:
                        if error:
                            with self.assertRaisesRegex(ValueError, error):
                                verifier.check_identity(temp / "app.apk", aapt2, "armeabi-v7a", "0.1.13")
                        else:
                            self.assertEqual(
                                verifier.check_identity(temp / "app.apk", aapt2, "armeabi-v7a", "0.1.13"), 113)
                    finally:
                        for key, value in old.items():
                            if value is None:
                                os.environ.pop(key, None)
                            else:
                                os.environ[key] = value


if __name__ == "__main__":
    unittest.main()
