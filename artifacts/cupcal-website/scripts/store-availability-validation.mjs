import assert from 'node:assert/strict';

function splitAvailabilityClauses(value) {
  return value
    .replace(/(\d)\.(?=\s+[A-ZÄÖÜ])/g, '$1')
    .split(/[.!?;]\s+/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function getPlatformPattern(platform) {
  return platform === 'android'
    ? /\b(?:android(?:-app)?|google\s+play(?:\s+store)?)\b/i
    : /\b(?:ios|(?:apple\s+)?app[\s-]?store)\b/i;
}

function decodeHtmlAttribute(value) {
  return value
    .replaceAll('&amp;', '&')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replace(/&#(?:x([0-9a-f]+)|(\d+));/gi, (_, hexadecimal, decimal) => {
      const codePoint = Number.parseInt(hexadecimal ?? decimal, hexadecimal ? 16 : 10);
      return Number.isFinite(codePoint) && codePoint <= 0x10ffff
        ? String.fromCodePoint(codePoint)
        : _;
    });
}

export function extractTextAttributeSources(html) {
  const sources = [];
  const tags = /<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  const attributes = /\b(alt|title|aria-label)\s*=\s*(["'])(.*?)\2/gi;

  for (const [, tagName, rawAttributes] of html.matchAll(tags)) {
    for (const [, attribute, , rawValue] of rawAttributes.matchAll(attributes)) {
      const value = decodeHtmlAttribute(rawValue.trim());
      if (!value) continue;
      sources.push({
        source: `${attribute} (<${tagName.toLowerCase()}>)`,
        value,
      });
    }
  }

  return sources;
}

export function assertPlatformAvailability(value, platform, available, label) {
  const platformPattern = getPlatformPattern(platform);
  const unavailablePattern =
    /\b(?:noch\s+nicht|nicht)\b.{0,90}\bverfügbar\b|\b(?:geplant|termin\s+offen|termin\s+steht\s+noch\s+nicht\s+fest|noch\s+ausstehend)\b|\btermin\b.{0,35}\bnoch\s+aus\b/i;
  const negatedAvailablePattern =
    /\b(?:noch\s+nicht|nicht)\b.{0,90}(?:\b(?:verfügbar|herunterladen|downloaden|installieren|laden)\b|öffnen)/iu;
  const availablePattern =
    /\b(?:verfügbar|herunterladen|downloaden|installieren|laden)\b|(?:^|[^\p{L}\p{N}_])öffnen(?:$|[^\p{L}\p{N}_])/iu;
  const clauses = splitAvailabilityClauses(value)
    .filter((clause) => platformPattern.test(clause));
  const hasAvailableClaim = clauses.some((clause) =>
    availablePattern.test(clause) && !negatedAvailablePattern.test(clause),
  );
  const hasUnavailableClaim = clauses.some((clause) => unavailablePattern.test(clause));

  if (available) {
    assert.ok(
      hasAvailableClaim,
      `${label} kennzeichnet ${platform} nicht als verfügbar.`,
    );
    assert.ok(
      !hasUnavailableClaim,
      `${label} enthält neben dem bestätigten Store-Link eine gegenteilige ${platform}-Aussage.`,
    );
    return;
  }

  assert.ok(
    !hasAvailableClaim,
    `${label} behauptet ${platform} trotz fehlender bestätigter Store-URL als verfügbar.`,
  );
  assert.ok(
    hasUnavailableClaim,
    `${label} kennzeichnet ${platform} nicht als geplant oder noch nicht verfügbar.`,
  );
}

export function assertPlatformAvailabilityIfMentioned(value, platform, available, label) {
  if (!getPlatformPattern(platform).test(value)) return;
  assertPlatformAvailability(value, platform, available, label);
}

export function assertPlatformAvailabilityInTextSources(sources, platform, available, pagePath) {
  for (const { source, value } of sources) {
    assertPlatformAvailabilityIfMentioned(
      value,
      platform,
      available,
      `${pagePath}: ${source}`,
    );
  }
}
