---
name: Zod-Schemas in Node-Tests
description: Node-Tests mit nativer TypeScript-Strip-Unterstützung und generierten Zod-Schemas
---

Wenn ein API-Server-Test unter Node ein generiertes Zod-Schema braucht, importiere den Laufzeit-Export aus `lib/api-zod/src/generated/api.ts` statt über den Paketindex. Der Index verwendet extensionlose TypeScript-Importe, die Node beim nativen Laden nicht auflöst.

Für API-Server-Quelltext unter TypeScript gelten andere Importregeln: Ein direkter Import der `.ts`-Datei scheitert am Typecheck, wenn `allowImportingTsExtensions` nicht aktiviert ist. Für Laufzeitvalidierung in solchen Modulen ein passendes lokales Zod-Schema verwenden, statt den Test-Importweg auf Produktionscode zu übertragen.

**Why:** Node 24 kann TypeScript-Quelltext strippen, löst aber extensionlose ESM-Importe nicht automatisch auf; der API-Typecheck lehnt zugleich direkte `.ts`-Importpfade ab.

**How to apply:** In `.mjs`-Tests mit `node --experimental-strip-types` den konkreten generierten API-Schema-Export relativ importieren. In `.ts`-Servermodulen bei Bedarf lokal mit `zod` validieren.
