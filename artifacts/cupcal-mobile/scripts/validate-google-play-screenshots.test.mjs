import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { validateGooglePlayScreenshots } from './validate-google-play-screenshots.mjs';

const actualStoreDirectory = fileURLToPath(
  new URL('../store-assets/google-play/', import.meta.url),
);

function makeJpeg(width, height, totalBytes = 23) {
  const image = Buffer.alloc(totalBytes);
  image.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08]);
  image.writeUInt16BE(height, 7);
  image.writeUInt16BE(width, 9);
  image[11] = 3;
  image.set([1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 0xff, 0xd9], 12);
  return image;
}

function makePng(width, height) {
  const image = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(image);
  image.writeUInt32BE(13, 8);
  image.write('IHDR', 12, 'ascii');
  image.writeUInt32BE(width, 16);
  image.writeUInt32BE(height, 20);
  image.set([8, 2, 0, 0, 0], 24);
  return image;
}

function createStoreFixture(references, images = {}) {
  const storeDirectory = mkdtempSync(join(tmpdir(), 'cupcal-play-screenshots-'));
  const screenshotDirectory = join(storeDirectory, 'screenshots');
  mkdirSync(screenshotDirectory, { recursive: true });
  const rows = references
    .map((reference, index) => `| Smartphone-Screenshot ${index + 1} | \`${reference}\` | JPEG oder PNG |`)
    .join('\n');
  writeFileSync(join(storeDirectory, 'STORE-LISTING-DE.md'), `# Store\n\n| Feld | Datei | Info |\n| --- | --- | --- |\n${rows}\n`);
  for (const [name, image] of Object.entries(images)) {
    const filePath = join(screenshotDirectory, name);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, image);
  }
  return storeDirectory;
}

function withStoreFixture(references, images, run) {
  const storeDirectory = createStoreFixture(references, images);
  try {
    run(storeDirectory);
  } finally {
    rmSync(storeDirectory, { recursive: true, force: true });
  }
}

test('prüft die aktuell in der Store-Liste referenzierten Smartphone-Bilder', () => {
  assert.deepEqual(validateGooglePlayScreenshots(actualStoreDirectory), []);
});

test('akzeptiert JPG und PNG an den zulässigen Mindest- und Höchstmaßen', () => {
  withStoreFixture(
    ['screenshots/minimum.jpg', 'screenshots/maximum.png'],
    {
      'minimum.jpg': makeJpeg(320, 3840),
      'maximum.png': makePng(3840, 320),
    },
    (storeDirectory) => {
      assert.deepEqual(validateGooglePlayScreenshots(storeDirectory), []);
    },
  );
});

test('meldet unzulässige Bildmaße und Dateien über 8 MB', () => {
  const oversized = Buffer.concat([
    makeJpeg(500, 500),
    Buffer.alloc(8 * 1024 * 1024 + 1 - 23),
  ]);
  withStoreFixture(
    ['screenshots/too-small.jpg', 'screenshots/too-large.png', 'screenshots/oversized.jpg'],
    {
      'too-small.jpg': makeJpeg(319, 400),
      'too-large.png': makePng(3841, 400),
      'oversized.jpg': oversized,
    },
    (storeDirectory) => {
      const errors = validateGooglePlayScreenshots(storeDirectory);
      assert.ok(errors.some((error) => error.includes('319 × 400 px')));
      assert.ok(errors.some((error) => error.includes('3841 × 400 px')));
      assert.ok(errors.some((error) => error.includes('größer als 8 MB')));
    },
  );
});

test('meldet fehlende und nicht referenzierte Vorschau-Bilder', () => {
  withStoreFixture(
    ['screenshots/missing.jpg', 'screenshots/current.jpg'],
    {
      'current.jpg': makeJpeg(1080, 2340),
      'old-preview.png': makePng(1080, 2340),
    },
    (storeDirectory) => {
      const errors = validateGooglePlayScreenshots(storeDirectory);
      assert.ok(errors.some((error) => error.includes('Referenzierter Smartphone-Screenshot fehlt')));
      assert.ok(errors.some((error) => error.includes('Nicht referenziertes Vorschaubild')));
    },
  );
});

test('weist eine nicht unterstützte oder falsch deklarierte Bilddatei zurück', () => {
  withStoreFixture(
    ['screenshots/one.webp', 'screenshots/two.png'],
    {
      'one.webp': Buffer.from('not an image'),
      'two.png': makeJpeg(1080, 2340),
    },
    (storeDirectory) => {
      const errors = validateGooglePlayScreenshots(storeDirectory);
      assert.ok(errors.some((error) => error.includes('Nicht unterstütztes Screenshot-Format')));
      assert.ok(errors.some((error) => error.includes('Dateiendung und Bildformat stimmen nicht überein')));
    },
  );
});

test('fordert mindestens zwei Smartphone-Screenshots in der Store-Liste', () => {
  withStoreFixture(
    ['screenshots/only.jpg'],
    { 'only.jpg': makeJpeg(1080, 2340) },
    (storeDirectory) => {
      const errors = validateGooglePlayScreenshots(storeDirectory);
      assert.ok(errors.some((error) => error.includes('2 bis 8 Smartphone-Screenshots')));
    },
  );
});

test('weist Pfade außerhalb der Screenshot-Ablage zurück', () => {
  withStoreFixture(
    ['screenshots/../outside.jpg', 'screenshots/current.jpg'],
    { 'current.jpg': makeJpeg(1080, 2340) },
    (storeDirectory) => {
      const errors = validateGooglePlayScreenshots(storeDirectory);
      assert.ok(errors.some((error) => error.includes('Ungültiger Pfad für Smartphone-Screenshot')));
    },
  );
});
