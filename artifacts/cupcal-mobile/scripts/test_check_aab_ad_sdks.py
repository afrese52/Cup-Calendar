"""Offline fixtures: real DEX string-table encoding, protobuf metadata, temporary ZIPs.

The reduced DEX fixtures exercise the parser, not Android execution. No build,
Android SDK, network, installation or persistent binary artifact is needed.
"""

import contextlib
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile

from test_check_aab_ad_permissions import encode_xml
import xml.etree.ElementTree as ET

SCRIPTS = Path(__file__).resolve().parent
FIXTURES = SCRIPTS / "fixtures/aab-ad-sdks"
SPEC = importlib.util.spec_from_file_location("sdk_check", SCRIPTS / "check-aab-ad-sdks.py")
CHECK = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CHECK)


def uint(value):
    result = bytearray()
    while value > 127:
        result.append((value & 127) | 128)
        value >>= 7
    return bytes(result) + bytes([value])


def field(number, value):
    if isinstance(value, str):
        value = value.encode()
    return uint(number * 8 + 2) + uint(len(value)) + value


def dependencies(libraries):
    return b"".join(field(1, field(1, field(1, group) + field(2, artifact) + field(5, version))
                         + field(2, field(1, bytes(range(32)))) + field(3, b""))
                    for group, artifact, version in libraries)


def seal(data):
    data = bytearray(data)
    data[12:32] = hashlib.sha1(data[32:]).digest()
    struct.pack_into("<I", data, 8, CHECK.zlib.adler32(data[12:]) & 0xFFFFFFFF)
    return bytes(data)


def dex(strings):
    table = bytearray()
    payload = bytearray()
    data_offset = 112 + len(strings) * 4
    for text in strings:
        table += struct.pack("<I", data_offset + len(payload))
        units = struct.unpack("<" + "H" * (len(text.encode("utf-16-le")) // 2),
                              text.encode("utf-16-le"))
        payload += uint(len(units))
        for unit in units:
            if 0 < unit < 128:
                payload.append(unit)
            elif unit < 0x800:
                payload += bytes([0xC0 | unit >> 6, 0x80 | unit & 63])
            else:
                payload += bytes([0xE0 | unit >> 12, 0x80 | (unit >> 6) & 63, 0x80 | unit & 63])
        payload.append(0)
    header = bytearray(112)
    header[:8] = b"dex\n039\0"
    struct.pack_into("<III", header, 32, data_offset + len(payload), 112, 0x12345678)
    struct.pack_into("<II", header, 56, len(strings), 112 if strings else 0)
    struct.pack_into("<II", header, 104, len(payload), data_offset)
    return seal(header + table + payload)


class SdkCheckTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "release.aab"
        self.base = ("base/manifest/AndroidManifest.xml", encode_xml(ET.fromstring(
            '<manifest xmlns:a="http://schemas.android.com/apk/res/android">'
            '<uses-permission a:name="android.permission.ACCESS_FINE_LOCATION"/>'
            '</manifest>'
        )))
        self.pb = "BUNDLE-METADATA/com.android.tools.build.libraries/dependencies.pb"

    def fixture(self, name):
        return json.loads((FIXTURES / (name + ".json")).read_text())

    def bundle(self, entries):
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            with zipfile.ZipFile(self.path, "w", zipfile.ZIP_DEFLATED) as archive:
                for name, content in entries:
                    archive.writestr(name, content)

    def run_check(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(out):
            code = CHECK.main([str(self.path)])
        return code, out.getvalue()

    def test_advertising_client_without_permission_and_read_only(self):
        fixture = self.fixture("advertising-id-no-permission")
        self.bundle([self.base, ("base/dex/classes.dex", dex(fixture["strings"])),
                     (self.pb, dependencies(fixture["dependencies"]))])
        before = self.path.read_bytes()
        code, report = self.run_check()
        self.assertEqual(code, 1, report)
        self.assertIn("Werbe-ID-Client", report)
        self.assertIn("Werbe-ID-Aufruf", report)
        self.assertIn("base/dex/classes.dex", report)
        self.assertIn(self.pb, report)
        self.assertIn("auch ohne AD_ID", report)
        self.assertIn("kein Beweis", report)
        self.assertIn(hashlib.sha256(before).hexdigest(), report)
        self.assertEqual(self.path.read_bytes(), before)
        self.assertNotIn(b"AD_ID", self.base[1])

    def test_harmless_google_location_and_react_do_not_invent_ads(self):
        fixture = self.fixture("harmless-libraries")
        self.bundle([self.base, ("base/dex/classes.dex", dex(fixture["strings"])),
                     (self.pb, dependencies(fixture["dependencies"]))])
        code, report = self.run_check()
        self.assertEqual(code, 0, report)
        self.assertNotIn("NEUER FUND", report)
        self.assertIn("1 DEX-Datei(en), 1 Metadaten-Datei(en)", report)
        self.assertIn("Keine bekannten Marker", report)
        self.assertIn("keine Store-Freigabe", report)

    def test_dex_only_finding_in_feature_multidex(self):
        self.bundle([self.base, ("base/dex/classes.dex", dex(["harmless"])),
                     ("feature/dex/classes2.dex", dex(["AdvertisingIdClient"])),
                     ("feature/dex/classes.dex", dex(["unrelated"]))])
        code, report = self.run_check()
        self.assertEqual(code, 1, report)
        self.assertIn("feature/dex/classes2.dex: Werbe-ID-Client", report)
        self.assertIn("3 DEX-Datei(en)", report)
        self.assertIn("Abhängigkeitsmetadaten nicht enthalten", report)

    def test_metadata_only_marker_even_with_printable_protobuf_length(self):
        fixture = self.fixture("advertising-id-no-permission")
        self.bundle([self.base, ("base/dex/classes.dex", dex(["unrelated"])),
                     (self.pb, dependencies(fixture["dependencies"]))])
        code, report = self.run_check()
        self.assertEqual(code, 1, report)
        self.assertIn(f"{self.pb}: Werbe-ID-Client", report)
        self.assertNotIn("classes.dex: Werbe-ID", report)
        # Library record length can itself be a printable ASCII byte.
        self.assertEqual(CHECK.marker_hits(CHECK.protobuf_strings(
            dependencies([["com.google.android.gms", "play-services-ads", "1"]])
        ), metadata=True)[0][0], "Google Mobile Ads")

    def test_binary_checksums_and_packed_dependency_graph_are_not_text(self):
        fixture = self.fixture("harmless-libraries")
        raw = dependencies(fixture["dependencies"])
        raw += field(2, b"\x08\x02" + field(2, b"\x00\x04\xb2\x01"))
        raw += field(3, field(1, "base") + field(2, b"\x00\xff\x01"))
        self.assertEqual(CHECK.marker_hits(CHECK.protobuf_strings(raw), metadata=True), [])

    def test_malformed_and_unknown_dependency_schema_fails_closed(self):
        for raw in (
            field(1, field(1, b"\x0a\xff")), field(1, field(1, field(1, "group-only"))),
            field(1, field(2, b"opaque")), field(2, field(1, "unknown-format")),
        ):
            with self.subTest(raw=raw):
                with self.assertRaises(ValueError):
                    CHECK.protobuf_strings(raw)

    def test_each_known_sdk_marker_dotted_and_descriptor_notation(self):
        packages = {
            "AndroidX-Werbe-ID": "androidx.ads.identifier.AdvertisingIdInfo",
            "Android-AdServices-ID": "android.adservices.adid.AdIdManager",
            "Google Mobile Ads": "com.google.android.gms.ads.MobileAds",
            "Firebase Analytics": "com.google.firebase.analytics.FirebaseAnalytics",
            "Google Measurement": "com.google.android.gms.measurement.AppMeasurement",
            "Meta Audience Network": "com.facebook.ads.AdView",
            "AppLovin": "com.applovin.sdk.AppLovinSdk",
            "Unity Ads": "com.unity3d.ads.UnityAds",
            "ironSource": "com.ironsource.mediationsdk.IronSource",
            "Vungle / Liftoff": "com.vungle.warren.Vungle",
            "InMobi": "com.inmobi.ads.InMobiBanner",
            "AppsFlyer": "com.appsflyer.AppsFlyerLib",
            "Adjust": "com.adjust.sdk.Adjust",
            "Werbe-ID-Bezeichner": "advertising_id",
        }
        for label, value in packages.items():
            for candidate in (value, "L" + value.replace(".", "/") + ";"):
                with self.subTest(candidate=candidate):
                    self.assertIn(label, dict(CHECK.marker_hits([candidate])))

    def test_metadata_sdk_coordinates_and_artifacts(self):
        libraries = [
            ("Google Mobile Ads", ["com.google.android.gms", "play-services-ads-lite", "1"]),
            ("Firebase Analytics", ["com.google.firebase", "firebase-analytics", "1"]),
            ("Google Measurement", ["com.google.android.gms", "play-services-measurement-api", "1"]),
            ("Meta Audience Network", ["com.facebook.android", "audience-network-sdk", "1"]),
            ("AppLovin", ["com.applovin", "applovin-sdk", "1"]),
            ("Unity Ads", ["com.unity3d.ads", "unity-ads", "1"]),
            ("ironSource", ["com.ironsource.sdk", "mediationsdk", "1"]),
            ("Vungle / Liftoff", ["com.vungle", "vungle-ads", "1"]),
            ("InMobi", ["com.inmobi.monetization", "inmobi-ads", "1"]),
            ("AppsFlyer", ["com.appsflyer", "af-android-sdk", "1"]),
            ("Adjust", ["com.adjust.sdk", "adjust-android", "1"]),
            ("AndroidX-Werbe-ID", ["androidx.ads", "identifier", "1"]),
        ]
        for label, library in libraries:
            with self.subTest(label=label):
                self.assertIn(label, dict(CHECK.marker_hits(
                    CHECK.protobuf_strings(dependencies([library])), metadata=True)))

    def test_pom_metadata_is_scanned(self):
        path = "base/root/META-INF/maven/com.facebook.android/audience-network-sdk/pom.properties"
        self.bundle([self.base, ("base/dex/classes.dex", dex(["clean"])),
                     (path, b"groupId=com.facebook.android\nartifactId=audience-network-sdk\nversion=1")])
        code, report = self.run_check()
        self.assertEqual(code, 1, report)
        self.assertIn(f"{path}: Meta Audience Network", report)

    def test_similar_names_and_unrelated_zip_entries_do_not_match(self):
        self.assertEqual(CHECK.marker_hits([
            "NotAdvertisingIdClient", "getAdvertisingIdInfoFake",
            "com.google.android.gms.adstuff", "com.facebook.adsorb",
        ]), [])
        self.bundle([self.base, ("base/dex/classes.dex", dex(["clean"])),
                     ("base/assets/readme.txt", b"AdvertisingIdClient")])
        self.assertEqual(self.run_check()[0], 0)

    def test_mutf8_nul_surrogate_pair_and_many_byte_length(self):
        strings = ["", "ö", "a\0b", "🎮", "a" * 200, "AdvertisingIdClient"]
        self.assertEqual(list(CHECK.dex_strings(dex(strings))), strings)

    def test_corrupt_dex_never_passes(self):
        valid = dex(["clean"])
        changes = [
            (32, "<I", 12), (36, "<I", 120), (40, "<I", 0x78563412),
            (56, "<I", CHECK.MAX_STRINGS + 1), (60, "<I", len(valid) + 1),
            (112, "<I", 1), (104, "<I", len(valid) + 10),
        ]
        broken = [b"not a dex", valid[:-1], valid[:8] + b"\0" * (len(valid) - 8)]
        for offset, fmt, value in changes:
            data = bytearray(valid)
            struct.pack_into(fmt, data, offset, value)
            broken.append(seal(data))
        for value in (b"\x06clean\0", b"\x05cleanx", b"\x05\xfflean\0",
                      b"\xff" * 5 + b"\0"):
            data = bytearray(valid)
            data[116:] = value
            struct.pack_into("<I", data, 32, len(data))
            struct.pack_into("<I", data, 104, len(value))
            broken.append(seal(data))
        for data in broken:
            with self.subTest(data=data[:40]):
                self.bundle([self.base, ("base/dex/classes.dex", data)])
                code, report = self.run_check()
                self.assertEqual(code, 2, report)
                self.assertIn("base/dex/classes.dex", report)
                self.assertNotIn("Vollständig geprüft", report)

    def test_failure_after_a_marker_does_not_report_success(self):
        self.bundle([self.base, ("base/dex/classes.dex", dex(["AdvertisingIdClient"])),
                     ("feature/dex/classes.dex", b"broken")])
        code, report = self.run_check()
        self.assertEqual(code, 2, report)
        self.assertNotIn("Vollständig geprüft", report)

    def test_missing_dex_base_duplicate_and_bad_metadata(self):
        for entries in (
            [], [self.base], [("base/dex/classes.dex", dex(["clean"]))],
            [self.base, ("base/dex/classes.dex", dex(["clean"])),
             ("base/dex/classes.dex", dex(["clean"]))],
            [self.base, ("base/dex/classes.dex", dex(["clean"])), (self.pb, b"\x0a\xff")],
            [self.base, ("base/dex/classes.dex", dex(["clean"])), (self.pb, b"")],
        ):
            with self.subTest(entries=len(entries)):
                self.bundle(entries)
                self.assertEqual(self.run_check()[0], 2)

    def test_limits_and_decompression_error(self):
        self.bundle([self.base, ("base/dex/classes.dex", dex(["clean"]))])
        for name in ("MAX_ENTRY_BYTES", "MAX_TOTAL_BYTES"):
            with patch.object(CHECK, name, 1):
                self.assertEqual(self.run_check()[0], 2)
        with patch.object(CHECK.zipfile.ZipFile, "read", side_effect=CHECK.zlib.error("defekt")):
            self.assertEqual(self.run_check()[0], 2)

    def test_cli_codes_and_missing_files(self):
        for strings, expected in ((["clean"], 0), (["AdvertisingIdClient"], 1)):
            self.bundle([self.base, ("base/dex/classes.dex", dex(strings))])
            result = subprocess.run(
                [sys.executable, "-B", str(SCRIPTS / "check-aab-ad-sdks.py"), str(self.path)],
                capture_output=True, text=True, check=False,
            )
            self.assertEqual(result.returncode, expected, result.stderr)
        self.path.write_bytes(b"not a zip")
        self.assertEqual(self.run_check()[0], 2)
        self.path.unlink()
        self.assertEqual(self.run_check()[0], 2)
        for args in ([], [str(self.path.with_suffix(".apk"))]):
            result = subprocess.run(
                [sys.executable, "-B", str(SCRIPTS / "check-aab-ad-sdks.py"), *args],
                capture_output=True, check=False,
            )
            self.assertEqual(result.returncode, 2)


if __name__ == "__main__":
    unittest.main()
