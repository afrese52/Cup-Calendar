import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const STORE_DIRECTORY = resolve(SCRIPT_DIRECTORY, '../store-assets/google-play');
const MIN_IMAGE_SIDE = 320;
const MAX_IMAGE_SIDE = 3840;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif', '.bmp', '.tif', '.tiff', '.heic', '.svg',
]);
const SUPPORTED_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png']);
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_START_OF_FRAME_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function readImageInfo(buffer) {
  if (buffer.length >= 24 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (buffer.toString('ascii', 12, 16) !== 'IHDR') {
      throw new Error('PNG-Datei enthält keinen gültigen IHDR-Block.');
    }
    return {
      format: 'PNG',
      width: buffer.readUInt32BE(16),
      height: buffer.readUInt32BE(20),
    };
  }

  if (buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset < buffer.length) {
      if (buffer[offset] !== 0xff) {
        throw new Error('JPEG-Datei enthält einen ungültigen Marker.');
      }
      while (buffer[offset] === 0xff) offset++;
      const marker = buffer[offset++];
      if (marker === 0xda || marker === 0xd9) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      if (offset + 2 > buffer.length) break;

      const segmentLength = buffer.readUInt16BE(offset);
      if (segmentLength < 2 || offset + segmentLength > buffer.length) {
        throw new Error('JPEG-Datei enthält ein ungültiges Segment.');
      }
      if (JPEG_START_OF_FRAME_MARKERS.has(marker)) {
        if (segmentLength < 7) throw new Error('JPEG-Bildmaße sind unvollständig.');
        return {
          format: 'JPEG',
          height: buffer.readUInt16BE(offset + 3),
          width: buffer.readUInt16BE(offset + 5),
        };
      }
      offset += segmentLength;
    }
    throw new Error('JPEG-Datei enthält keine lesbaren Bildmaße.');
  }

  throw new Error('Dateiinhalt ist weder ein gültiges PNG- noch JPEG-Bild.');
}

function listImageFiles(directory, rootDirectory = directory) {
  if (!existsSync(directory)) return [];
  const images = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = resolve(directory, entry.name);
    if (entry.isDirectory()) {
      images.push(...listImageFiles(fullPath, rootDirectory));
    } else if (entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      images.push(relative(rootDirectory, fullPath).split(sep).join('/'));
    }
  }
  return images;
}

function resolveScreenshotPath(storeDirectory, screenshotsDirectory, reference) {
  const candidate = resolve(storeDirectory, reference);
  const relativePath = relative(screenshotsDirectory, candidate);
  if (!relativePath || relativePath.startsWith(`..${sep}`) || relativePath === '..') {
    return null;
  }
  return candidate;
}

export function validateGooglePlayScreenshots(storeDirectory = STORE_DIRECTORY) {
  const errors = [];
  const listingPath = resolve(storeDirectory, 'STORE-LISTING-DE.md');
  const screenshotsDirectory = resolve(storeDirectory, 'screenshots');

  if (!existsSync(listingPath)) {
    return ['Die Store-Liste STORE-LISTING-DE.md fehlt.'];
  }
  const listing = readFileSync(listingPath, 'utf8');
  const references = [
    ...listing.matchAll(/^\|\s*Smartphone-Screenshot\b[^|]*\|\s*`([^`]+)`\s*\|/gim),
  ].map((match) => match[1].trim());

  if (references.length < 2 || references.length > 8) {
    errors.push(
      `Die Store-Liste muss 2 bis 8 Smartphone-Screenshots referenzieren (gefunden: ${references.length}).`,
    );
  }
  if (!existsSync(screenshotsDirectory)) {
    errors.push('Der Screenshot-Ordner screenshots/ fehlt.');
  }

  const referenceSet = new Set();
  const screenshotFiles = listImageFiles(screenshotsDirectory);
  for (const reference of references) {
    const normalizedReference = reference.replaceAll('\\', '/');
    if (referenceSet.has(normalizedReference)) {
      errors.push(`Smartphone-Screenshot ist mehrfach referenziert: ${normalizedReference}`);
      continue;
    }
    referenceSet.add(normalizedReference);
    const referenceSegments = normalizedReference.split('/');
    if (
      !normalizedReference.startsWith('screenshots/')
      || referenceSegments.some((segment) => segment === '.' || segment === '..' || segment === '')
    ) {
      errors.push(`Ungültiger Pfad für Smartphone-Screenshot: ${normalizedReference}`);
      continue;
    }

    const screenshotPath = resolveScreenshotPath(
      storeDirectory,
      screenshotsDirectory,
      normalizedReference,
    );
    if (!screenshotPath) {
      errors.push(`Smartphone-Screenshot muss im Ordner screenshots/ liegen: ${normalizedReference}`);
      continue;
    }
    if (!existsSync(screenshotPath) || !statSync(screenshotPath).isFile()) {
      errors.push(`Referenzierter Smartphone-Screenshot fehlt: ${normalizedReference}`);
      continue;
    }

    const extension = extname(screenshotPath).toLowerCase();
    if (!SUPPORTED_EXTENSIONS.has(extension)) {
      errors.push(`Nicht unterstütztes Screenshot-Format: ${normalizedReference} (nur JPG oder PNG).`);
      continue;
    }

    const image = readFileSync(screenshotPath);
    if (image.length === 0) {
      errors.push(`Smartphone-Screenshot ist leer: ${normalizedReference}`);
      continue;
    }
    if (image.length > MAX_IMAGE_BYTES) {
      errors.push(`Smartphone-Screenshot ist größer als 8 MB: ${normalizedReference}`);
    }

    try {
      const info = readImageInfo(image);
      const expectedFormat = extension === '.png' ? 'PNG' : 'JPEG';
      if (info.format !== expectedFormat) {
        errors.push(
          `Dateiendung und Bildformat stimmen nicht überein: ${normalizedReference} (${info.format}).`,
        );
      }
      if (
        info.width < MIN_IMAGE_SIDE
        || info.width > MAX_IMAGE_SIDE
        || info.height < MIN_IMAGE_SIDE
        || info.height > MAX_IMAGE_SIDE
      ) {
        errors.push(
          `Ungültige Maße für ${normalizedReference}: ${info.width} × ${info.height} px (jede Seite muss 320 bis 3840 px groß sein).`,
        );
      }
    } catch (error) {
      errors.push(`${normalizedReference}: ${error.message}`);
    }
  }

  for (const imagePath of screenshotFiles) {
    const reference = `screenshots/${imagePath}`;
    if (!referenceSet.has(reference)) {
      errors.push(`Nicht referenziertes Vorschaubild im Screenshot-Ordner: ${reference}`);
    }
  }

  return errors;
}

function runCli() {
  const errors = validateGooglePlayScreenshots();
  if (errors.length > 0) {
    console.error('Google-Play-Screenshot-Prüfung fehlgeschlagen:');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
    return;
  }

  const count = [
    ...readFileSync(resolve(STORE_DIRECTORY, 'STORE-LISTING-DE.md'), 'utf8')
      .matchAll(/^\|\s*Smartphone-Screenshot\b[^|]*\|\s*`([^`]+)`\s*\|/gim),
  ].length;
  console.log(`${count} referenzierte Google-Play-Smartphone-Screenshots erfolgreich geprüft.`);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runCli();
}
