"""Tiny XML fixtures are encoded as real AAPT2 protobuf manifests in temporary AAB ZIPs."""

import contextlib
import hashlib
import importlib.util
import io
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import xml.etree.ElementTree as ET
import zipfile

SCRIPTS = Path(__file__).resolve().parent
FIXTURES = SCRIPTS / "fixtures/aab-ad-permissions"
SPEC = importlib.util.spec_from_file_location("check_aab", SCRIPTS / "check-aab-ad-permissions.py")
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


def uint(value):
    out = bytearray()
    while value > 127:
        out.append((value & 127) | 128)
        value >>= 7
    return bytes(out) + bytes([value])


def field(number, value):
    if isinstance(value, str):
        value = value.encode()
    return uint(number * 8 + 2) + uint(len(value)) + value


def split_name(value):
    if value.startswith("{"):
        return value[1:].split("}", 1)
    return "", value


def encode_xml(element, compiled=False):
    namespace, name = split_name(element.tag)
    payload = field(2, namespace) + field(3, name)
    for key, value in element.attrib.items():
        ns, key = split_name(key)
        attr = field(1, ns) + field(2, key)
        attr += field(6, field(2, field(1, value))) if compiled else field(3, value)
        payload += field(4, attr)
    for child in element:
        payload += field(5, encode_xml(child, compiled))
    return field(1, payload)


class BundleCheckTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "release.aab"

    def fixture(self, name, compiled=False):
        return encode_xml(ET.parse(FIXTURES / name).getroot(), compiled)

    def bundle(self, entries):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.path, "w", zipfile.ZIP_DEFLATED) as bundle:
                for name, data in entries:
                    bundle.writestr(name, data)

    def run_check(self):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = CHECK.main([str(self.path)])
        return code, out.getvalue() + err.getvalue()

    def base(self):
        return ("base/manifest/AndroidManifest.xml", self.fixture("clean.xml"))

    def test_clean_multiple_modules_and_read_only(self):
        self.bundle([self.base(), ("feature/manifest/AndroidManifest.xml", self.fixture("clean.xml"))])
        before = self.path.read_bytes()
        code, report = self.run_check()
        self.assertEqual(code, 0)
        self.assertIn("2 Modulmanifest(e)", report)
        self.assertIn(hashlib.sha256(before).hexdigest(), report)
        self.assertEqual(before, self.path.read_bytes())

    def test_feature_only_findings_include_every_permission_and_module(self):
        self.bundle([self.base(), ("ads/manifest/AndroidManifest.xml", self.fixture("ads.xml"))])
        code, report = self.run_check()
        self.assertEqual(code, 1)
        for permission in CHECK.permission_names(self.fixture("ads.xml")):
            self.assertIn(f"ads/manifest/AndroidManifest.xml: {permission}", report)
        self.assertEqual(report.count("NEUER FUND"), 6)
        self.assertIn("STOPP", report)

    def test_base_findings_and_compiled_strings(self):
        self.bundle([("base/manifest/AndroidManifest.xml", self.fixture("ads.xml", compiled=True))])
        code, report = self.run_check()
        self.assertEqual(code, 1)
        self.assertIn(CHECK.AD_ID, report)

    def test_no_false_positive_for_similar_permission(self):
        raw = encode_xml(ET.fromstring(
            f'<manifest xmlns:a="{CHECK.ANDROID_NS}">'
            f'<uses-permission a:name="{CHECK.AD_ID}_OTHER"/></manifest>'
        ))
        self.bundle([("base/manifest/AndroidManifest.xml", raw)])
        self.assertEqual(self.run_check()[0], 0)

    def test_unreadable_feature_cannot_pass_even_after_finding(self):
        self.bundle([
            ("base/manifest/AndroidManifest.xml", self.fixture("ads.xml")),
            ("broken/manifest/AndroidManifest.xml", b"\x0a\xff"),
        ])
        code, report = self.run_check()
        self.assertEqual(code, 2)
        self.assertIn("broken/manifest/AndroidManifest.xml", report)
        self.assertNotIn("Vollständig geprüft", report)

    def test_missing_base_empty_zip_duplicate_and_text_xml_fail(self):
        for entries in (
            [], [("feature/manifest/AndroidManifest.xml", self.fixture("clean.xml"))],
            [self.base(), self.base()],
            [("base/manifest/AndroidManifest.xml", b"<manifest/>")],
        ):
            with self.subTest(entries=len(entries)):
                self.bundle(entries)
                self.assertEqual(self.run_check()[0], 2)

    def test_malformed_and_wrong_namespace_permissions_fail(self):
        for content in (
            "<manifest><uses-permission/></manifest>",
            '<manifest xmlns:x="urn:wrong"><uses-permission x:name="hidden"/></manifest>',
        ):
            self.bundle([("base/manifest/AndroidManifest.xml", encode_xml(ET.fromstring(content)))])
            self.assertEqual(self.run_check()[0], 2)

    def test_corrupt_protobuf_fields_fail(self):
        for raw in (b"\x00", b"\x0a\x10short", b"\x0b", b"\x80" * 12, b""):
            with self.subTest(raw=raw):
                self.bundle([("base/manifest/AndroidManifest.xml", raw)])
                self.assertEqual(self.run_check()[0], 2)

    def test_missing_file_and_non_zip_fail(self):
        self.assertEqual(self.run_check()[0], 2)
        self.path.write_bytes(b"not a zip")
        self.assertEqual(self.run_check()[0], 2)

    def test_decompression_error_is_technical_failure_not_finding(self):
        self.bundle([self.base()])
        with patch.object(CHECK.zipfile.ZipFile, "read", side_effect=CHECK.zlib.error("defekt")):
            code, report = self.run_check()
        self.assertEqual(code, 2)
        self.assertIn("PRÜFUNG FEHLGESCHLAGEN", report)
        self.assertNotIn("NEUER FUND", report)

    def test_cli_exit_status(self):
        for fixture, expected in (("clean.xml", 0), ("ads.xml", 1)):
            self.bundle([("base/manifest/AndroidManifest.xml", self.fixture(fixture))])
            result = subprocess.run(
                [sys.executable, "-B", str(SCRIPTS / "check-aab-ad-permissions.py"), str(self.path)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, expected, result.stderr)
        result = subprocess.run(
            [sys.executable, "-B", str(SCRIPTS / "check-aab-ad-permissions.py")],
            capture_output=True, check=False,
        )
        self.assertEqual(result.returncode, 2)


if __name__ == "__main__":
    unittest.main()
