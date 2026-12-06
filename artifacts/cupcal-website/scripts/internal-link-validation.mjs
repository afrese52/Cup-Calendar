import { normalizeWebsitePath } from '../src/content/seo-pages.ts';

export function findBrokenInternalLinks({
  pages,
  knownRoutes,
  siteOrigin,
}) {
  const knownRoutePaths = new Set(knownRoutes.map(normalizeWebsitePath));
  const origin = new URL(siteOrigin).origin;
  const brokenLinks = [];

  for (const { sourcePath, hrefs } of pages) {
    const sourceUrl = new URL(sourcePath, `${origin}/`);

    for (const href of hrefs) {
      let targetUrl;
      try {
        targetUrl = new URL(href, sourceUrl);
      } catch {
        continue;
      }
      if (targetUrl.origin !== origin) continue;

      const targetPath = normalizeWebsitePath(targetUrl.pathname);
      if (!knownRoutePaths.has(targetPath)) {
        brokenLinks.push({ sourcePath, targetPath });
      }
    }
  }

  return brokenLinks;
}

export function assertNoBrokenInternalLinks(options) {
  const brokenLinks = findBrokenInternalLinks(options);
  if (brokenLinks.length === 0) return;

  const details = brokenLinks
    .map(({ sourcePath, targetPath }) => `${sourcePath} -> ${targetPath}`)
    .join('\n');
  throw new Error(`Defekte interne Linkziele gefunden:\n${details}`);
}
