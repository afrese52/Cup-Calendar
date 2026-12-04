#!/usr/bin/env python3
"""Read-only check of all AAB module manifests (AAPT2 protobuf XML). Python 3.9+."""

import argparse
import hashlib
import re
import sys
import zipfile
import zlib
from pathlib import Path

ANDROID_NS = "http://schemas.android.com/apk/res/android"
AD_ID = "com.google.android.gms.permission.AD_ID"
MANIFEST_PATH = re.compile(r"[^/]+/manifest/AndroidManifest\.xml")
MAX_MANIFEST_BYTES = 16 * 1024 * 1024


def varint(data, offset):
    value = 0
    for shift in range(0, 70, 7):
        if offset >= len(data):
            raise ValueError("Abgeschnittene Protobuf-Zahl.")
        byte = data[offset]
        offset += 1
        if shift == 63 and byte > 1:
            raise ValueError("Zu große Protobuf-Zahl.")
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError("Ungültige Protobuf-Zahl.")


def fields(data):
    """Decode bounded protobuf fields; reject corrupt or unsupported encodings."""
    result = {}
    offset = 0
    while offset < len(data):
        tag, offset = varint(data, offset)
        number, wire = tag >> 3, tag & 7
        if not number:
            raise ValueError("Ungültige Protobuf-Feldnummer.")
        if wire == 0:
            value, offset = varint(data, offset)
        else:
            if wire == 2:
                size, offset = varint(data, offset)
            elif wire in (1, 5):
                size = 8 if wire == 1 else 4
            else:
                raise ValueError(f"Nicht unterstützter Protobuf-Wire-Typ: {wire}.")
            end = offset + size
            if end > len(data):
                raise ValueError("Abgeschnittenes Protobuf-Feld.")
            value = data[offset:end]
            offset = end
        result.setdefault(number, []).append(value)
    return result


def single(message, number, default=b""):
    values = message.get(number, [default])
    if len(values) != 1 or not isinstance(values[0], bytes):
        raise ValueError(f"Ungültiges Protobuf-Einzelfeld {number}.")
    return values[0]


def text(message, number):
    return single(message, number).decode("utf-8")


def permission_names(data):
    # AAPT Resources.proto: XmlNode.element=1, XmlElement.name=3,
    # attribute=4, child=5; XmlAttribute namespace_uri=1, name=2,
    # value=3, compiled_item=6. Item.str=2 / raw_str=3, String.value=1.
    node = fields(data)
    root = fields(single(node, 1))
    if text(root, 3) != "manifest" or text(root, 2):
        raise ValueError("Kein gültiges AAPT2-Protobuf-Modulmanifest.")
    permissions = set()
    pending = [root]
    while pending:
        element = pending.pop()
        name = text(element, 3)
        if not name:
            raise ValueError("XML-Element ohne Namen.")
        if name.startswith("uses-permission") and not text(element, 2):
            names = []
            for raw in element.get(4, []):
                attr = fields(raw)
                if text(attr, 1) != ANDROID_NS or text(attr, 2) != "name":
                    continue
                if text(attr, 3):
                    names.append(text(attr, 3))
                if 6 in attr:
                    item = fields(single(attr, 6))
                    for string_field in (2, 3):
                        if string_field in item:
                            names.append(text(fields(single(item, string_field)), 1))
            if not names or any(not name or name != name.strip() for name in names):
                raise ValueError("Berechtigung ohne lesbaren android:name-Wert.")
            if len(set(names)) != 1:
                raise ValueError("Widersprüchliche Berechtigungsnamen.")
            permissions.update(names)
        for raw in element.get(5, []):
            child = fields(raw)
            if 1 in child:
                pending.append(fields(single(child, 1)))
            elif 2 not in child:
                raise ValueError("XML-Knoten ohne Element oder Text.")
    return permissions


def is_ad_permission(permission):
    return permission == AD_ID or (
        permission.startswith("android.permission.")
        and ("ADSERVICES" in permission or "AD_SERVICES" in permission)
    )


def check_bundle(path):
    results = []
    with zipfile.ZipFile(path) as bundle:
        manifests = sorted(
            (entry for entry in bundle.infolist() if MANIFEST_PATH.fullmatch(entry.filename)),
            key=lambda entry: entry.filename,
        )
        names = [entry.filename for entry in manifests]
        if "base/manifest/AndroidManifest.xml" not in names:
            raise ValueError("Das base-Modulmanifest fehlt.")
        if len(names) != len(set(names)):
            raise ValueError("Doppelte Modulmanifeste im AAB.")
        for entry in manifests:
            if entry.file_size > MAX_MANIFEST_BYTES:
                raise ValueError(f"{entry.filename}: Manifest größer als 16 MiB.")
            try:
                permissions = permission_names(bundle.read(entry))
            except (ValueError, TypeError, RecursionError) as error:
                raise ValueError(f"{entry.filename}: {error}") from error
            results.append((entry.filename, sorted(filter(is_ad_permission, permissions))))
    return results


def main(argv=None):
    parser = argparse.ArgumentParser(
        description="Prüft sämtliche Modulmanifeste eines fertigen AAB auf Werbe-ID-/AdServices-Rechte. Nur lesend."
    )
    parser.add_argument("aab", type=Path, help="Pfad zum lokal vorliegenden Release-AAB")
    args = parser.parse_args(argv)
    try:
        if args.aab.suffix.lower() != ".aab":
            raise ValueError("Eine fertige .aab-Datei angeben, nicht app.json oder ein APK.")
        with args.aab.open("rb") as source:
            digest = hashlib.sha256()
            for chunk in iter(lambda: source.read(1024 * 1024), b""):
                digest.update(chunk)
        print(f"AAB: {args.aab}")
        print(f"SHA-256: {digest.hexdigest()}")
        results = check_bundle(args.aab)
        found = False
        for manifest, permissions in results:
            print(f"Geprüft: {manifest}")
            for permission in permissions:
                found = True
                print(f"NEUER FUND gegenüber dem berechtigungsfreien Audit: {manifest}: {permission}")
        print(f"Vollständig geprüft: {len(results)} Modulmanifest(e).")
        if found:
            print("STOPP: Vor Store-Upload Ursache und tatsächliche Nutzung gesondert prüfen. "
                  "Keine Berechtigung entfernt und keine Console-Antwort geändert.")
            return 1
        print("Keine Werbe-ID-/AdServices-Berechtigung gefunden. "
              "Kein Nachweis fehlender Laufzeitnutzung und keine Store-Freigabe.")
        return 0
    except (OSError, ValueError, TypeError, RuntimeError, zipfile.BadZipFile,
            NotImplementedError, EOFError, zlib.error) as error:
        print(f"PRÜFUNG FEHLGESCHLAGEN: {error} Keine Freigabe.", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
