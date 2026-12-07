import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { after, test } from 'node:test';

import { createStaticServer } from '../server/serve.js';

const checkScriptPath = fileURLToPath(
  new URL('./check-live-compression.mjs', import.meta.url),
);
const activeServers = new Set();
const temporaryRoots = new Set();

after(async () => {
  await Promise.all(
    [...activeServers].map(
      (server) => new Promise((resolve) => server.close(resolve)),
    ),
  );
  await Promise.all(
    [...temporaryRoots].map((root) => rm(root, { recursive: true, force: true })),
  );
});

function repeatedComment(content, marker) {
  return `${content}\n/* ${marker.repeat(180)} */`;
}

function createAssets({ includeMissingImport = false } = {}) {
  const missingImport = includeMissingImport
    ? `import './missing.js';\n`
    : '';
  return {
    'index.html': `<!doctype html>
<html lang="de"><head><title>Compression check</title>
<link href="/assets/base.css" rel="stylesheet">
<link rel="preload" as="style" href="/assets/critical.css">
<link rel="modulepreload" href="/assets/preloaded.js">
</head><body>
<script type="module" src="/assets/main.js"></script>
<script type="module">import './assets/inline.js';</script>
<script src="https://i.replit.com/script.js"></script>
${'<!-- html-fixture -->'.repeat(100)}
</body></html>`,
    'assets/base.css': repeatedComment(
      `/* @import './missing-comment.css'; */\n@import './nested.css';\nbody { color: #123; }`,
      'base-css-',
    ),
    'assets/critical.css': repeatedComment(
      `main { display: block; }`,
      'critical-css-',
    ),
    'assets/nested.css': repeatedComment(
      `h1 { font-weight: 700; }`,
      'nested-css-',
    ),
    'assets/preloaded.js': repeatedComment(
      `export const preloaded = true;`,
      'preloaded-js-',
    ),
    'assets/main.js': repeatedComment(
      `const exampleText = "import('./missing-text.js')";
// import './missing-comment.js';
${missingImport}
import './side-effect.js';
import { shared } from './shared.js';
export { reexported } from './reexport.js';
void import('./lazy.js');
console.log(shared);`,
      'main-js-',
    ),
    'assets/inline.js': repeatedComment(
      `export const inlineModule = true;`,
      'inline-js-',
    ),
    'assets/side-effect.js': repeatedComment(
      `const sideEffectLoaded = true; window.sideEffectLoaded = sideEffectLoaded;`,
      'side-effect-js-',
    ),
    'assets/shared.js': repeatedComment(
      `export const shared = 'shared';`,
      'shared-js-',
    ),
    'assets/reexport.js': repeatedComment(
      `export const reexported = 'reexported';`,
      'reexport-js-',
    ),
    'assets/lazy.js': repeatedComment(
      `export const lazy = 'lazy';`,
      'lazy-js-',
    ),
  };
}

async function startFixture({ includeMissingImport, compressionBehavior } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'cupcal-live-compression-'));
  temporaryRoots.add(root);
  await mkdir(join(root, 'assets'));
  for (const [relativePath, content] of Object.entries(
    createAssets({ includeMissingImport }),
  )) {
    await writeFile(join(root, relativePath), content);
  }

  const getCompressedRepresentation = async (filePath, encoding, original) => {
    if (compressionBehavior === 'corrupt-gzip' &&
        filePath.endsWith('/assets/main.js') && encoding === 'gzip') {
      return Buffer.from('not a gzip stream');
    }
    if (compressionBehavior === 'different-brotli' &&
        filePath.endsWith('/assets/main.js') && encoding === 'br') {
      return brotliCompressSync(Buffer.concat([original, Buffer.from('\n// changed')]));
    }
    return encoding === 'br'
      ? brotliCompressSync(original)
      : gzipSync(original);
  };
  const server = createStaticServer({
    root,
    compressHtml: true,
    getCompressedRepresentation,
  });
  activeServers.add(server);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    server,
    root,
  };
}

async function closeFixture(fixture) {
  if (activeServers.has(fixture.server)) {
    activeServers.delete(fixture.server);
    await new Promise((resolve) => fixture.server.close(resolve));
  }
  if (temporaryRoots.has(fixture.root)) {
    temporaryRoots.delete(fixture.root);
    await rm(fixture.root, { recursive: true, force: true });
  }
}

function runCompressionCheck(origin) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [checkScriptPath, origin], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
}

test('checks every HTML, module-preloaded, imported and CSS-imported asset', async () => {
  const fixture = await startFixture();
  try {
    const result = await runCompressionCheck(fixture.origin);
    assert.equal(result.code, 0, result.stderr);
    const entries = result.stdout
      .split('\n')
      .filter((line) => line.startsWith('{'))
      .map((line) => JSON.parse(line));
    const expectedAssets = [
      '/assets/base.css',
      '/assets/critical.css',
      '/assets/nested.css',
      '/assets/preloaded.js',
      '/assets/main.js',
      '/assets/inline.js',
      '/assets/side-effect.js',
      '/assets/shared.js',
      '/assets/reexport.js',
      '/assets/lazy.js',
    ];
    for (const url of expectedAssets) {
      const gets = entries.filter((entry) => entry.method === 'GET' && entry.url === url);
      assert.equal(gets.length, 6, `${url} must be checked in all six encoding cases`);
      assert.equal(
        gets.every((entry) => entry.result === 'PASS'),
        true,
        `${url} must pass every encoding case`,
      );
    }
    assert.equal(result.stdout.includes('i.replit.com'), false);
  } finally {
    await closeFixture(fixture);
  }
});

test('fails when an imported JavaScript file is missing', async () => {
  const fixture = await startFixture({ includeMissingImport: true });
  try {
    const result = await runCompressionCheck(fixture.origin);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /Asset discovery for JavaScript \/assets\/missing\.js: expected HTTP 200/);
  } finally {
    await closeFixture(fixture);
  }
});

test('fails when a compressed file cannot be decoded', async () => {
  const fixture = await startFixture({ compressionBehavior: 'corrupt-gzip' });
  try {
    const result = await runCompressionCheck(fixture.origin);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /incorrect header|invalid stored block|unexpected end/i);
  } finally {
    await closeFixture(fixture);
  }
});

test('fails when one encoding decodes to different file content', async () => {
  const fixture = await startFixture({ compressionBehavior: 'different-brotli' });
  try {
    const result = await runCompressionCheck(fixture.origin);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /decoded asset content changed between encodings/);
  } finally {
    await closeFixture(fixture);
  }
});
