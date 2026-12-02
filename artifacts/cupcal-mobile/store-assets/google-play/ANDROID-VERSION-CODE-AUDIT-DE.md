# Android-Store-Versionscode-Nachweis

Prüfdatum: 2. Dezember 2026.

## Ergebnis

Der zuletzt bestätigte Google-Play-Stand ist Versionscode `2`. Das erste
erfolgreiche Android-Store-AAB nach den fehlgeschlagenen Buildversuchen enthält
im tatsächlich dekodierten Manifest Versionscode `5`. Damit gilt `5 > 2`.

Die Prüfung war statisch. Keines der AABs wurde an Google Play übermittelt oder
veröffentlicht.

## Build- und Versionscodefolge

| EAS-Build | Status | Versionscode | AAB-SHA-256 |
| --- | --- | ---: | --- |
| `7305ed7e-3c9e-4e9d-aa66-3ca115f953b0` | Fehlgeschlagen, kein AAB | `3` reserviert | – |
| `cba8b3aa-8672-40d5-a0b5-4d160b32db4a` | Fehlgeschlagen, kein AAB | `4` reserviert | – |
| `af401aa1-8146-4993-afc2-1700e67889ce` | Fertig, erstes erfolgreiches AAB | `5` | `3f93ebbdeb20d04c62aaa111acddf5ebd3305e070fe7fdf941fdb8787d262354` |
| `1ea6bef8-fc13-4241-8201-5bf369279d5b` | Fertig, zusätzlicher Store-Build | `6` | `6f2dd0e8f56827a7fab73e49d16df8f87722a3c0bb351384aea972ddb3dd7f5a` |

Die fehlgeschlagenen Builds haben den Remote-Zähler vor dem Abbruch bereits
weitergeschaltet, obwohl dabei kein AAB entstand. Die zwei fertigen AABs wurden
direkt aus den jeweiligen EAS-Artefakten geladen und mit SHA-256 gehasht.

## Manifestprüfung

Beide AABs wurden mit Bundletool 1.18.1 aus `base/manifest/AndroidManifest.xml`
dekodiert. Die Manifestwerte stimmen mit den EAS-Builddetails überein:

| EAS-Build | Paketkennung | Versionsname | Manifest-Versionscode |
| --- | --- | --- | ---: |
| `af401aa1-8146-4993-afc2-1700e67889ce` | `de.cup.calendar` | `1.0.0` | `5` |
| `1ea6bef8-fc13-4241-8201-5bf369279d5b` | `de.cup.calendar` | `1.0.0` | `6` |

## Nächster Store-Build

`eas.json` verwendet `cli.appVersionSource: "remote"` und
`production.android.autoIncrement: "versionCode"`. Der zuletzt fertige
Produktionsbuild hat Code `6`; sofern kein weiterer Build den Remote-Zähler
vorher verändert, ist für den nächsten Produktionsbuild Code `7` zu erwarten.
Vor einer Einreichung ist der tatsächlich erzeugte AAB-Code erneut zu prüfen.
