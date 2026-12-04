"""Exercise the bundled rule contract against the final APK verifier."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile

TOOLING = Path(__file__).resolve().parent
RULES = TOOLING.parent / "engine/content-filter/lists/default-rules.txt"


class BundledRulesTest(unittest.TestCase):
    def test_packaging(self):
        rules = RULES.read_bytes()
        bundle = b"local runtime fixture"
        metadata = json.dumps({"bundleSha256": hashlib.sha256(bundle).hexdigest()}).encode()
        for label, data, compression, error in (
            ("valid", rules, zipfile.ZIP_STORED, None),
            ("missing bundle", rules, zipfile.ZIP_STORED, "Module assets missing"),
            ("changed bundle", rules, zipfile.ZIP_STORED, "Module bundle SHA-256"),
            ("changed metadata", rules, zipfile.ZIP_STORED, "Module manifest SHA-256"),
            ("missing", None, zipfile.ZIP_STORED, "missing"),
            ("compressed", rules, zipfile.ZIP_DEFLATED, "uncompressed"),
            ("modified", rules + b"!", zipfile.ZIP_STORED, "SHA-256"),
            ("missing module", rules, zipfile.ZIP_STORED, "Content filter module missing"),
            ("non-ELF module", rules, zipfile.ZIP_STORED, "not an ELF"),
        ):
            with self.subTest(label=label), tempfile.TemporaryDirectory() as temp:
                out = Path(temp)
                apk = out / "apks/Cobalt.apk"
                apk.parent.mkdir()
                with zipfile.ZipFile(apk, "w") as archive:
                    archive.writestr("AndroidManifest.xml", b"fixture")
                    archive.writestr("lib/arm64-v8a/libfixture.so", b"fixture")
                    if label != "missing module":
                        archive.writestr("lib/arm64-v8a/libvireoflux_content_filter.so",
                                         b"fixture" if label == "non-ELF module" else b"\x7fELF fixture")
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
                                module_manifest_sha256=hashlib.sha256(metadata).hexdigest())
                (out / "vireoflux-artifact-manifest.json").write_text(json.dumps(manifest))
                result = subprocess.run([sys.executable, TOOLING / "verify-cobalt-apk.py", out],
                                        capture_output=True, text=True)
                if error:
                    self.assertNotEqual(result.returncode, 0)
                    self.assertIn(error, result.stderr)
                else:
                    self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
