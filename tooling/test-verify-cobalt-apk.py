"""Exercise the bundled rule contract against the final APK verifier."""
import hashlib
import json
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
                    archive.writestr("lib/arm64-v8a/libfixture.so", b"fixture")
                    module = MODULES.get(label, shared_object())
                    if module is not None:
                        archive.writestr("lib/arm64-v8a/libvireoflux_content_filter.so", module)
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


if __name__ == "__main__":
    unittest.main()
