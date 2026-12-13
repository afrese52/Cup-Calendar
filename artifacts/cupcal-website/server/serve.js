import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const brotliAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const publicRoot = resolve(fileURLToPath(new URL('../dist/public/', import.meta.url)));
const MINIMUM_COMPRESS_BYTES = 512;
const NOT_ACCEPTABLE_BODY = 'Not Acceptable';
const NOT_FOUND_BODY = 'Not Found';
const COMPRESSION_WARNING_THRESHOLD = 5;
const COMPRESSION_WARNING_WINDOW_MS = 60_000;
const bodyCache = new Map();
const pendingBodyCache = new Map();

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
  '.xml': 'application/xml; charset=utf-8',
};

const COMPRESSIBLE_TYPES = new Set([
  'application/json',
  'application/manifest+json',
  'application/xml',
  'image/svg+xml',
  'text/css',
  'text/html',
  'text/javascript',
  'text/plain',
]);

function writeCompressionFailureEvent(event) {
  console.error(JSON.stringify(event));
}

function writeCompressionWarningEvent(event) {
  console.warn(JSON.stringify(event));
}

function createCompressionWarningEvent({
  failureCount = COMPRESSION_WARNING_THRESHOLD,
  test = false,
} = {}) {
  return {
    event: 'cupcal.static_compression.warning',
    version: 1,
    failureCount,
    threshold: COMPRESSION_WARNING_THRESHOLD,
    windowSeconds: COMPRESSION_WARNING_WINDOW_MS / 1000,
    ...(test ? { test: true } : {}),
  };
}

function safelyReportCompressionWarning(report, event) {
  try {
    const reportingResult = report(event);
    if (reportingResult && typeof reportingResult.then === 'function') {
      void Promise.resolve(reportingResult).catch(() => {});
    }
  } catch {
    // Monitoring must never interrupt the uncompressed response fallback.
  }
}

function parseAcceptEncoding(header = '') {
  const encodings = new Map();

  for (const item of header.split(',')) {
    const [namePart, ...parameters] = item.trim().toLowerCase().split(';');
    if (!namePart) continue;
    const qualityParameter = parameters.find((parameter) =>
      parameter.trim().startsWith('q='),
    );
    const quality = qualityParameter
      ? Number(qualityParameter.trim().slice(2))
      : 1;
    encodings.set(
      namePart,
      Number.isFinite(quality) && quality >= 0 && quality <= 1 ? quality : 0,
    );
  }

  return encodings;
}

export function chooseContentEncoding(header) {
  const encodings = parseAcceptEncoding(header);
  const quality = (name) =>
    encodings.has(name) ? encodings.get(name) : encodings.get('*') || 0;
  const brotliQuality = quality('br');
  const gzipQuality = quality('gzip');

  if (brotliQuality <= 0 && gzipQuality <= 0) return null;
  return brotliQuality >= gzipQuality ? 'br' : 'gzip';
}

function isIdentityAcceptable(header) {
  if (header === undefined) return true;

  const encodings = parseAcceptEncoding(header);
  if (encodings.has('identity')) return encodings.get('identity') > 0;
  if (encodings.has('*')) return encodings.get('*') > 0;
  return true;
}

export function resolvePublicFile(root, pathname) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname).replaceAll('\\', '/');
  } catch {
    return null;
  }

  const resolvedRoot = resolve(root);
  const relativePath = decodedPath.replace(/^\/+/, '') || 'index.html';
  const filePath = resolve(resolvedRoot, relativePath);

  if (filePath !== resolvedRoot && !filePath.startsWith(`${resolvedRoot}${sep}`)) {
    return null;
  }

  return filePath;
}

async function compressRepresentation(original, encoding) {
  if (encoding === 'br') {
    return brotliAsync(original, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    });
  }
  if (encoding === 'gzip') {
    return gzipAsync(original, { level: 6 });
  }
  return original;
}

async function getRepresentation(
  filePath,
  encoding,
  original,
  compress = compressRepresentation,
) {
  const cacheKey = `${filePath}:${encoding || 'identity'}`;
  if (bodyCache.has(cacheKey)) return bodyCache.get(cacheKey);
  if (pendingBodyCache.has(cacheKey)) return pendingBodyCache.get(cacheKey);

  const pendingRepresentation = (async () => {
    const representation = encoding
      ? await compress(original, encoding)
      : original;
    bodyCache.set(cacheKey, representation);
    return representation;
  })();
  pendingBodyCache.set(cacheKey, pendingRepresentation);

  try {
    return await pendingRepresentation;
  } finally {
    if (pendingBodyCache.get(cacheKey) === pendingRepresentation) {
      pendingBodyCache.delete(cacheKey);
    }
  }
}

function cacheControlFor(pathname, isHtml) {
  if (isHtml || pathname === '/index.html' || pathname === '/') {
    return 'no-cache';
  }
  if (/^\/assets\/.+-[\w-]{6,}\./.test(pathname)) {
    return 'public, max-age=31536000, immutable';
  }
  return 'public, max-age=3600';
}

function sendNotFound(response, method) {
  response.writeHead(404, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': Buffer.byteLength(NOT_FOUND_BODY),
  });
  response.end(method === 'HEAD' ? undefined : NOT_FOUND_BODY);
}

export function createStaticServer({
  root = publicRoot,
  basePath = process.env.BASE_PATH || '/',
  compressHtml = false,
  compress = compressRepresentation,
  getCompressedRepresentation,
  getCacheControl = cacheControlFor,
  reportCompressionFailure = writeCompressionFailureEvent,
  reportCompressionWarning = writeCompressionWarningEvent,
  now = Date.now,
  emitCompressionWarningTestOnStart = false,
} = {}) {
  const normalizedBasePath =
    basePath === '/' ? '' : `/${basePath.replace(/^\/+|\/+$/g, '')}`;
  const getRepresentationForRequest =
    getCompressedRepresentation ||
    ((filePath, encoding, original) =>
      getRepresentation(filePath, encoding, original, compress));
  let compressionFailureCount = 0;
  let recentCompressionAttempts = [];
  let recentCompressionFailures = [];
  let compressionWarningActive = false;

  const pruneCompressionWindow = (now) => {
    recentCompressionAttempts = recentCompressionAttempts.filter(
      (timestamp) => now - timestamp < COMPRESSION_WARNING_WINDOW_MS,
    );
    recentCompressionFailures = recentCompressionFailures.filter(
      (timestamp) => now - timestamp < COMPRESSION_WARNING_WINDOW_MS,
    );
  };

  const monitorCompressionFailure = (now) => {
    pruneCompressionWindow(now);
    if (recentCompressionFailures.length === 0) {
      compressionWarningActive = false;
    }

    if (
      recentCompressionFailures.length < COMPRESSION_WARNING_THRESHOLD ||
      compressionWarningActive
    ) {
      return;
    }

    compressionWarningActive = true;
    safelyReportCompressionWarning(
      reportCompressionWarning,
      createCompressionWarningEvent({
        failureCount: recentCompressionFailures.length,
      }),
    );
  };

  const server = createServer(async (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { allow: 'GET, HEAD' });
      response.end('Method Not Allowed');
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url || '/', 'http://localhost').pathname;
    } catch {
      response.writeHead(400);
      response.end('Bad Request');
      return;
    }

    if (
      normalizedBasePath &&
      (pathname === normalizedBasePath ||
        pathname.startsWith(`${normalizedBasePath}/`))
    ) {
      pathname = pathname.slice(normalizedBasePath.length) || '/';
    }

    const requestedPath = pathname === '/' ? '/index.html' : pathname;
    let filePath = resolvePublicFile(root, requestedPath);
    if (!filePath) {
      response.writeHead(403);
      response.end('Forbidden');
      return;
    }

    let original;
    let responseStatus = 200;
    try {
      original = await readFile(filePath);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'EISDIR') {
        console.error('Static file read failed:', error.message);
        response.writeHead(500);
        response.end('Internal Server Error');
        return;
      }

      if (!extname(pathname) && pathname !== '/') {
        const directoryIndex = resolvePublicFile(
          root,
          `${pathname.replace(/\/+$/, '')}/index.html`,
        );
        try {
          original = await readFile(directoryIndex);
          filePath = directoryIndex;
        } catch (indexError) {
          if (indexError.code !== 'ENOENT' && indexError.code !== 'EISDIR') {
            console.error('Static page read failed:', indexError.message);
            response.writeHead(500);
            response.end('Internal Server Error');
            return;
          }
        }
      }

      if (!original) {
        if (extname(pathname) || pathname.startsWith('/assets/')) {
          sendNotFound(response, request.method);
          return;
        }

        filePath = resolvePublicFile(root, '/404.html');
        responseStatus = 404;
        try {
          original = await readFile(filePath);
        } catch {
          sendNotFound(response, request.method);
          return;
        }
      }
    }

    const extension = extname(filePath).toLowerCase();
    const contentType =
      MIME_TYPES[extension] || 'application/octet-stream';
    const baseContentType = contentType.split(';', 1)[0];
    const acceptEncoding = request.headers['accept-encoding'];
    const identityAcceptable = isIdentityAcceptable(acceptEncoding);
    const canCompress =
      (compressHtml || baseContentType !== 'text/html') &&
      COMPRESSIBLE_TYPES.has(baseContentType) &&
      (original.length >= MINIMUM_COMPRESS_BYTES || !identityAcceptable);
    let encoding = canCompress
      ? chooseContentEncoding(acceptEncoding)
      : null;

    if (!encoding && !identityAcceptable) {
      response.writeHead(406, {
        'content-type': 'text/plain; charset=utf-8',
        'content-length': Buffer.byteLength(NOT_ACCEPTABLE_BODY),
        'vary': 'Accept-Encoding',
      });
      response.end(request.method === 'HEAD' ? undefined : NOT_ACCEPTABLE_BODY);
      return;
    }

    let body;
    const compressionRequested = Boolean(encoding);
    const requestedEncoding = encoding;
    let compressionFailed = false;
    try {
      body = encoding
        ? await getRepresentationForRequest(filePath, encoding, original)
        : original;
    } catch {
      compressionFailureCount += 1;
      compressionFailed = true;
      body = original;
      encoding = null;
    }

    if (compressionRequested) {
      const completedAt = now();
      recentCompressionAttempts.push(completedAt);
      if (compressionFailed) recentCompressionFailures.push(completedAt);
      pruneCompressionWindow(completedAt);

      if (compressionFailed) {
        monitorCompressionFailure(completedAt);
        const windowFailureCount = recentCompressionFailures.length;
        try {
          const reportingResult = reportCompressionFailure({
            event: 'cupcal.static_compression.failure',
            version: 1,
            encoding: requestedEncoding,
            failureCount: compressionFailureCount,
            windowFailureCount,
            eligibleResponseCount: recentCompressionAttempts.length,
            fallbackRatePercent:
              (windowFailureCount / recentCompressionAttempts.length) * 100,
            windowSeconds: COMPRESSION_WARNING_WINDOW_MS / 1000,
          });
          if (reportingResult && typeof reportingResult.then === 'function') {
            void Promise.resolve(reportingResult).catch(() => {});
          }
        } catch {
          // Reporting must never interrupt the uncompressed response fallback.
        }
      }
    }

    const headers = {
      'cache-control': getCacheControl(pathname, extension === '.html'),
      'content-length': body.length,
      'content-type': contentType,
      'vary': 'Accept-Encoding',
      'x-content-type-options': 'nosniff',
    };
    if (encoding) headers['content-encoding'] = encoding;

    response.writeHead(responseStatus, headers);
    response.end(request.method === 'HEAD' ? undefined : body);
  });

  if (emitCompressionWarningTestOnStart) {
    server.once('listening', () => {
      safelyReportCompressionWarning(
        reportCompressionWarning,
        createCompressionWarningEvent({ test: true }),
      );
    });
  }

  return server;
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const port = Number(process.env.PORT || 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT: ${process.env.PORT}`);
  }

  const emitCompressionWarningTestOnStart =
    process.env.CUPCAL_EMIT_COMPRESSION_WARNING_TEST_ON_START === '1';
  createStaticServer({ compressHtml: false, emitCompressionWarningTestOnStart }).listen(
    port,
    '0.0.0.0',
    () => {
      console.log(`Serving CupCal website on port ${port}`);
    },
  );
}
