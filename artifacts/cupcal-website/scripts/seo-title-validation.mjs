export const SEO_TITLE_MIN_LENGTH = 50;
export const SEO_TITLE_MAX_LENGTH = 60;

export function assertSeoTitleLength(title, pathname) {
  if (typeof title !== 'string' || title.length === 0) {
    throw new Error(`${pathname} hat keinen Seitentitel.`);
  }
  if (title.length < SEO_TITLE_MIN_LENGTH || title.length > SEO_TITLE_MAX_LENGTH) {
    throw new Error(
      `${pathname} hat einen Seitentitel mit ${title.length} Zeichen; erlaubt sind ` +
      `${SEO_TITLE_MIN_LENGTH} bis ${SEO_TITLE_MAX_LENGTH} Zeichen.`,
    );
  }
}
