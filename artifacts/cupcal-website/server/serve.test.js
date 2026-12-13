import assert from 'node:assert/strict';
import { gunzipSync, gzipSync } from 'node:zlib';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { after, test } from 'node:test';

import {
  chooseContentEncoding,
  createStaticServer,
  resolvePublicFile,
} from './serve.js';

let temporaryRoot;
let server;
let origin;

function getResponse(
  pathname,
  headers = {},
  requestOrigin = origin,
  method = 'GET',
) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      `${requestOrigin}${pathname}`,
      { headers, method },
      (response) => {
        const chunks = [];
        response.on('data', (chunk) => chunks.push(chunk));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

function createCompressionTestServer(options) {
  return createStaticServer({ compressHtml: true, ...options });
}

test('selects an accepted compression format by quality', () => {
  assert.equal(chooseContentEncoding('gzip, br'), 'br');
  assert.equal(chooseContentEncoding('br;q=0.2, gzip;q=0.8'), 'gzip');
  assert.equal(chooseContentEncoding('*'), 'br');
  assert.equal(chooseContentEncoding('gzip;q=0, *;q=1'), 'br');
  assert.equal(chooseContentEncoding('br;q=0, gzip;q=0.5, *;q=1'), 'gzip');
  assert.equal(chooseContentEncoding('*;q=0'), null);
  assert.equal(chooseContentEncoding('gzip;q=0, br;q=0'), null);
  assert.equal(chooseContentEncoding('identity'), null);
  assert.equal(chooseContentEncoding(undefined), null);
  assert.equal(chooseContentEncoding(''), null);
});

test('keeps HTML uncompressed for Replit analytics injection and compresses assets', async () => {
  temporaryRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-'));
  await mkdir(join(temporaryRoot, 'assets'));
  await mkdir(join(temporaryRoot, 'turnierzeiten'));
  const page = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const script = `window.cupcal = '${'calendar '.repeat(200)}';`;
  const topicPage = '<main><h1>Turnierzeiten in deiner Gerätezeitzone</h1></main>';
  const notFoundPage = '<main><h1>Diese Seite gibt es nicht.</h1></main>';
  await writeFile(join(temporaryRoot, 'index.html'), page);
  await writeFile(join(temporaryRoot, '404.html'), notFoundPage);
  await writeFile(join(temporaryRoot, 'assets', 'app.js'), script);
  await writeFile(join(temporaryRoot, 'assets', 'app-ABC1234.js'), script);
  await writeFile(join(temporaryRoot, 'assets', 'tiny.txt'), 'CupCal');
  await writeFile(join(temporaryRoot, 'turnierzeiten', 'index.html'), topicPage);

  server = createStaticServer({ root: temporaryRoot, basePath: '/' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  origin = `http://127.0.0.1:${server.address().port}`;

  const brotliPage = await getResponse('/', {
    'accept-encoding': 'br, gzip',
  });
  assert.equal(brotliPage.status, 200);
  assert.equal(brotliPage.headers['content-encoding'], undefined);
  assert.equal(brotliPage.headers.vary, 'Accept-Encoding');
  assert.equal(brotliPage.headers['cache-control'], 'no-cache');
  assert.equal(brotliPage.body.toString(), page);

  const brotliHead = await getResponse(
    '/',
    { 'accept-encoding': 'br, gzip' },
    origin,
    'HEAD',
  );
  assert.equal(brotliHead.status, brotliPage.status);
  for (const header of [
    'cache-control',
    'content-encoding',
    'content-length',
    'content-type',
    'vary',
    'x-content-type-options',
  ]) {
    assert.equal(
      brotliHead.headers[header],
      brotliPage.headers[header],
      header,
    );
  }
  assert.equal(brotliHead.headers['content-encoding'], undefined);
  assert.equal(brotliHead.headers['content-length'], String(brotliPage.body.length));
  assert.equal(brotliHead.body.length, 0);

  const gzipScript = await getResponse('/assets/app.js', {
    'accept-encoding': 'gzip',
  });
  assert.equal(gzipScript.status, 200);
  assert.equal(gzipScript.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(gzipScript.body).toString(), script);
  const fingerprintedScript = await getResponse('/assets/app-ABC1234.js');
  assert.equal(fingerprintedScript.status, 200);
  assert.equal(
    fingerprintedScript.headers['cache-control'],
    'public, max-age=31536000, immutable',
  );

  const gzipHead = await getResponse(
    '/assets/app.js',
    { 'accept-encoding': 'gzip' },
    origin,
    'HEAD',
  );
  assert.equal(gzipHead.status, gzipScript.status);
  assert.equal(
    gzipHead.headers['content-encoding'],
    gzipScript.headers['content-encoding'],
  );
  assert.equal(
    gzipHead.headers['content-length'],
    gzipScript.headers['content-length'],
  );
  assert.equal(
    gzipHead.headers['content-type'],
    gzipScript.headers['content-type'],
  );
  assert.equal(gzipHead.headers.vary, gzipScript.headers.vary);
  assert.equal(gzipHead.body.length, 0);

  const identityOnly = await getResponse('/', {
    'accept-encoding': 'identity',
  });
  assert.equal(identityOnly.status, 200);
  assert.equal(identityOnly.headers['content-encoding'], undefined);
  assert.equal(identityOnly.body.toString(), page);

  const noCompressionHeader = await getResponse('/');
  assert.equal(noCompressionHeader.status, 200);
  assert.equal(noCompressionHeader.headers['content-encoding'], undefined);
  assert.equal(noCompressionHeader.body.toString(), page);

  const gzipExcluded = await getResponse('/', {
    'accept-encoding': 'gzip;q=0, br;q=1',
  });
  assert.equal(gzipExcluded.status, 200);
  assert.equal(gzipExcluded.headers['content-encoding'], undefined);
  assert.equal(gzipExcluded.body.toString(), page);

  const identityExplicitlyExcluded = await getResponse('/', {
    'accept-encoding': 'identity;q=0, gzip;q=0, br;q=0',
  });
  assert.equal(identityExplicitlyExcluded.status, 406);
  assert.equal(
    identityExplicitlyExcluded.headers['content-encoding'],
    undefined,
  );
  assert.equal(identityExplicitlyExcluded.headers.vary, 'Accept-Encoding');
  assert.equal(identityExplicitlyExcluded.body.toString(), 'Not Acceptable');

  const rejectedHead = await getResponse(
    '/',
    { 'accept-encoding': 'identity;q=0, gzip;q=0, br;q=0' },
    origin,
    'HEAD',
  );
  assert.equal(rejectedHead.status, 406);
  assert.equal(rejectedHead.headers['content-encoding'], undefined);
  assert.equal(
    rejectedHead.headers['content-type'],
    identityExplicitlyExcluded.headers['content-type'],
  );
  assert.equal(
    rejectedHead.headers['content-length'],
    identityExplicitlyExcluded.headers['content-length'],
  );
  assert.equal(
    rejectedHead.headers.vary,
    identityExplicitlyExcluded.headers.vary,
  );
  assert.equal(rejectedHead.body.length, 0);

  const tinyResourceRequiresCompression = await getResponse('/assets/tiny.txt', {
    'accept-encoding': 'gzip, identity;q=0',
  });
  assert.equal(tinyResourceRequiresCompression.status, 200);
  assert.equal(tinyResourceRequiresCompression.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(tinyResourceRequiresCompression.body).toString(), 'CupCal');

  const wildcardExcludesAll = await getResponse('/', {
    'accept-encoding': '*;q=0',
  });
  assert.equal(wildcardExcludesAll.status, 406);

  const wildcardExcludesCompressionOnly = await getResponse('/', {
    'accept-encoding': '*;q=0, identity;q=1',
  });
  assert.equal(wildcardExcludesCompressionOnly.status, 200);
  assert.equal(wildcardExcludesCompressionOnly.headers['content-encoding'], undefined);

  const unknownRoute = await getResponse('/kalender/');
  assert.equal(unknownRoute.status, 404);
  assert.equal(unknownRoute.body.toString(), notFoundPage);
  assert.equal(unknownRoute.headers['cache-control'], 'no-cache');

  const unknownRouteHead = await getResponse(
    '/kalender/',
    {},
    origin,
    'HEAD',
  );
  assert.equal(unknownRouteHead.status, unknownRoute.status);
  for (const header of [
    'cache-control',
    'content-length',
    'content-type',
    'vary',
    'x-content-type-options',
  ]) {
    assert.equal(
      unknownRouteHead.headers[header],
      unknownRoute.headers[header],
      header,
    );
  }
  assert.equal(unknownRouteHead.body.length, 0);

  const topicRoute = await getResponse('/turnierzeiten/');
  assert.equal(topicRoute.status, 200);
  assert.equal(topicRoute.body.toString(), topicPage);

  const topicRouteWithoutSlash = await getResponse('/turnierzeiten');
  assert.equal(topicRouteWithoutSlash.status, 200);
  assert.equal(topicRouteWithoutSlash.body.toString(), topicPage);

  const missingAsset = await getResponse('/assets/missing.js');
  assert.equal(missingAsset.status, 404);
  assert.equal(missingAsset.body.toString(), 'Not Found');

  const missingAssetHead = await getResponse(
    '/assets/missing.js',
    {},
    origin,
    'HEAD',
  );
  assert.equal(missingAssetHead.status, missingAsset.status);
  for (const header of ['content-length', 'content-type']) {
    assert.equal(
      missingAssetHead.headers[header],
      missingAsset.headers[header],
      header,
    );
  }
  assert.equal(missingAssetHead.body.length, 0);
});

test('does not send a body for an unknown page when no 404 page exists', async () => {
  const missingPageRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-404-'));
  await writeFile(join(missingPageRoot, 'index.html'), '<main>Home</main>');
  const missingPageServer = createStaticServer({ root: missingPageRoot });
  await new Promise((resolve, reject) => {
    missingPageServer.once('error', reject);
    missingPageServer.listen(0, '127.0.0.1', resolve);
  });
  const missingPageOrigin = `http://127.0.0.1:${missingPageServer.address().port}`;

  try {
    const getResult = await getResponse('/unknown-page', {}, missingPageOrigin);
    const headResult = await getResponse(
      '/unknown-page',
      {},
      missingPageOrigin,
      'HEAD',
    );
    assert.equal(getResult.status, 404);
    assert.equal(getResult.body.toString(), 'Not Found');
    assert.equal(headResult.status, getResult.status);
    assert.equal(headResult.headers['content-length'], getResult.headers['content-length']);
    assert.equal(headResult.headers['content-type'], getResult.headers['content-type']);
    assert.equal(headResult.body.length, 0);
  } finally {
    await new Promise((resolve) => missingPageServer.close(resolve));
    await rm(missingPageRoot, { recursive: true, force: true });
  }
});

test('falls back to the original page and asset when compression fails', async () => {
  const originalPage = `<main>${'CupCal calendar '.repeat(100)}</main>`;
  const originalScript = `window.cupcal = '${'events '.repeat(200)}';`;
  const fallbackRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-fallback-'));
  await mkdir(join(fallbackRoot, 'assets'));
  await writeFile(join(fallbackRoot, 'index.html'), originalPage);
  await writeFile(join(fallbackRoot, 'assets', 'app.js'), originalScript);
  const compressionFailureEvents = [];
  const compressionWarnings = [];

  const fallbackServer = createCompressionTestServer({
    root: fallbackRoot,
    basePath: '/',
    reportCompressionFailure: (event) => compressionFailureEvents.push(event),
    reportCompressionWarning: (event) => compressionWarnings.push(event),
    getCompressedRepresentation: async (_filePath, encoding) => {
      throw new Error(`simulated ${encoding} compression failure`);
    },
  });
  await new Promise((resolve, reject) => {
    fallbackServer.once('error', reject);
    fallbackServer.listen(0, '127.0.0.1', resolve);
  });
  const fallbackOrigin = `http://127.0.0.1:${fallbackServer.address().port}`;

  try {
    const pageResponse = await getResponse(
      '/',
      { 'accept-encoding': 'br, gzip' },
      fallbackOrigin,
    );
    assert.equal(pageResponse.status, 200);
    assert.equal(pageResponse.headers['content-encoding'], undefined);
    assert.equal(pageResponse.headers['content-length'], String(Buffer.byteLength(originalPage)));
    assert.equal(pageResponse.body.toString(), originalPage);

    const pageHeadResponse = await getResponse(
      '/',
      { 'accept-encoding': 'br, gzip' },
      fallbackOrigin,
      'HEAD',
    );
    assert.equal(pageHeadResponse.status, pageResponse.status);
    assert.equal(pageHeadResponse.headers['content-encoding'], undefined);
    assert.equal(
      pageHeadResponse.headers['content-length'],
      String(Buffer.byteLength(originalPage)),
    );
    assert.equal(
      pageHeadResponse.headers['content-length'],
      pageResponse.headers['content-length'],
    );
    assert.equal(
      pageHeadResponse.headers['content-type'],
      pageResponse.headers['content-type'],
    );
    assert.equal(pageHeadResponse.headers.vary, pageResponse.headers.vary);
    assert.equal(
      pageHeadResponse.headers['cache-control'],
      pageResponse.headers['cache-control'],
    );
    assert.equal(pageHeadResponse.body.length, 0);

    const assetResponse = await getResponse(
      '/assets/app.js',
      { 'accept-encoding': 'gzip' },
      fallbackOrigin,
    );
    assert.equal(assetResponse.status, 200);
    assert.equal(assetResponse.headers['content-encoding'], undefined);
    assert.equal(assetResponse.headers['content-length'], String(Buffer.byteLength(originalScript)));
    assert.equal(assetResponse.body.toString(), originalScript);

    const assetHeadResponse = await getResponse(
      '/assets/app.js',
      { 'accept-encoding': 'gzip' },
      fallbackOrigin,
      'HEAD',
    );
    assert.equal(assetHeadResponse.status, assetResponse.status);
    assert.equal(assetHeadResponse.headers['content-encoding'], undefined);
    assert.equal(
      assetHeadResponse.headers['content-length'],
      String(Buffer.byteLength(originalScript)),
    );
    assert.equal(
      assetHeadResponse.headers['content-length'],
      assetResponse.headers['content-length'],
    );
    assert.equal(
      assetHeadResponse.headers['content-type'],
      assetResponse.headers['content-type'],
    );
    assert.equal(assetHeadResponse.headers.vary, assetResponse.headers.vary);
    assert.equal(
      assetHeadResponse.headers['cache-control'],
      assetResponse.headers['cache-control'],
    );
    assert.equal(assetHeadResponse.body.length, 0);

    assert.deepEqual(compressionFailureEvents, [
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'br',
        failureCount: 1,
        windowFailureCount: 1,
        eligibleResponseCount: 1,
        fallbackRatePercent: 100,
        windowSeconds: 60,
      },
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'br',
        failureCount: 2,
        windowFailureCount: 2,
        eligibleResponseCount: 2,
        fallbackRatePercent: 100,
        windowSeconds: 60,
      },
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'gzip',
        failureCount: 3,
        windowFailureCount: 3,
        eligibleResponseCount: 3,
        fallbackRatePercent: 100,
        windowSeconds: 60,
      },
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'gzip',
        failureCount: 4,
        windowFailureCount: 4,
        eligibleResponseCount: 4,
        fallbackRatePercent: 100,
        windowSeconds: 60,
      },
    ]);
    assert.equal(
      JSON.stringify(compressionFailureEvents).includes(fallbackRoot),
      false,
    );
    assert.deepEqual(compressionWarnings, []);
  } finally {
    await new Promise((resolve) => fallbackServer.close(resolve));
    await rm(fallbackRoot, { recursive: true, force: true });
  }
});

test('reports the fallback rate among eligible responses in the same time window', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const metricsRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-metrics-'));
  await writeFile(join(metricsRoot, 'index.html'), original);
  const compressionFailureEvents = [];
  let compressionAttempts = 0;
  const metricsServer = createCompressionTestServer({
    root: metricsRoot,
    reportCompressionFailure: (event) =>
      compressionFailureEvents.push(event),
    getCompressedRepresentation: async (_filePath, _encoding, body) => {
      compressionAttempts += 1;
      if (compressionAttempts === 3) {
        throw new Error('sensitive compression failure detail');
      }
      return gzipSync(body);
    },
  });
  await new Promise((resolve, reject) => {
    metricsServer.once('error', reject);
    metricsServer.listen(0, '127.0.0.1', resolve);
  });
  const metricsOrigin = `http://127.0.0.1:${metricsServer.address().port}`;

  try {
    const identityResponse = await getResponse(
      '/',
      { 'accept-encoding': 'identity' },
      metricsOrigin,
    );
    assert.equal(identityResponse.status, 200);
    assert.equal(identityResponse.headers['content-encoding'], undefined);

    const rejectedResponse = await getResponse(
      '/',
      { 'accept-encoding': 'identity;q=0, gzip;q=0, br;q=0' },
      metricsOrigin,
    );
    assert.equal(rejectedResponse.status, 406);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await getResponse(
        `/?private-path-marker=${attempt}`,
        {
          'accept-encoding': 'gzip',
          authorization: 'Bearer private-header-marker',
        },
        metricsOrigin,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], 'gzip');
    }

    const fallbackResponse = await getResponse(
      '/?private-path-marker=failed',
      {
        'accept-encoding': 'gzip',
        authorization: 'Bearer private-header-marker',
      },
      metricsOrigin,
    );
    assert.equal(fallbackResponse.status, 200);
    assert.equal(fallbackResponse.headers['content-encoding'], undefined);
    assert.equal(fallbackResponse.body.toString(), original);
    assert.deepEqual(compressionFailureEvents, [
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'gzip',
        failureCount: 1,
        windowFailureCount: 1,
        eligibleResponseCount: 3,
        fallbackRatePercent: (1 / 3) * 100,
        windowSeconds: 60,
      },
    ]);
    const metricText = JSON.stringify(compressionFailureEvents);
    assert.equal(metricText.includes('private-path-marker'), false);
    assert.equal(metricText.includes('private-header-marker'), false);
    assert.equal(
      metricText.includes('sensitive compression failure detail'),
      false,
    );
    assert.equal(metricText.includes(metricsRoot), false);
  } finally {
    await new Promise((resolve) => metricsServer.close(resolve));
    await rm(metricsRoot, { recursive: true, force: true });
  }
});

test('drops old successful responses and fallbacks together from the rolling rate', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const metricsRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-expired-metrics-'));
  await writeFile(join(metricsRoot, 'index.html'), original);
  const compressionFailureEvents = [];
  let currentTime = 0;
  let compressionAttempts = 0;
  const metricsServer = createCompressionTestServer({
    root: metricsRoot,
    now: () => currentTime,
    reportCompressionFailure: (event) =>
      compressionFailureEvents.push(event),
    getCompressedRepresentation: async (_filePath, _encoding, body) => {
      compressionAttempts += 1;
      if (compressionAttempts === 2 || compressionAttempts === 4) {
        throw new Error('simulated compression failure');
      }
      return gzipSync(body);
    },
  });
  await new Promise((resolve, reject) => {
    metricsServer.once('error', reject);
    metricsServer.listen(0, '127.0.0.1', resolve);
  });
  const metricsOrigin = `http://127.0.0.1:${metricsServer.address().port}`;

  try {
    const initialSuccess = await getResponse(
      '/?attempt=initial-success',
      { 'accept-encoding': 'gzip' },
      metricsOrigin,
    );
    assert.equal(initialSuccess.status, 200);
    assert.equal(initialSuccess.headers['content-encoding'], 'gzip');

    const initialFallback = await getResponse(
      '/?attempt=initial-fallback',
      { 'accept-encoding': 'gzip' },
      metricsOrigin,
    );
    assert.equal(initialFallback.status, 200);
    assert.equal(initialFallback.headers['content-encoding'], undefined);
    assert.deepEqual(compressionFailureEvents[0], {
      event: 'cupcal.static_compression.failure',
      version: 1,
      encoding: 'gzip',
      failureCount: 1,
      windowFailureCount: 1,
      eligibleResponseCount: 2,
      fallbackRatePercent: 50,
      windowSeconds: 60,
    });

    currentTime = 60_000;
    const currentSuccess = await getResponse(
      '/?attempt=current-success',
      { 'accept-encoding': 'gzip' },
      metricsOrigin,
    );
    assert.equal(currentSuccess.status, 200);
    assert.equal(currentSuccess.headers['content-encoding'], 'gzip');

    const currentFallback = await getResponse(
      '/?attempt=current-fallback',
      { 'accept-encoding': 'gzip' },
      metricsOrigin,
    );
    assert.equal(currentFallback.status, 200);
    assert.equal(currentFallback.headers['content-encoding'], undefined);
    assert.deepEqual(compressionFailureEvents[1], {
      event: 'cupcal.static_compression.failure',
      version: 1,
      encoding: 'gzip',
      failureCount: 2,
      windowFailureCount: 1,
      eligibleResponseCount: 2,
      fallbackRatePercent: 50,
      windowSeconds: 60,
    });
    assert.equal(compressionFailureEvents.length, 2);
  } finally {
    await new Promise((resolve) => metricsServer.close(resolve));
    await rm(metricsRoot, { recursive: true, force: true });
  }
});

test('counts concurrent compression outcomes once when they complete out of order', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const metricsRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-concurrent-metrics-'));
  await writeFile(join(metricsRoot, 'index.html'), original);
  const compressionFailureEvents = [];
  const pendingCompressions = [];
  let allCompressionsStarted;
  const allCompressionsStartedPromise = new Promise((resolve) => {
    allCompressionsStarted = resolve;
  });
  let currentTime = 0;
  let compressionAttempts = 0;
  const metricsServer = createCompressionTestServer({
    root: metricsRoot,
    now: () => currentTime,
    reportCompressionFailure: (event) =>
      compressionFailureEvents.push(event),
    getCompressedRepresentation: (_filePath, _encoding, body) =>
      new Promise((resolve, reject) => {
        compressionAttempts += 1;
        pendingCompressions.push({
          succeed: () => resolve(gzipSync(body)),
          fail: () => reject(new Error('simulated compression failure')),
        });
        if (pendingCompressions.length === 4) {
          allCompressionsStarted();
        }
      }),
  });
  await new Promise((resolve, reject) => {
    metricsServer.once('error', reject);
    metricsServer.listen(0, '127.0.0.1', resolve);
  });
  const metricsOrigin = `http://127.0.0.1:${metricsServer.address().port}`;

  try {
    const responses = Array.from({ length: 4 }, (_, attempt) =>
      getResponse(
        `/?attempt=${attempt}`,
        { 'accept-encoding': 'gzip' },
        metricsOrigin,
      ),
    );
    await allCompressionsStartedPromise;
    assert.equal(compressionAttempts, 4);

    const completeAttempt = async (attempt, completedAt, succeeds) => {
      currentTime = completedAt;
      if (succeeds) pendingCompressions[attempt].succeed();
      else pendingCompressions[attempt].fail();

      const response = await responses[attempt];
      assert.equal(response.status, 200);
      if (succeeds) {
        assert.equal(response.headers['content-encoding'], 'gzip');
        assert.equal(gunzipSync(response.body).toString(), original);
      } else {
        assert.equal(response.headers['content-encoding'], undefined);
        assert.equal(response.body.toString(), original);
      }
    };

    // Start order is 0, 1, 2, 3; finish order is 1, 2, 0, 3.
    await completeAttempt(1, 10_000, false);
    await completeAttempt(2, 20_000, true);
    await completeAttempt(0, 30_000, true);
    await completeAttempt(3, 40_000, false);

    assert.deepEqual(compressionFailureEvents, [
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'gzip',
        failureCount: 1,
        windowFailureCount: 1,
        eligibleResponseCount: 1,
        fallbackRatePercent: 100,
        windowSeconds: 60,
      },
      {
        event: 'cupcal.static_compression.failure',
        version: 1,
        encoding: 'gzip',
        failureCount: 2,
        windowFailureCount: 2,
        eligibleResponseCount: 4,
        fallbackRatePercent: 50,
        windowSeconds: 60,
      },
    ]);
    assert.equal(
      compressionFailureEvents.every(
        (event) => event.fallbackRatePercent >= 0 && event.fallbackRatePercent <= 100,
      ),
      true,
    );
  } finally {
    await new Promise((resolve) => metricsServer.close(resolve));
    await rm(metricsRoot, { recursive: true, force: true });
  }
});

test('warns once when compression failures reach the threshold without exposing request data', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const monitoringRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-monitor-'));
  await writeFile(join(monitoringRoot, 'index.html'), original);
  const compressionWarnings = [];
  let currentTime = 0;
  const monitoringServer = createCompressionTestServer({
    root: monitoringRoot,
    reportCompressionWarning: (event) => compressionWarnings.push(event),
    now: () => currentTime,
    getCompressedRepresentation: async () => {
      throw new Error('sensitive compression failure detail');
    },
  });
  await new Promise((resolve, reject) => {
    monitoringServer.once('error', reject);
    monitoringServer.listen(0, '127.0.0.1', resolve);
  });
  const monitoringOrigin = `http://127.0.0.1:${monitoringServer.address().port}`;

  try {
    for (let attempt = 0; attempt < 6; attempt += 1) {
      currentTime = attempt * 10_000;
      const response = await getResponse(
        `/?private-path-marker=${attempt}`,
        {
          'accept-encoding': 'gzip',
          authorization: 'Bearer private-header-marker',
        },
        monitoringOrigin,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.equal(response.body.toString(), original);
      assert.equal(compressionWarnings.length, attempt >= 4 ? 1 : 0);
    }

    assert.deepEqual(compressionWarnings, [
      {
        event: 'cupcal.static_compression.warning',
        version: 1,
        failureCount: 5,
        threshold: 5,
        windowSeconds: 60,
      },
    ]);
    const warningText = JSON.stringify(compressionWarnings);
    assert.equal(warningText.includes('private-path-marker'), false);
    assert.equal(warningText.includes('private-header-marker'), false);
    assert.equal(warningText.includes('sensitive compression failure detail'), false);
  } finally {
    await new Promise((resolve) => monitoringServer.close(resolve));
    await rm(monitoringRoot, { recursive: true, force: true });
  }
});

test('emits a sanitized test warning on startup only when explicitly enabled', async () => {
  const monitoringRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-test-warning-'));
  await writeFile(join(monitoringRoot, 'index.html'), `<main>${'CupCal '.repeat(100)}</main>`);
  const compressionWarnings = [];
  const monitoringServer = createCompressionTestServer({
    root: monitoringRoot,
    reportCompressionWarning: (event) => compressionWarnings.push(event),
    emitCompressionWarningTestOnStart: true,
  });

  try {
    await new Promise((resolve, reject) => {
      monitoringServer.once('error', reject);
      monitoringServer.listen(0, '127.0.0.1', resolve);
    });

    assert.deepEqual(compressionWarnings, [
      {
        event: 'cupcal.static_compression.warning',
        version: 1,
        failureCount: 5,
        threshold: 5,
        windowSeconds: 60,
        test: true,
      },
    ]);
    const warningText = JSON.stringify(compressionWarnings);
    assert.equal(warningText.includes(monitoringRoot), false);
    assert.equal(warningText.includes('authorization'), false);
    assert.equal(warningText.includes('request'), false);
    assert.equal(warningText.includes('error detail'), false);
  } finally {
    await new Promise((resolve) => monitoringServer.close(resolve));
    await rm(monitoringRoot, { recursive: true, force: true });
  }
});

test('does not warn when compression failures are more than 60 seconds apart', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const monitoringRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-spaced-monitor-'));
  await writeFile(join(monitoringRoot, 'index.html'), original);
  const compressionWarnings = [];
  let currentTime = 0;
  const monitoringServer = createCompressionTestServer({
    root: monitoringRoot,
    reportCompressionWarning: (event) => compressionWarnings.push(event),
    now: () => currentTime,
    getCompressedRepresentation: async () => {
      throw new Error('simulated compression failure');
    },
  });
  await new Promise((resolve, reject) => {
    monitoringServer.once('error', reject);
    monitoringServer.listen(0, '127.0.0.1', resolve);
  });
  const monitoringOrigin = `http://127.0.0.1:${monitoringServer.address().port}`;

  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      currentTime = attempt * 60_001;
      const response = await getResponse(
        `/?attempt=${attempt}`,
        { 'accept-encoding': 'gzip' },
        monitoringOrigin,
      );
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.equal(response.body.toString(), original);
    }

    assert.deepEqual(compressionWarnings, []);
  } finally {
    await new Promise((resolve) => monitoringServer.close(resolve));
    await rm(monitoringRoot, { recursive: true, force: true });
  }
});

test('serves the uncompressed response when compression failure reporting fails', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const fallbackRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-monitor-failure-'));
  await writeFile(join(fallbackRoot, 'index.html'), original);
  const fallbackServer = createCompressionTestServer({
    root: fallbackRoot,
    reportCompressionFailure: async () => {
      throw new Error('simulated monitoring failure');
    },
    compress: async () => {
      throw new Error('simulated compression failure');
    },
  });
  await new Promise((resolve, reject) => {
    fallbackServer.once('error', reject);
    fallbackServer.listen(0, '127.0.0.1', resolve);
  });

  try {
    const response = await getResponse(
      '/',
      { 'accept-encoding': 'gzip' },
      `http://127.0.0.1:${fallbackServer.address().port}`,
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers['content-encoding'], undefined);
    assert.equal(response.body.toString(), original);
  } finally {
    await new Promise((resolve) => fallbackServer.close(resolve));
    await rm(fallbackRoot, { recursive: true, force: true });
  }
});

test('retries a failed compression and caches only the successful response', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const retryRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-retry-'));
  await writeFile(join(retryRoot, 'index.html'), original);
  let compressionAttempts = 0;

  const retryServer = createCompressionTestServer({
    root: retryRoot,
    basePath: '/',
    compress: async (body, encoding) => {
      assert.equal(encoding, 'gzip');
      compressionAttempts += 1;
      if (compressionAttempts === 1) {
        throw new Error('simulated temporary compression failure');
      }
      return gzipSync(body);
    },
  });
  await new Promise((resolve, reject) => {
    retryServer.once('error', reject);
    retryServer.listen(0, '127.0.0.1', resolve);
  });
  const retryOrigin = `http://127.0.0.1:${retryServer.address().port}`;

  try {
    const failedAttempt = await getResponse(
      '/',
      { 'accept-encoding': 'gzip' },
      retryOrigin,
    );
    assert.equal(failedAttempt.status, 200);
    assert.equal(failedAttempt.headers['content-encoding'], undefined);
    assert.equal(failedAttempt.headers['content-length'], String(Buffer.byteLength(original)));
    assert.equal(failedAttempt.body.toString(), original);

    const successfulRetry = await getResponse(
      '/',
      { 'accept-encoding': 'gzip' },
      retryOrigin,
    );
    assert.equal(successfulRetry.status, 200);
    assert.equal(successfulRetry.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(successfulRetry.body).toString(), original);
    assert.equal(compressionAttempts, 2);

    const cachedSuccess = await getResponse(
      '/',
      { 'accept-encoding': 'gzip' },
      retryOrigin,
    );
    assert.equal(cachedSuccess.headers['content-encoding'], 'gzip');
    assert.deepEqual(cachedSuccess.body, successfulRetry.body);
    assert.equal(compressionAttempts, 2);
  } finally {
    await new Promise((resolve) => retryServer.close(resolve));
    await rm(retryRoot, { recursive: true, force: true });
  }
});

test('shares an in-flight compression and retries after the shared attempt fails', async () => {
  const original = `<main>${'CupCal tournament calendar '.repeat(100)}</main>`;
  const concurrentRoot = await mkdtemp(join(tmpdir(), 'cupcal-static-concurrent-'));
  await writeFile(join(concurrentRoot, 'index.html'), original);
  let compressionAttempts = 0;
  let rejectFirstCompression;
  let signalFirstCompressionStarted;
  const firstCompressionStarted = new Promise((resolve) => {
    signalFirstCompressionStarted = resolve;
  });

  const concurrentServer = createCompressionTestServer({
    root: concurrentRoot,
    basePath: '/',
    compress: async (body, encoding) => {
      assert.equal(encoding, 'gzip');
      compressionAttempts += 1;
      if (compressionAttempts === 1) {
        signalFirstCompressionStarted();
        return new Promise((resolve, reject) => {
          rejectFirstCompression = reject;
        });
      }
      return gzipSync(body);
    },
  });
  await new Promise((resolve, reject) => {
    concurrentServer.once('error', reject);
    concurrentServer.listen(0, '127.0.0.1', resolve);
  });
  const concurrentOrigin = `http://127.0.0.1:${concurrentServer.address().port}`;

  try {
    const concurrentResponses = Promise.all(
      Array.from({ length: 3 }, () =>
        getResponse(
          '/',
          { 'accept-encoding': 'gzip' },
          concurrentOrigin,
        ),
      ),
    );
    await firstCompressionStarted;
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(compressionAttempts, 1);

    rejectFirstCompression(new Error('simulated temporary compression failure'));
    const failedResponses = await concurrentResponses;
    for (const response of failedResponses) {
      assert.equal(response.status, 200);
      assert.equal(response.headers['content-encoding'], undefined);
      assert.equal(response.body.toString(), original);
    }
    assert.equal(compressionAttempts, 1);

    const successfulRetry = await getResponse(
      '/',
      { 'accept-encoding': 'gzip' },
      concurrentOrigin,
    );
    assert.equal(successfulRetry.status, 200);
    assert.equal(successfulRetry.headers['content-encoding'], 'gzip');
    assert.equal(gunzipSync(successfulRetry.body).toString(), original);
    assert.equal(compressionAttempts, 2);
  } finally {
    await new Promise((resolve) => concurrentServer.close(resolve));
    await rm(concurrentRoot, { recursive: true, force: true });
  }
});

test('rejects paths that escape the public directory', () => {
  assert.equal(resolvePublicFile('/workspace/public', '/../secret.txt'), null);
  assert.equal(resolvePublicFile('/workspace/public', '/%2e%2e/secret.txt'), null);
});

after(async () => {
  if (server?.listening) {
    await new Promise((resolve) => server.close(resolve));
  }
  if (temporaryRoot) {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
