import assert from 'node:assert/strict';

export function assertSocialTitlesMatch(pathname, pageTitle, openGraphTitle, twitterTitle) {
  assert.equal(
    openGraphTitle,
    pageTitle,
    `${pathname} Open-Graph-Titel muss dem Seitentitel entsprechen.`,
  );
  assert.equal(
    twitterTitle,
    pageTitle,
    `${pathname} Twitter-Titel muss dem Seitentitel entsprechen.`,
  );
}
