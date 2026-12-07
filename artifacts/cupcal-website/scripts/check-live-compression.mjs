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
const ONE_YEAR_SECONDS = 31_536_000;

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

function isFingerprintHashedAsset(resource) {
  return resource.kind !== 'html' &&
    /^\/assets\/.+-[\w-]{6,}\.(?:css|m?js|cjs)$/i.test(resource.url.pathname);
}

function assertCacheControl(resource, headers, requestName) {
  const cacheControl = headers['cache-control'];
  assert.ok(
    typeof cacheControl === 'string' && cacheControl.trim(),
    `${resource.name} ${requestName}: Cache-Control header is missing`,
  );
  const directives = new Map(
    cacheControl.split(',').map((directive) => {
      const [name, ...valueParts] = directive.trim().toLowerCase().split('=');
      return [name, valueParts.join('=').replace(/^["']|["']$/g, '')];
    }),
  );

  if (resource.kind === 'html') {
    const mayRevalidate =
      directives.has('no-cache') ||
      directives.has('no-store') ||
      directives.get('s-maxage') === '0' ||
      (directives.get('max-age') === '0' && !directives.has('s-maxage'));
    assert.ok(
      mayRevalidate,
      `${resource.name} ${requestName}: Cache-Control must allow revalidation or force a fresh response (received "${cacheControl}")`,
    );
    return;
  }

  if (!isFingerprintHashedAsset(resource)) return;
  assert.ok(
    !directives.has('no-cache') && !directives.has('no-store'),
    `${resource.name} ${requestName}: Cache-Control must keep fingerprinted assets reusable (received "${cacheControl}")`,
  );
  const maxAge = Number(directives.get('max-age'));
  assert.ok(
    Number.isFinite(maxAge) && maxAge >= ONE_YEAR_SECONDS,
    `${resource.name} ${requestName}: Cache-Control must include max-age of at least ${ONE_YEAR_SECONDS} seconds (received "${cacheControl}")`,
  );
  assert.ok(
    directives.has('immutable'),
    `${resource.name} ${requestName}: Cache-Control must include immutable (received "${cacheControl}")`,
  );
}

function parseTagAttributes(tag) {
  const attributes = new Map();
  const tagBody = tag
    .replace(/^<\s*[a-z][\w:-]*/i, '')
    .replace(/\/?>$/, '');
  const expression = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of tagBody.matchAll(expression)) {
    attributes.set(
      match[1].toLowerCase(),
      match[2] ?? match[3] ?? match[4] ?? '',
    );
  }
  return attributes;
}

function assetKindForUrl(url) {
  const pathname = url.pathname.toLowerCase();
  if (pathname.endsWith('.css')) return 'css';
  if (/\.(?:c|m)?js$/.test(pathname)) return 'javascript';
  return undefined;
}

function tokenizeJavaScript(source) {
  const tokens = [];
  for (let index = 0; index < source.length;) {
    const character = source[index];
    if (/\s/.test(character)) {
      index += 1;
      continue;
    }
    if (source.startsWith('//', index)) {
      const lineEnd = source.indexOf('\n', index + 2);
      index = lineEnd < 0 ? source.length : lineEnd + 1;
      continue;
    }
    if (source.startsWith('/*', index)) {
      const commentEnd = source.indexOf('*/', index + 2);
      index = commentEnd < 0 ? source.length : commentEnd + 2;
      continue;
    }
    if (character === '"' || character === "'") {
      const quote = character;
      let value = '';
      index += 1;
      while (index < source.length && source[index] !== quote) {
        if (source[index] === '\\' && index + 1 < source.length) {
          index += 1;
          value += source[index];
          index += 1;
          continue;
        }
        value += source[index];
        index += 1;
      }
      if (source[index] === quote) index += 1;
      tokens.push({ type: 'string', value });
      continue;
    }
    if (character === '`') {
      let value = '';
      let hasExpression = false;
      index += 1;
      while (index < source.length && source[index] !== '`') {
        if (source[index] === '\\' && index + 1 < source.length) {
          index += 1;
          value += source[index];
          index += 1;
          continue;
        }
        if (source.startsWith('${', index)) hasExpression = true;
        value += source[index];
        index += 1;
      }
      if (source[index] === '`') index += 1;
      tokens.push({ type: hasExpression ? 'template' : 'string', value });
      continue;
    }
    if (/[A-Za-z_$]/.test(character)) {
      const start = index;
      index += 1;
      while (index < source.length && /[\w$]/.test(source[index])) index += 1;
      tokens.push({ type: 'identifier', value: source.slice(start, index) });
      continue;
    }
    tokens.push({ type: 'punctuation', value: character });
    index += 1;
  }
  return tokens;
}

function findJavaScriptModuleSpecifiers(source) {
  const tokens = tokenizeJavaScript(source);
  const specifiers = new Set();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token.type !== 'identifier' ||
      !['import', 'export'].includes(token.value) ||
      tokens[index - 1]?.value === '.'
    ) {
      continue;
    }

    const next = tokens[index + 1];
    if (
      token.value === 'import' &&
      next?.value === '(' &&
      tokens[index + 2]?.type === 'string' &&
      tokens[index + 3]?.value === ')'
    ) {
      specifiers.add(tokens[index + 2].value);
      continue;
    }
    if (token.value === 'import' && next?.type === 'string') {
      specifiers.add(next.value);
      continue;
    }

    for (let cursor = index + 1; cursor < tokens.length; cursor += 1) {
      if (tokens[cursor].value === ';') break;
      if (
        cursor > index + 1 &&
        tokens[cursor].type === 'identifier' &&
        ['import', 'export'].includes(tokens[cursor].value)
      ) {
        break;
      }
      if (
        tokens[cursor].type === 'identifier' &&
        tokens[cursor].value === 'from' &&
        tokens[cursor + 1]?.type === 'string'
      ) {
        specifiers.add(tokens[cursor + 1].value);
        break;
      }
    }
  }
  return [...specifiers];
}

function findCssImportSpecifiers(source) {
  const sourceWithoutComments = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const expression =
    /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)'" \t\r\n;]+))(?:\s*\))?/gi;
  const specifiers = new Set();
  for (const match of sourceWithoutComments.matchAll(expression)) {
    specifiers.add(match[1] ?? match[2] ?? match[3]);
  }
  return [...specifiers];
}

async function discoverPublishedAssets(html) {
  const documentUrl = new URL('/', baseUrl);
  const discovered = new Map();
  const pending = [];

  const addAsset = (rawUrl, referenceUrl, source) => {
    if (!rawUrl || rawUrl.startsWith('#')) return;
    let assetUrl;
    try {
      assetUrl = new URL(rawUrl, referenceUrl);
    } catch {
      return;
    }
    assetUrl.hash = '';
    if (assetUrl.origin !== baseUrl.origin) return;
    const kind = assetKindForUrl(assetUrl);
    if (!kind) return;
    const key = assetUrl.href;
    if (discovered.has(key)) return;
    const resource = {
      name: `${kind === 'css' ? 'CSS' : 'JavaScript'} ${assetUrl.pathname}`,
      url: assetUrl,
      kind,
      contentType: kind === 'css'
        ? /^text\/css\b/i
        : /^(?:text|application)\/(?:javascript|ecmascript)\b/i,
      source,
    };
    discovered.set(key, resource);
    pending.push(resource);
  };

  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = parseTagAttributes(match[0]);
    const rel = new Set((attributes.get('rel') ?? '').toLowerCase().split(/\s+/));
    const as = (attributes.get('as') ?? '').toLowerCase();
    const href = attributes.get('href');
    if (rel.has('stylesheet') || (rel.has('preload') && as === 'style')) {
      addAsset(href, documentUrl, 'HTML link');
    }
    if (
      rel.has('modulepreload') ||
      (rel.has('preload') && ['script', 'worker'].includes(as))
    ) {
      addAsset(href, documentUrl, 'HTML module preload');
    }
  }

  for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const attributes = parseTagAttributes(match[0].slice(0, match[0].indexOf('>') + 1));
    const sourceUrl = attributes.get('src');
    if (sourceUrl) {
      addAsset(sourceUrl, documentUrl, 'HTML script');
    } else if ((attributes.get('type') ?? '').toLowerCase() === 'module') {
      for (const specifier of findJavaScriptModuleSpecifiers(match[1])) {
        addAsset(specifier, documentUrl, 'inline module import');
      }
    }
  }

  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi)) {
    for (const specifier of findCssImportSpecifiers(match[1])) {
      addAsset(specifier, documentUrl, 'inline CSS import');
    }
  }

  for (let index = 0; index < pending.length; index += 1) {
    const resource = pending[index];
    const response = await getResponse(
      resource.url,
      'br;q=0, gzip;q=0, identity;q=1',
    );
    assert.equal(
      response.status,
      200,
      `Asset discovery for ${resource.name}: expected HTTP 200`,
    );
    assert.match(
      response.headers['content-type'] || '',
      resource.contentType,
      `Asset discovery for ${resource.name}: unexpected Content-Type`,
    );
    const body = decodeBody(response);
    assert.ok(body.length > 0, `Asset discovery for ${resource.name}: body is empty`);
    const source = body.toString('utf8');
    const references = resource.kind === 'javascript'
      ? findJavaScriptModuleSpecifiers(source)
      : findCssImportSpecifiers(source);
    for (const specifier of references) {
      addAsset(specifier, resource.url, `${resource.name} import`);
    }
  }

  const assets = [...discovered.values()];
  assert.ok(assets.some((resource) => resource.kind === 'css'),
    'Published HTML does not reference any same-origin CSS asset');
  assert.ok(assets.some((resource) => resource.kind === 'javascript'),
    'Published HTML does not reference any same-origin JavaScript asset');
  return assets;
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
const publishedAssets = await discoverPublishedAssets(discoveryHtml);
const resources = [
  {
    name: 'HTML',
    url: '/',
    kind: 'html',
    contentType: /^text\/html\b/i,
  },
  ...publishedAssets,
];
assert.ok(
  resources.some(isFingerprintHashedAsset),
  'Live HTML does not reference any fingerprint-hashed CSS or JavaScript asset',
);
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
  if (response.status === 200) {
    assertCacheControl(resource, response.headers, testCase.name);
  }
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
  if (headResponse.status === 200) {
    assertCacheControl(resource, headResponse.headers, `${testCase.name} (HEAD)`);
    assert.equal(
      headResponse.headers['cache-control'],
      response.headers['cache-control'],
      `${resource.name} ${testCase.name}: GET and HEAD Cache-Control must match`,
    );
  }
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
        cacheControl: result.headers['cache-control'] ?? '(missing)',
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
