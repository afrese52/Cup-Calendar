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
    expectedHtmlEncodings: [null],
  },
  {
    name: 'Brotli',
    acceptEncoding: 'br',
    expectedStatus: 200,
    expectedEncoding: 'br',
    expectedHtmlEncodings: [null, 'br'],
  },
  {
    name: 'Gzip',
    acceptEncoding: 'gzip',
    expectedStatus: 200,
    expectedEncoding: 'gzip',
    expectedHtmlEncodings: [null, 'gzip'],
  },
  {
    name: 'Gzip excluded while Brotli is allowed',
    acceptEncoding: 'gzip;q=0, br;q=1',
    expectedStatus: 200,
    expectedEncoding: 'br',
    expectedHtmlEncodings: [null, 'br'],
  },
  {
    name: 'Brotli and Gzip excluded, identity allowed',
    acceptEncoding: 'br;q=0, gzip;q=0, identity;q=1',
    expectedStatus: 200,
    expectedEncoding: null,
    expectedHtmlEncodings: [null],
  },
  {
    name: 'all encodings excluded',
    acceptEncoding: 'identity;q=0, br;q=0, gzip;q=0',
    expectedStatus: 406,
    expectedEncoding: null,
    expectedHtmlEncodings: [null],
  },
];

function getResponse(pathname, acceptEncoding, method = 'GET') {
  return new Promise((resolve, reject) => {
    const requestUrl =
      pathname instanceof URL ? pathname : new URL(pathname, baseUrl);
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

function findPublishedAsset(html, expression, extension, label) {
  for (const match of html.matchAll(expression)) {
    let assetUrl;
    try {
      assetUrl = new URL(match[1], new URL('/', baseUrl));
    } catch {
      continue;
    }
    if (
      assetUrl.origin === baseUrl.origin &&
      assetUrl.pathname.startsWith('/assets/') &&
      assetUrl.pathname.toLowerCase().endsWith(extension)
    ) {
      return assetUrl;
    }
  }
  assert.fail(`Published HTML does not reference a same-origin ${label} asset`);
}

const discoveryResponse = await getResponse(
  '/',
  'br;q=0, gzip;q=0, identity;q=1',
);
assert.equal(discoveryResponse.status, 200, 'Asset discovery: expected HTTP 200');
assert.match(
  discoveryResponse.headers['content-type'] || '',
  /^text\/html\b/i,
  'Asset discovery: expected an HTML response',
);
const discoveryHtml = decodeBody(discoveryResponse).toString('utf8');
const stylesheetUrl = findPublishedAsset(
  discoveryHtml,
  /<link\b(?=[^>]*\brel=["']stylesheet["'])[^>]*\bhref=["']([^"']+\.css(?:\?[^"']*)?)["'][^>]*>/gi,
  '.css',
  'CSS',
);
const javascriptUrl = findPublishedAsset(
  discoveryHtml,
  /<script\b[^>]*\bsrc=["']([^"']+\.js(?:\?[^"']*)?)["'][^>]*>/gi,
  '.js',
  'JavaScript',
);
const resources = [
  {
    name: 'HTML',
    url: '/',
    kind: 'html',
    contentType: /^text\/html\b/i,
  },
  {
    name: 'CSS',
    url: stylesheetUrl,
    kind: 'css',
    contentType: /^text\/css\b/i,
  },
  {
    name: 'JavaScript',
    url: javascriptUrl,
    kind: 'javascript',
    contentType: /^(?:text|application)\/(?:javascript|ecmascript)\b/i,
  },
];
const decodedAssetHashes = new Map();
const testRuns = resources.flatMap((resource) =>
  cases.map((testCase) => ({ resource, testCase })),
);

for (const { resource, testCase } of testRuns) {
  const response = await getResponse(resource.url, testCase.acceptEncoding);
  const actualEncoding = response.headers['content-encoding']?.toLowerCase() || null;
  const expectedEncoding = resource.kind === 'html'
    ? testCase.expectedHtmlEncodings
    : testCase.expectedEncoding;

  assert.equal(
    response.status,
    testCase.expectedStatus,
    `${resource.name} ${testCase.name}: unexpected HTTP status`,
  );
  if (Array.isArray(expectedEncoding)) {
    assert.ok(
      expectedEncoding.includes(actualEncoding),
      `${resource.name} ${testCase.name}: unexpected Content-Encoding ${actualEncoding ?? '(none)'}`,
    );
  } else {
    assert.equal(
      actualEncoding,
      expectedEncoding,
      `${resource.name} ${testCase.name}: unexpected Content-Encoding`,
    );
  }
  assert.ok(
    variesByAcceptEncoding(response.headers.vary),
    `${resource.name} ${testCase.name}: Vary must include Accept-Encoding`,
  );

  const decodedBody = decodeBody(response);
  if (response.status === 200) {
    const html = decodedBody.toString('utf8');
    assert.match(
      response.headers['content-type'] || '',
      resource.contentType,
      `${resource.name} ${testCase.name}: unexpected Content-Type`,
    );
    assert.ok(decodedBody.length > 0, `${resource.name} ${testCase.name}: body is empty`);
    if (resource.kind === 'html') {
      assert.match(html, /<title\b[^>]*>[\s\S]*?<\/title>/i);
      assert.match(html, /<\/html>\s*$/i);
      assert.match(
        html,
        /<script\b[^>]*src=["']https:\/\/i\.replit\.com\/script\.js["'][^>]*>/i,
        `${resource.name} ${testCase.name}: Replit analytics tracker is missing`,
      );
    } else {
      const decodedSha256 = createHash('sha256').update(decodedBody).digest('hex');
      const firstHash = decodedAssetHashes.get(resource.name);
      if (firstHash) {
        assert.equal(
          decodedSha256,
          firstHash,
          `${resource.name} ${testCase.name}: decoded asset content changed between encodings`,
        );
      } else {
        decodedAssetHashes.set(resource.name, decodedSha256);
      }
      if (resource.kind === 'css') {
        assert.match(html, /[{][\s\S]*[}]/, `${testCase.name}: decoded CSS has no rules`);
      } else {
        assert.match(
          html,
          /(?:=>|\b(?:function|const|let|var|import|export)\b)/,
          `${testCase.name}: decoded JavaScript has no recognizable code`,
        );
      }
    }
  } else {
    assert.equal(decodedBody.toString('utf8'), 'Not Acceptable');
  }

  const headResponse = await getResponse(resource.url, testCase.acceptEncoding, 'HEAD');
  const headEncoding =
    headResponse.headers['content-encoding']?.toLowerCase() || null;
  const expectedHeadEncoding = resource.kind === 'html'
    ? testCase.expectedHtmlEncodings
    : testCase.expectedEncoding;
  const contentLength = response.headers['content-length'];
  const headContentLength = headResponse.headers['content-length'];
  assert.equal(
    headResponse.status,
    testCase.expectedStatus,
    `${resource.name} ${testCase.name} (HEAD): unexpected HTTP status`,
  );
  if (Array.isArray(expectedHeadEncoding)) {
    assert.ok(
      expectedHeadEncoding.includes(headEncoding),
      `${resource.name} ${testCase.name} (HEAD): unexpected Content-Encoding ${headEncoding ?? '(none)'}`,
    );
  } else {
    assert.equal(
      headEncoding,
      expectedHeadEncoding,
      `${resource.name} ${testCase.name} (HEAD): unexpected Content-Encoding`,
    );
  }
  assert.ok(
    variesByAcceptEncoding(headResponse.headers.vary),
    `${resource.name} ${testCase.name} (HEAD): Vary must include Accept-Encoding`,
  );
  for (const [method, length] of [
    ['GET', contentLength],
    ['HEAD', headContentLength],
  ]) {
    assert.ok(
      length === undefined || /^\d+$/.test(length),
      `${resource.name} ${testCase.name} (${method}): invalid Content-Length`,
    );
  }
  // The live edge may omit Content-Length for chunked responses and may add
  // bytes to identity HTML, so only compare lengths for stable representations.
  if (response.status === 406) {
    assert.ok(
      headContentLength !== undefined,
      `${resource.name} ${testCase.name} (HEAD): expected Content-Length`,
    );
    assert.equal(
      headContentLength,
      String(response.body.length),
      `${resource.name} ${testCase.name} (HEAD): Content-Length must match GET body`,
    );
  } else if (actualEncoding !== null && headContentLength !== undefined) {
    assert.equal(
      headContentLength,
      String(response.body.length),
      `${resource.name} ${testCase.name} (HEAD): Content-Length must match encoded GET body`,
    );
  }
  if (
    resource.kind !== 'html' &&
    response.status === 200 &&
    headContentLength !== undefined
  ) {
    assert.equal(
      headContentLength,
      String(response.body.length),
      `${resource.name} ${testCase.name} (HEAD): Content-Length must match GET body`,
    );
  }
  assert.equal(
    headResponse.body.length,
    0,
    `${resource.name} ${testCase.name} (HEAD): response body must be empty`,
  );

  for (const [method, result, encoding] of [
    ['GET', response, actualEncoding],
    ['HEAD', headResponse, headEncoding],
  ]) {
    console.log(
      JSON.stringify({
        domain: baseUrl.origin,
        resource: resource.name,
        url: resource.url instanceof URL ? resource.url.pathname : resource.url,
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
