#!/usr/bin/env python3
"""Read-only, offline marker audit of existing AABs; Python 3.9+, stdlib only."""

import argparse
import hashlib
import re
import struct
import sys
import zipfile
import zlib
from pathlib import Path

DEX_PATH = re.compile(r"[^/]+/dex/[^/]+\.dex")
MAX_ENTRY_BYTES = 256 * 1024 * 1024
MAX_TOTAL_BYTES = 1024 * 1024 * 1024
MAX_STRINGS = 5_000_000

# Deliberately specific: Google location/base/tasks and Facebook React/Fresco/
# Hermes are not ad SDKs. Analytics/attribution markers are review hints too,
# never a claim that an advertising ID is actually read or transmitted.
# Packages are normalized to dotted notation before matching.
MARKERS = (
    ("Werbe-ID-Client", r"(?<![\w])AdvertisingIdClient(?![\w])",
     r"(?<![\w-])(?:play-services-ads-identifier|ads-identifier)(?![\w-])"),
    ("Werbe-ID-Aufruf", r"(?<![\w])getAdvertisingIdInfo(?![\w])", None),
    ("Werbe-ID-Bezeichner", r"(?<![\w])advertising_?id(?![\w])", None),
    ("AndroidX-Werbe-ID", r"(?<![\w])androidx\.ads\.identifier(?:\.|$)",
     r"androidx\.ads[.:]identifier(?![\w-])"),
    ("Android-AdServices-ID", r"(?<![\w])android\.adservices\.adid(?:\.|$)", None),
    ("Google Mobile Ads", r"(?<![\w])com\.google\.android\.gms\.ads(?:\.|$)",
     r"(?<![\w-])play-services-ads(?:-lite)?(?![\w-])"),
    ("Firebase Analytics", r"(?<![\w])com\.google\.firebase\.analytics(?:\.|$)",
     r"(?<![\w-])firebase-analytics(?:-impl|-ktx)?(?![\w-])"),
    ("Google Measurement", r"(?<![\w])com\.google\.android\.gms\.measurement(?:\.|$)",
     r"(?<![\w-])play-services-measurement(?:-[\w-]+)?(?![\w-])"),
    ("Meta Audience Network", r"(?<![\w])com\.facebook\.ads(?:\.|$)",
     r"(?<![\w-])audience-network-sdk(?![\w-])"),
    ("AppLovin", r"(?<![\w])com\.applovin(?:\.|$)",
     r"(?<![\w])com\.applovin(?:[.:]|$)"),
    ("Unity Ads", r"(?<![\w])com\.unity3d\.ads(?:\.|$)",
     r"(?<![\w-])unity-ads(?![\w-])"),
    ("ironSource", r"(?<![\w])com\.ironsource(?:\.|$)",
     r"(?<![\w])com\.ironsource(?:[.:]|$)"),
    ("Vungle / Liftoff", r"(?<![\w])com\.vungle(?:\.|$)",
     r"(?<![\w])com\.vungle(?:[.:]|$)"),
    ("InMobi", r"(?<![\w])com\.inmobi(?:\.|$)",
     r"(?<![\w])com\.inmobi(?:[.:]|$)"),
    ("AppsFlyer", r"(?<![\w])com\.appsflyer(?:\.|$)",
     r"(?<![\w])(?:com\.appsflyer|af-android-sdk)(?![\w-])"),
    ("Adjust", r"(?<![\w])com\.adjust\.sdk(?:\.|$)",
     r"(?<![\w])(?:com\.adjust\.sdk|adjust-android)(?![\w-])"),
)
COMPILED_MARKERS = tuple(
    (label, re.compile(dex, re.I), re.compile(metadata, re.I) if metadata else None)
    for label, dex, metadata in MARKERS
)


def uleb128(data, offset):
    value = 0
    for shift in range(0, 35, 7):
        if offset >= len(data):
            raise ValueError("Abgeschnittene DEX-Zahl.")
        byte = data[offset]
        offset += 1
        if shift == 28 and byte > 15:
            raise ValueError("Zu große DEX-Zahl.")
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError("Ungültige DEX-Zahl.")


def decode_mutf8(raw):
    """Decode DEX modified UTF-8, preserving Java UTF-16 code-unit length."""
    units = []
    i = 0
    while i < len(raw):
        first = raw[i]
        i += 1
        if 0 < first < 128:
            unit = first
        elif 0xC0 <= first <= 0xDF:
            if i >= len(raw) or raw[i] & 0xC0 != 0x80:
                raise ValueError("Ungültiges DEX-MUTF-8.")
            unit = ((first & 31) << 6) | (raw[i] & 63)
            i += 1
            if unit < 128 and (first != 0xC0 or unit != 0):
                raise ValueError("Überlanges DEX-MUTF-8.")
        elif 0xE0 <= first <= 0xEF:
            if i + 1 >= len(raw) or any(b & 0xC0 != 0x80 for b in raw[i:i + 2]):
                raise ValueError("Ungültiges DEX-MUTF-8.")
            unit = ((first & 15) << 12) | ((raw[i] & 63) << 6) | (raw[i + 1] & 63)
            i += 2
            if unit < 0x800:
                raise ValueError("Überlanges DEX-MUTF-8.")
        else:
            raise ValueError("Ungültiges DEX-MUTF-8.")
        units.append(unit)
    encoded = b"".join(struct.pack("<H", unit) for unit in units)
    return encoded.decode("utf-16-le", errors="surrogatepass"), len(units)


def dex_strings(data):
    """Read string_ids, not arbitrary printable byte runs or disassembled code."""
    if len(data) < 112 or data[:8] not in (
        b"dex\n035\0", b"dex\n037\0", b"dex\n038\0", b"dex\n039\0", b"dex\n040\0",
    ):
        raise ValueError("Ungültige oder nicht unterstützte DEX-Version (unterstützt: 035, 037–040).")
    size, header, endian = struct.unpack_from("<III", data, 32)
    if size != len(data) or header != 112 or endian != 0x12345678:
        raise ValueError("Ungültiger DEX-Header, Dateigröße oder Byte-Reihenfolge.")
    if hashlib.sha1(data[32:]).digest() != data[12:32]:
        raise ValueError("DEX-Signatur stimmt nicht.")
    if zlib.adler32(data[12:]) & 0xFFFFFFFF != struct.unpack_from("<I", data, 8)[0]:
        raise ValueError("DEX-Prüfsumme stimmt nicht.")
    count, offset = struct.unpack_from("<II", data, 56)
    data_size, data_offset = struct.unpack_from("<II", data, 104)
    if data_offset < header or data_offset + data_size != size:
        raise ValueError("Ungültiger DEX-Datenbereich.")
    if count > MAX_STRINGS or (count and (
        offset < header or offset % 4 or offset + count * 4 > data_offset
    )) or (not count and offset):
        raise ValueError("Ungültige oder zu große DEX-Zeichenfolgentabelle.")
    for index in range(count):
        string_offset = struct.unpack_from("<I", data, offset + index * 4)[0]
        if not data_offset <= string_offset < size:
            raise ValueError("DEX-String-Offset außerhalb des Datenbereichs.")
        length, start = uleb128(data, string_offset)
        if length > size - start:
            raise ValueError("Ungültige DEX-String-Länge.")
        # MUTF-8 takes at most three bytes per UTF-16 code unit.
        end = data.find(b"\0", start, min(size, start + length * 3 + 1))
        if end < 0:
            raise ValueError("DEX-String ohne Abschluss.")
        text, units = decode_mutf8(data[start:end])
        if units != length:
            raise ValueError("DEX-String-Länge stimmt nicht.")
        yield text


def protobuf_fields(data):
    """Read wire fields, leaving byte payloads opaque unless their schema is known."""
    offset = 0
    while offset < len(data):
        tag, offset = uleb128(data, offset)
        if tag >> 3 == 0:
            raise ValueError("Ungültige Protobuf-Feldnummer.")
        wire = tag & 7
        if wire == 0:
            # Protobuf uint64, unlike DEX uint32.
            for index in range(10):
                if offset >= len(data):
                    raise ValueError("Abgeschnittene Protobuf-Zahl.")
                byte = data[offset]
                offset += 1
                if index == 9 and byte > 1:
                    raise ValueError("Zu große Protobuf-Zahl.")
                if byte < 128:
                    break
            else:
                raise ValueError("Ungültige Protobuf-Zahl.")
            continue
        if wire == 2:
            length, offset = uleb128(data, offset)
        elif wire in (1, 5):
            length = 8 if wire == 1 else 4
        else:
            raise ValueError("Nicht unterstützte Protobuf-Kodierung.")
        end = offset + length
        if end > len(data):
            raise ValueError("Abgeschnittenes Protobuf-Feld.")
        raw = data[offset:end]
        offset = end
        if wire == 2:
            yield tag >> 3, raw


def protobuf_strings(data):
    """Read AGP AppDependencies.library(1).maven_library(1) coordinates.

    MavenLibrary: group_id=1, artifact_id=2, classifier=3, type=4, version=5.
    Other fields include opaque checksums and packed graph indexes, NOT nested
    text messages. Never recurse into those bytes or scan printable length
    prefixes as part of artifact names.
    """
    strings = []
    libraries = 0
    for number, library in protobuf_fields(data):
        if number != 1:
            continue
        coordinates = [raw for field, raw in protobuf_fields(library) if field == 1]
        if len(coordinates) != 1:
            raise ValueError("Bibliothek ohne eindeutige Maven-Koordinaten; Format nicht unterstützt.")
        values = {}
        for field, raw in protobuf_fields(coordinates[0]):
            if field in (1, 2, 3, 4, 5):
                if field in values:
                    raise ValueError("Doppelte Maven-Koordinatenfelder.")
                value = raw.decode("utf-8")
                if not value or not value.isprintable():
                    raise ValueError("Unlesbare Maven-Koordinaten.")
                values[field] = value
        if not values.get(1) or not values.get(2):
            raise ValueError("Maven-Gruppe oder Artefaktname fehlt.")
        # A complete coordinate is a single candidate, so separate libraries
        # can never accidentally combine into an SDK name.
        strings.append(":".join(values[field] for field in (1, 2, 3, 4, 5) if field in values))
        libraries += 1
    if not libraries:
        raise ValueError("Keine lesbaren Maven-Bibliotheken; Metadatenformat nicht unterstützt.")
    return strings


def metadata_path(name):
    return (
        name.startswith("BUNDLE-METADATA/") and name.endswith("/dependencies.pb")
    ) or bool(re.search(r"(?:^|/)META-INF/maven/.+/(?:pom\.properties|pom\.xml)$", name))


def marker_hits(strings, metadata=False):
    hits = {}
    for original in strings:
        normalized = original.replace("/", ".")
        if normalized.startswith("L"):
            normalized = normalized[1:]  # DEX class descriptor prefix
        normalized = normalized.replace(";", "")
        for label, dex, dependency in COMPILED_MARKERS:
            match = dex.search(normalized)
            if metadata and not match and dependency:
                match = dependency.search(normalized)
            if match:
                hits.setdefault(label, match.group(0))
    return sorted(hits.items())


def check_bundle(path):
    results = []
    with zipfile.ZipFile(path) as bundle:
        entries = bundle.infolist()
        if not any(e.filename == "base/manifest/AndroidManifest.xml" for e in entries):
            raise ValueError("Das base-Modulmanifest fehlt; kein vollständiges AAB.")
        targets = sorted(
            (e for e in entries if DEX_PATH.fullmatch(e.filename) or metadata_path(e.filename)),
            key=lambda e: e.filename,
        )
        names = [e.filename for e in targets]
        if not any(DEX_PATH.fullmatch(name) for name in names):
            raise ValueError("Keine Modul-DEX-Datei vorhanden; keine DEX-Prüfung möglich.")
        if len(names) != len(set(names)):
            raise ValueError("Doppelte DEX-/Metadatenpfade im AAB.")
        if sum(e.file_size for e in targets) > MAX_TOTAL_BYTES:
            raise ValueError("Prüfdaten insgesamt größer als 1 GiB.")
        for entry in targets:
            if entry.file_size > MAX_ENTRY_BYTES:
                raise ValueError(f"{entry.filename}: größer als 256 MiB.")
            try:
                data = bundle.read(entry)
                is_dex = bool(DEX_PATH.fullmatch(entry.filename))
                if is_dex:
                    strings = dex_strings(data)
                elif entry.filename.endswith(".pb"):
                    if not data:
                        raise ValueError("Leere Abhängigkeitsmetadaten.")
                    strings = protobuf_strings(data)
                else:
                    strings = data.decode("utf-8").splitlines()
                results.append((entry.filename, marker_hits(strings, metadata=not is_dex)))
            except (ValueError, UnicodeError, struct.error) as error:
                raise ValueError(f"{entry.filename}: {error}") from error
    return results


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Prüft DEX-Strings und enthaltene Abhängigkeitsmetadaten eines fertigen AAB "
                    "auf Werbe-ID-/Werbe-/Attributions-SDK-Marker, unabhängig von AD_ID. Nur lesend."
    )
    parser.add_argument("aab", type=Path, help="Pfad zum lokal vorliegenden Release-AAB")
    args = parser.parse_args(argv)
    try:
        if args.aab.suffix.lower() != ".aab":
            raise ValueError("Eine fertige .aab-Datei angeben.")
        digest = hashlib.sha256()
        with args.aab.open("rb") as source:
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        print(f"AAB: {args.aab}")
        print(f"SHA-256: {digest.hexdigest()}")
        results = check_bundle(args.aab)
        found = False
        for name, hits in results:
            print(f"Geprüft: {name}")
            for label, evidence in hits:
                found = True
                print(f"NEUER FUND gegenüber dem SDK-markerfreien Audit: {name}: "
                      f"{label} – {ascii(evidence)}")
        dex_count = sum(bool(DEX_PATH.fullmatch(name)) for name, _ in results)
        print(f"Vollständig geprüft: {dex_count} DEX-Datei(en), "
              f"{len(results) - dex_count} Metadaten-Datei(en).")
        if len(results) == dex_count:
            print("Abhängigkeitsmetadaten nicht enthalten: kein ergänzender Metadaten-Nachweis.")
        print("Manifestberechtigungen nicht ausgewertet; separaten Berechtigungscheck ausführen.")
        if found:
            print("STOPP: Vor Store-Upload Abhängigkeit und tatsächliche Nutzung prüfen, "
                  "auch ohne AD_ID und auf älteren Android-Versionen. "
                  "Marker sind kein Beweis für Werbe-ID-Nutzung oder Werbung.")
            return 1
        print("Keine bekannten Marker gefunden. Kein Nachweis fehlender Laufzeitnutzung "
              "und keine Store-Freigabe.")
        return 0
    except (OSError, ValueError, TypeError, RuntimeError, RecursionError, zipfile.BadZipFile,
            NotImplementedError, EOFError, zlib.error) as error:
        print(f"PRÜFUNG FEHLGESCHLAGEN: {error} Keine Freigabe.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
