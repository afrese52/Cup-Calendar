import assert from 'node:assert/strict';

export function assertSeoTopicLinks({ siteOrigin, topicPages, pageAnchorsByPath }) {
  for (const topicPage of topicPages) {
    const targetUrl = new URL(topicPage.path, siteOrigin);
    for (const sourcePath of topicPage.internalLinkSourcePaths) {
      const sourceAnchors = pageAnchorsByPath.get(sourcePath) ?? [];
      const hasInternalLink = sourceAnchors.some(({ href }) => {
        if (!href) return false;
        try {
          const linkedUrl = new URL(href, new URL(sourcePath, siteOrigin));
          return linkedUrl.origin === targetUrl.origin
            && linkedUrl.pathname === targetUrl.pathname;
        } catch {
          return false;
        }
      });
      assert.ok(
        hasInternalLink,
        `Fehlender interner SEO-Link: ${sourcePath} -> ${topicPage.path}.`,
      );
    }
  }
}
