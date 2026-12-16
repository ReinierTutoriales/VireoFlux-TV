#!/usr/bin/env python3
"""Validate the generated APK against its build manifest."""
import hashlib
import json
import re
import os
import subprocess
from pathlib import Path
import struct
import sys
import zipfile

ELF_MACHINE = {"arm64-v8a": 183, "armeabi-v7a": 40, "x86": 3, "x86_64": 62}
PT_DYNAMIC, PT_GNU_STACK, PT_GNU_RELRO, PF_X = 2, 0x6474E551, 0x6474E552, 1
DT_NULL, DT_TEXTREL, DT_BIND_NOW, DT_FLAGS, DT_FLAGS_1 = 0, 22, 24, 30, 0x6FFFFFFB
DF_TEXTREL, DF_BIND_NOW, DF_1_NOW = 4, 8, 1


def check_shared_object(data: bytes, abi: str) -> None:
    """Reject a module for another ABI or without the hardening the build sets."""
    if data[:4] != b"\x7fELF":
        raise ValueError("Content filter module is not an ELF shared object")
    wide = {1: False, 2: True}.get(data[4])
    if wide is None or data[5] != 1:
        raise ValueError("Content filter module is not a little-endian ELF")
    try:
        e_type, e_machine = struct.unpack_from("<HH", data, 16)
        phoff, phentsize, phnum = (struct.unpack_from("<Q", data, 32)[0], *struct.unpack_from("<HH", data, 54)) \
            if wide else (struct.unpack_from("<I", data, 28)[0], *struct.unpack_from("<HH", data, 42))
        if e_type != 3 or e_machine != ELF_MACHINE[abi]:
            raise ValueError(f"Content filter module is not an {abi} shared object")
        segments = []
        for index in range(phnum):
            at = phoff + index * phentsize
            if wide:
                p_type, p_flags, p_offset, _, _, p_filesz = struct.unpack_from("<IIQQQQ", data, at)
            else:
                p_type, p_offset, _, _, p_filesz, _, p_flags = struct.unpack_from("<IIIIIII", data, at)
            segments.append((p_type, p_flags, p_offset, p_filesz))
        stack = [flags for kind, flags, _, _ in segments if kind == PT_GNU_STACK]
        if len(stack) != 1 or stack[0] & PF_X:
            raise ValueError("Content filter module must have a non-executable stack")
        if not any(kind == PT_GNU_RELRO for kind, _, _, _ in segments):
            raise ValueError("Content filter module lacks RELRO")
        dynamic = [(offset, size) for kind, _, offset, size in segments if kind == PT_DYNAMIC]
        if len(dynamic) != 1:
            raise ValueError("Content filter module lacks a dynamic section")
        entry = "<qQ" if wide else "<iI"
        step = struct.calcsize(entry)
        offset, size = dynamic[0]
        tags = {}
        for at in range(offset, offset + size - step + 1, step):
            tag, value = struct.unpack_from(entry, data, at)
            if tag == DT_NULL:
                break
            tags[tag] = tags.get(tag, 0) | value if tag in (DT_FLAGS, DT_FLAGS_1) else value
    except (struct.error, IndexError) as error:
        raise ValueError("Content filter module has a truncated ELF header") from error
    if DT_TEXTREL in tags or tags.get(DT_FLAGS, 0) & DF_TEXTREL:
        raise ValueError("Content filter module has text relocations")
    if not (DT_BIND_NOW in tags or tags.get(DT_FLAGS, 0) & DF_BIND_NOW or tags.get(DT_FLAGS_1, 0) & DF_1_NOW):
        raise ValueError("Content filter module lacks BIND_NOW")


def component(name: str, abi: str) -> str:
    """Group an APK entry into the component it accounts for."""
    if name.startswith(f"lib/{abi}/"):
        return name
    if name.startswith("lib/"):
        return "lib/other ABIs"
    if name.startswith("assets/vireoflux/"):
        return "assets/vireoflux"
    if name.endswith(".pak"):
        return "*.pak resources"
    if name.startswith("classes") and name.endswith(".dex"):
        return "classes*.dex"
    if name == "resources.arsc" or name.startswith("res/"):
        return "Android resources"
    if name.startswith("META-INF/"):
        return "META-INF"
    if name.startswith("assets/"):
        return "assets/other"
    return "other"


def size_breakdown(archive: zipfile.ZipFile, abi: str) -> list[dict]:
    """Return per-component entry counts, installed bytes and bytes stored in the APK."""
    totals: dict[str, dict] = {}
    for info in archive.infolist():
        entry = totals.setdefault(component(info.filename, abi),
                                  {"component": component(info.filename, abi), "files": 0,
                                   "uncompressed_bytes": 0, "stored_bytes": 0})
        entry["files"] += 1
        entry["uncompressed_bytes"] += info.file_size
        entry["stored_bytes"] += info.compress_size
    return sorted(totals.values(), key=lambda item: (-item["stored_bytes"], item["component"]))


def report_sizes(out: Path, apk_bytes: int, breakdown: list[dict]) -> None:
    (out / "vireoflux-apk-size.json").write_text(
        json.dumps({"apk_size_bytes": apk_bytes, "components": breakdown}, indent=2) + "\n")
    lines = ["| Component | Files | Stored in APK | Uncompressed |", "|---|---:|---:|---:|"]
    lines += [f"| `{item['component']}` | {item['files']} | {item['stored_bytes']:,} "
              f"({item['stored_bytes'] / apk_bytes:.1%}) | {item['uncompressed_bytes']:,} |"
              for item in breakdown]
    table = "\n".join(lines)
    print(table)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as stream:
            stream.write(f"### APK size: {apk_bytes:,} bytes\n\n{table}\n")


PAGE_SIZE = 4096
CERT_DIGEST = re.compile(r"^Signer #1 certificate SHA-256 digest: ([0-9a-f]{64})$", re.M)


def check_native_alignment(archive: zipfile.ZipFile, abi: str) -> None:
    """Uncompressed native libraries load in place only when page aligned; re-signing must keep it."""
    for info in archive.infolist():
        if info.filename.startswith(f"lib/{abi}/") and info.compress_type == zipfile.ZIP_STORED:
            archive.fp.seek(info.header_offset + 26)
            name_length, extra_length = struct.unpack("<HH", archive.fp.read(4))
            if (info.header_offset + 30 + name_length + extra_length) % PAGE_SIZE:
                raise ValueError(f"Uncompressed native library not page aligned: {info.filename}")


def check_signature(apk: Path, apksigner: Path, expected_cert: Path | None) -> str:
    """Verifies the APK signature with apksigner and returns the signer certificate SHA-256."""
    result = subprocess.run([str(apksigner), "verify", "--verbose", "--print-certs", str(apk)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        raise ValueError(f"APK signature does not verify: {result.stderr.strip() or result.stdout.strip()}")
    if not re.search(r"^Number of signers: 1$", result.stdout, re.M):
        raise ValueError("APK must have exactly one signer")
    if not re.search(r"^Verified using v[23] scheme \(APK Signature Scheme v[23]\): true$", result.stdout, re.M):
        raise ValueError("APK is not signed with APK Signature Scheme v2 or v3")
    digests = CERT_DIGEST.findall(result.stdout)
    if len(digests) != 1:
        raise ValueError("APK signer certificate SHA-256 not reported")
    if expected_cert is not None:
        expected = expected_cert.read_text().strip().lower().replace(":", "")
        if not re.fullmatch(r"[0-9a-f]{64}", expected):
            raise ValueError(f"Expected certificate SHA-256 is malformed: {expected_cert}")
        if digests[0] != expected:
            raise ValueError(f"APK signer certificate {digests[0]} is not the release certificate {expected}")
    return digests[0]


APPLICATION_ID = "com.reiniertutoriales.vireofluxtv"


def check_identity(apk: Path, aapt2: Path, abi: str, version: str) -> int:
    """Reads the binary manifest with aapt2 and returns the versionCode.

    The release tag and FluxUpdate take the version from the APK file name, so the manifest must
    hold the same application ID, versionName, the versionCode of tooling/build-cobalt.sh, only
    the build ABI, a TV launcher entry and no debuggable flag.
    """
    result = subprocess.run([str(aapt2), "dump", "badging", str(apk)], capture_output=True, text=True)
    if result.returncode != 0:
        raise ValueError(f"aapt2 cannot read the APK manifest: {result.stderr.strip() or result.stdout.strip()}")
    badging = result.stdout
    package = re.search(r"^package: name='([^']*)' versionCode='([0-9]+)' versionName='([^']*)'", badging, re.M)
    if not package:
        raise ValueError("APK manifest package line not found")
    name, code, version_name = package.group(1), int(package.group(2)), package.group(3)
    if name != APPLICATION_ID:
        raise ValueError(f"APK application ID {name} is not {APPLICATION_ID}")
    if version_name != version:
        raise ValueError(f"APK versionName {version_name} does not match the file name version {version}")
    major, minor, patch = (int(part) for part in version.split("."))
    expected_code = major * 10000 + minor * 100 + patch
    if code != expected_code:
        raise ValueError(f"APK versionCode {code} is not {expected_code} for {version}")
    native = re.findall(r"^native-code:(.*)$", badging, re.M)
    if len(native) != 1 or re.findall(r"'([^']+)'", native[0]) != [abi]:
        raise ValueError(f"APK native code must be only {abi}")
    if not re.search(r"^leanback-launchable-activity:", badging, re.M):
        raise ValueError("APK has no TV launcher (leanback) activity")
    if re.search(r"^application-debuggable$", badging, re.M):
        raise ValueError("APK is debuggable")
    return code


def verify(out: Path, apksigner: Path | None = None, expected_cert: Path | None = None,
           aapt2: Path | None = None) -> None:
    manifest = json.loads((out / "vireoflux-artifact-manifest.json").read_text())
    abi = {"android-arm64": "arm64-v8a", "android-arm": "armeabi-v7a", "android-x86": "x86"}[manifest["platform"]]
    name = manifest["apk_file"]
    if not re.fullmatch(rf"VireoFlux-TV-[0-9]+\.[0-9]+\.[0-9]+-{re.escape(abi)}-(devel|qa|gold)\.apk", name):
        raise ValueError(f"APK name does not state version, ABI {abi} and build type: {name}")
    apk = out / "apks" / name
    if manifest.get("abi") != abi or manifest["apk_size_bytes"] != apk.stat().st_size:
        raise ValueError("APK ABI or size mismatch")
    with apk.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != manifest["apk_sha256"]:
            raise ValueError("APK SHA-256 mismatch")
    with zipfile.ZipFile(apk) as archive:
        names = archive.namelist()
        if "AndroidManifest.xml" not in names or not any(n.startswith(f"lib/{abi}/") and n.endswith(".so") for n in names):
            raise ValueError("APK manifest or expected native ABI missing")
        content_filter = f"lib/{abi}/libvireoflux_content_filter.so"
        if names.count(content_filter) != 1:
            raise ValueError("Content filter module missing or duplicated")
        check_shared_object(archive.read(content_filter), abi)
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
        check_native_alignment(archive, abi)
        if archive.testzip() is not None:
            raise ValueError("APK ZIP integrity check failed")
        breakdown = size_breakdown(archive, abi)
    report_sizes(out, apk.stat().st_size, breakdown)
    print(f"Verified APK integrity, native ABI {abi} and content filter module")
    if aapt2 is not None:
        version = re.match(r"VireoFlux-TV-([0-9]+\.[0-9]+\.[0-9]+)-", name).group(1)
        code = check_identity(apk, aapt2, abi, version)
        print(f"Verified APK identity: {APPLICATION_ID} {version} (versionCode {code}), {abi} only, "
              "TV launcher, not debuggable")
    if expected_cert is not None and apksigner is None:
        raise ValueError("Checking the release certificate needs --apksigner")
    if apksigner is not None:
        digest = check_signature(apk, apksigner, expected_cert)
        print(f"Verified APK signature; signer certificate SHA-256 {digest}"
              + (" matches the release certificate" if expected_cert else ""))

if __name__ == "__main__":
    if len(sys.argv) == 4 and sys.argv[1] == "--module":
        check_shared_object(Path(sys.argv[2]).read_bytes(), sys.argv[3])
        print(f"Verified {sys.argv[3]} module hardening: {sys.argv[2]}")
    else:
        import argparse
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("out", type=Path, help="Build output directory with vireoflux-artifact-manifest.json")
        parser.add_argument("--apksigner", type=Path, help="apksigner used to verify the signature")
        parser.add_argument("--expected-cert", type=Path,
                            help="File with the SHA-256 of the only certificate allowed to sign the APK")
        parser.add_argument("--aapt2", type=Path, help="aapt2 used to read the APK manifest identity")
        args = parser.parse_args()
        try:
            verify(args.out, args.apksigner, args.expected_cert, args.aapt2)
        except ValueError as error:
            sys.exit(str(error))
