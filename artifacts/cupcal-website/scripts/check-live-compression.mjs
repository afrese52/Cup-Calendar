import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';

const providedUrl = process.argv.slice(2).find((argument) => argument !== '--');
const baseUrl = new URL(
  providedUrl ||
    process.env.CUPCAL_LIVE_URL ||
    'https://cupcal.af-software.app',
);

if (!['http:', 'https:'].includes(baseUrl.protocol)) {
  throw new Error(`Unsupported URL protocol: ${baseUrl.protocol}`);
}

const cases = [
  {
    name: 'missing Accept-Encoding',
    acceptEncoding: undefined,
    expectedStatus: 200,
    expectedEncoding: null,
  },
  {
    name: 'Brotli',
    acceptEncoding: 'br',
    expectedStatus: 200,
    expectedEncoding: 'br',
  },
  {
    name: 'Gzip',
    acceptEncoding: 'gzip',
    expectedStatus: 200,
    expectedEncoding: 'gzip',
  },
  {
    name: 'Gzip excluded while Brotli is allowed',
    acceptEncoding: 'gzip;q=0, br;q=1',
    expectedStatus: 200,
    expectedEncoding: 'br',
  },
  {
    name: 'Brotli and Gzip excluded, identity allowed',
    acceptEncoding: 'br;q=0, gzip;q=0, identity;q=1',
    expectedStatus: 200,
    expectedEncoding: null,
  },
  {
    name: 'all encodings excluded',
    acceptEncoding: 'identity;q=0, br;q=0, gzip;q=0',
    expectedStatus: 406,
    expectedEncoding: null,
  },
];

function getResponse(pathname, acceptEncoding, method = 'GET') {
  return new Promise((resolve, reject) => {
    const requestUrl = new URL(pathname, baseUrl);
    const request = (requestUrl.protocol === 'https:' ? httpsRequest : httpRequest)(
      requestUrl,
      {
        method,
        headers: {
          'user-agent': 'CupCal-live-compression-check/1.0',
          ...(acceptEncoding === undefined
            ? {}
            : { 'accept-encoding': acceptEncoding }),
        },
      },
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

function decodeBody(response) {
  const encoding = response.headers['content-encoding']?.toLowerCase();
  if (!encoding) return response.body;
  if (encoding === 'br') return brotliDecompressSync(response.body);
  if (encoding === 'gzip') return gunzipSync(response.body);
  throw new Error(`Unsupported Content-Encoding returned: ${encoding}`);
}

function variesByAcceptEncoding(value) {
  return value
    ?.split(',')
    .some((token) => token.trim().toLowerCase() === 'accept-encoding');
}

for (const testCase of cases) {
  const response = await getResponse('/', testCase.acceptEncoding);
  const actualEncoding = response.headers['content-encoding']?.toLowerCase() || null;

  assert.equal(
    response.status,
    testCase.expectedStatus,
    `${testCase.name}: unexpected HTTP status`,
  );
  assert.equal(
    actualEncoding,
    testCase.expectedEncoding,
    `${testCase.name}: unexpected Content-Encoding`,
  );
  assert.ok(
    variesByAcceptEncoding(response.headers.vary),
    `${testCase.name}: Vary must include Accept-Encoding`,
  );

  const decodedBody = decodeBody(response);
  if (response.status === 200) {
    const html = decodedBody.toString('utf8');
    assert.match(
      response.headers['content-type'] || '',
      /^text\/html\b/i,
      `${testCase.name}: expected an HTML response`,
    );
    assert.match(html, /<title\b[^>]*>[\s\S]*?<\/title>/i);
    assert.match(html, /<\/html>\s*$/i);
  } else {
    assert.equal(decodedBody.toString('utf8'), 'Not Acceptable');
  }

  const headResponse = await getResponse('/', testCase.acceptEncoding, 'HEAD');
  const headEncoding =
    headResponse.headers['content-encoding']?.toLowerCase() || null;
  const contentLength = response.headers['content-length'];
  const headContentLength = headResponse.headers['content-length'];
  assert.equal(
    headResponse.status,
    testCase.expectedStatus,
    `${testCase.name} (HEAD): unexpected HTTP status`,
  );
  assert.equal(
    headEncoding,
    testCase.expectedEncoding,
    `${testCase.name} (HEAD): unexpected Content-Encoding`,
  );
  assert.ok(
    variesByAcceptEncoding(headResponse.headers.vary),
    `${testCase.name} (HEAD): Vary must include Accept-Encoding`,
  );
  for (const [method, length] of [
    ['GET', contentLength],
    ['HEAD', headContentLength],
  ]) {
    assert.ok(
      length === undefined || /^\d+$/.test(length),
      `${testCase.name} (${method}): invalid Content-Length`,
    );
  }
  // The live edge may omit Content-Length for chunked responses and may add
  // bytes to identity HTML, so only compare lengths for stable representations.
  if (response.status === 406) {
    assert.ok(
      headContentLength !== undefined,
      `${testCase.name} (HEAD): expected Content-Length`,
    );
    assert.equal(
      headContentLength,
      String(response.body.length),
      `${testCase.name} (HEAD): Content-Length must match GET body`,
    );
  } else if (actualEncoding !== null && headContentLength !== undefined) {
    assert.equal(
      headContentLength,
      String(response.body.length),
      `${testCase.name} (HEAD): Content-Length must match encoded GET body`,
    );
  }
  assert.equal(
    headResponse.body.length,
    0,
    `${testCase.name} (HEAD): response body must be empty`,
  );

  for (const [method, result, encoding] of [
    ['GET', response, actualEncoding],
    ['HEAD', headResponse, headEncoding],
  ]) {
    console.log(
      JSON.stringify({
        domain: baseUrl.origin,
        request: testCase.name,
        method,
        acceptEncoding: testCase.acceptEncoding ?? '(omitted)',
        status: result.status,
        contentEncoding: encoding ?? '(none)',
        vary: result.headers.vary,
        contentLength: result.headers['content-length'] ?? '(omitted)',
        wireBytes: result.body.length,
        ...(method === 'GET'
          ? {
              decodedBytes: decodedBody.length,
              decodedSha256: createHash('sha256')
                .update(decodedBody)
                .digest('hex'),
            }
          : {}),
        result: 'PASS',
      }),
    );
  }
}
