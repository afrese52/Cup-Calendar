export const SITE_ORIGIN = 'https://cupcal.af-software.app';
export const SEO_DESCRIPTION_MIN_LENGTH = 145;
export const SEO_DESCRIPTION_MAX_LENGTH = 165;
export const HOME_PAGE_TITLE = 'Inoffizieller Fortnite-Turnierkalender für Cups | CupCal';
export const HOME_PAGE_H1 = 'CupCal: der inoffizielle Kalender für Fortnite-Cups und Ligen';
export const HOME_PAGE_DESCRIPTION =
  'Fortnite-Turnierkalender für Cups und Ligen: CupCal bietet Filter und Favoriten. Inoffizielles Fanprojekt mit Beispieldaten, noch ohne Live-Termine.';
export const EPIC_FAN_CONTENT_DISCLAIMER =
  'Portions of the materials used are trademarks and/or copyrighted works of Epic Games, Inc. All rights reserved by Epic. This material is not official and is not endorsed by Epic.';
export const ANDROID_RELEASE_DATE = '30. Dezember 2026';
export const ANDROID_RELEASE_DATE_COMPACT = '30.12.2026';
export const ANDROID_PLANNED_STATUS = {
  short: `Android geplant ab ${ANDROID_RELEASE_DATE}`,
  panel: `Android · geplant ab ${ANDROID_RELEASE_DATE}`,
  search: `Android geplant am ${ANDROID_RELEASE_DATE_COMPACT}`,
  homepage:
    `CupCal ist noch nicht im Google Play Store verfügbar. Die Android-Veröffentlichung ist für den ${ANDROID_RELEASE_DATE} geplant.`,
  topic:
    `Die Android-App ist noch nicht im Google Play Store verfügbar; der Start ist für den ${ANDROID_RELEASE_DATE} geplant. Der offizielle Download-Link wird nach Freigabe ergänzt.`,
} as const;

// Erst nach Betreiberfreigabe mit offiziellen CupCal-Store-Seiten befüllen.
export interface ConfirmedStoreLinks {
  android: string | null;
  ios: string | null;
}

export const confirmedStoreLinks: ConfirmedStoreLinks = {
  android: null,
  ios: null,
};

export function getOfficialStoreUrl(url: string | null, platform: 'android' | 'ios') {
  if (!url) return null;

  const parsedUrl = new URL(url);
  const isOfficialListing = platform === 'android'
    ? parsedUrl.protocol === 'https:'
      && parsedUrl.hostname === 'play.google.com'
      && parsedUrl.pathname === '/store/apps/details'
      && parsedUrl.searchParams.get('id') === 'de.cup.calendar'
    : parsedUrl.protocol === 'https:'
      && parsedUrl.hostname === 'apps.apple.com'
      && /(?:\/[a-z]{2}(?:-[a-z]{2})?)?\/app\/cupcal(?:-[^/]+)?\/id\d+\/?$/i.test(parsedUrl.pathname);

  if (!isOfficialListing) {
    throw new Error(`Die bestätigte ${platform}-Store-URL ist keine gültige offizielle CupCal-Store-Seite.`);
  }

  return parsedUrl.href;
}

function getStoreStatus(links: ConfirmedStoreLinks) {
  return {
    android: links.android
      ? 'Android bei Google Play verfügbar'
      : ANDROID_PLANNED_STATUS.search,
    ios: links.ios
      ? 'iOS im App Store verfügbar'
      : 'iOS noch nicht verfügbar',
    count: Number(Boolean(links.android)) + Number(Boolean(links.ios)),
  };
}

function getDownloadEnding(availablePlatforms: number) {
  if (availablePlatforms === 2) {
    return 'Beide bestätigten Links führen direkt zum Download.';
  }
  if (availablePlatforms === 1) {
    return 'Der bestätigte Download-Link führt zum offiziellen Store.';
  }
  return 'Offizielle App-Downloads folgen nach Freigabe.';
}

export function createStoreSearchMetadata(links: ConfirmedStoreLinks) {
  const status = getStoreStatus(links);
  const statusText = `${status.android}; ${status.ios}.`;

  return {
    homePageDescription: HOME_PAGE_DESCRIPTION,
    calendarAppDescription:
      `Cups, Ligen und Trainingsrunden in CupCal. ${statusText} ${getDownloadEnding(status.count)}`,
  };
}

export function createSoftwareApplicationSchema(
  links: ConfirmedStoreLinks,
  description: string,
  siteOrigin = SITE_ORIGIN,
) {
  const platformOffers = [
    { platform: 'android', name: 'CupCal für Android' },
    { platform: 'ios', name: 'CupCal für iOS' },
  ] as const;

  return {
    '@type': 'SoftwareApplication',
    '@id': `${siteOrigin}/#cupcal-app`,
    name: 'CupCal',
    description,
    applicationCategory: 'UtilitiesApplication',
    operatingSystem: ['Android', 'iOS'],
    offers: platformOffers.map(({ platform, name }) => {
      const url = links[platform];
      return {
        '@type': 'Offer',
        name,
        availability: url ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
        ...(url ? { url } : {}),
      };
    }),
  };
}

const storeSearchMetadata = createStoreSearchMetadata(confirmedStoreLinks);
export const homePageDescription = storeSearchMetadata.homePageDescription;

export interface SeoPageSection {
  heading: string;
  paragraphs?: string[];
  steps?: string[];
  bullets?: string[];
}

export interface SeoTopicPage {
  slug: string;
  path: string;
  internalLinkSourcePaths: string[];
  title: string;
  description: string;
  eyebrow: string;
  h1: string;
  intro: string;
  cardDescription: string;
  sections: SeoPageSection[];
}

export const seoTopicPages: SeoTopicPage[] = [
  {
    slug: 'turnierkalender-app',
    path: '/turnierkalender-app/',
    internalLinkSourcePaths: ['/'],
    title: 'Turnierkalender-App: Termine im Blick behalten | CupCal',
    description: storeSearchMetadata.calendarAppDescription,
    eyebrow: 'Kalender-App',
    h1: 'Turnierkalender-App für Cups, Ligen und Events',
    intro:
      'CupCal bündelt Wettkampftermine in einer mobilen Kalenderansicht. Der Monat gibt den Überblick; die Agenda darunter zeigt, was am ausgewählten Tag ansteht.',
    cardDescription:
      'Monatsansicht, Tagesagenda und Veranstaltungskategorien in einer mobilen Kalenderansicht.',
    sections: [
      {
        heading: 'Monatsübersicht und Tagesagenda',
        paragraphs: [
          'Im Monatskalender erkennst du Tage mit Terminen und wählst einen davon aus. Unter dem Kalender werden die Veranstaltungen dieses markierten Tages als Liste angezeigt.',
          'So kannst du erst den Zeitraum überblicken und danach die Startzeiten und Details der einzelnen Termine prüfen.',
        ],
      },
      {
        heading: 'Wettbewerbe unterscheiden und filtern',
        paragraphs: [
          'CupCal ordnet Veranstaltungen nach Kategorien wie Turnier, Liga, Qualifikation und Trainingsrunde. Die Farblegende hilft, diese Arten im Kalender auseinanderzuhalten.',
          'Mit dem Filter kannst du die angezeigten Termine auf die für dich relevanten Kategorien eingrenzen.',
        ],
      },
      {
        heading: 'Verfügbarkeit der App',
        paragraphs: [
          confirmedStoreLinks.android
            ? 'Die Android-App ist jetzt im offiziellen Google Play Store verfügbar.'
            : ANDROID_PLANNED_STATUS.topic,
          confirmedStoreLinks.ios
            ? 'Die iOS-App ist jetzt im offiziellen App Store verfügbar.'
            : 'Die iOS-App ist noch nicht im App Store verfügbar; ein Veröffentlichungstermin steht noch nicht fest.',
        ],
      },
    ],
  },
  {
    slug: 'turniertermine-organisieren',
    path: '/turniertermine-organisieren/',
    internalLinkSourcePaths: ['/', '/turnierkalender-app/'],
    title: 'Turniertermine finden und filtern | CupCal Kalender',
    description:
      'Finde Turniertermine schneller: Filtere nach Eventtyp, prüfe die Tagesagenda und speichere Termine nach der Anmeldung in deiner Merkliste für später.',
    eyebrow: 'Termine organisieren',
    h1: 'Turniertermine finden, filtern und merken',
    intro:
      'Wenn mehrere Wettbewerbe im Kalender stehen, hilft ein fester Ablauf: erst den Zeitraum wählen, dann passende Kategorien filtern und wichtige Termine speichern.',
    cardDescription:
      'Ein kurzer Ablauf zum Filtern, Prüfen und Speichern kommender Wettkampftermine.',
    sections: [
      {
        heading: 'So findest du den passenden Termin',
        steps: [
          'Wähle im Kalender einen Tag aus. Die Tagesagenda darunter zeigt die dazugehörigen Termine.',
          'Öffne den Filter und begrenze die Liste auf Kategorien wie Turnier, Liga oder Qualifikation.',
          'Öffne einen Termin, um die Veranstaltungsdetails und die Startzeit zu prüfen.',
        ],
      },
      {
        heading: 'Wichtige Termine in der Merkliste behalten',
        paragraphs: [
          'Angemeldete Benutzer können einen Termin als Favorit speichern. Die gemerkten Termine erscheinen gesammelt in der Agenda, damit du sie später wiederfindest.',
          'Gespeicherte Termine bleiben laut CupCal auch ohne Internetverbindung auf dem Gerät verfügbar.',
        ],
      },
      {
        heading: 'Ist für Favoriten ein Konto nötig?',
        paragraphs: [
          'Ja. Das Speichern von Terminen ist an ein angemeldetes Konto gebunden. Kalender und Terminansicht bleiben davon getrennt; die Schaltfläche fordert zur Anmeldung auf, wenn du noch nicht angemeldet bist.',
        ],
      },
    ],
  },
  {
    slug: 'turnierzeiten-zeitzone',
    path: '/turnierzeiten-zeitzone/',
    internalLinkSourcePaths: ['/', '/turnierkalender-app/'],
    title: 'Turnierzeiten in deiner Zeitzone | CupCal Kalender',
    description:
      'CupCal zeigt Turniertermine in der eingestellten Gerätezeit. Datum und Startzeit erscheinen in deiner lokalen Kalenderansicht, ganz ohne Umrechnung von Hand.',
    eyebrow: 'Zeitangaben',
    h1: 'Turnierzeiten in deiner Gerätezeitzone',
    intro:
      'Ein Zeitplan ist nur hilfreich, wenn die Startzeit zu deinem Ort passt. CupCal formatiert die Termine nach der auf deinem Gerät eingestellten Zeitzone.',
    cardDescription:
      'Erfahre, wie CupCal Startzeiten anhand der Gerätezeitzone darstellt.',
    sections: [
      {
        heading: 'Wie CupCal Zeitangaben anzeigt',
        paragraphs: [
          'Datum und Uhrzeit eines Termins werden in der lokalen Zeit des Geräts dargestellt. Die Kalenderansicht benennt zusätzlich die verwendete Gerätezeitzone und den aktuellen UTC-Versatz.',
          'Dadurch musst du eine angezeigte Startzeit nicht selbst von einer anderen Zeitzone umrechnen.',
        ],
      },
      {
        heading: 'Was bei Reisen und Zeitumstellungen wichtig ist',
        paragraphs: [
          'Wenn sich die Zeitzone deines Geräts ändert, richtet sich die Anzeige nach der neuen Geräteeinstellung. Prüfe bei Reisen deshalb, ob Datum und Uhrzeit auf deinem Gerät automatisch aktualisiert werden.',
          'Der UTC-Versatz kann sich durch Sommer- und Winterzeit ändern. Entscheidend für die Anzeige ist die Zeitzone, die dein Betriebssystem aktuell meldet.',
        ],
      },
      {
        heading: 'Bei offiziellen Zeitplänen gegenprüfen',
        paragraphs: [
          'Veranstaltungspläne können aktualisiert werden. Wenn ein Termin kurzfristig verschoben wird, prüfe die aktuelle Ankündigung des Veranstalters und vergleiche sie mit dem Eintrag in CupCal.',
        ],
      },
    ],
  },
];

export function normalizeWebsitePath(pathname: string): string {
  const withLeadingSlash = pathname.startsWith('/') ? pathname : `/${pathname}`;
  if (withLeadingSlash === '/') return '/';
  return `${withLeadingSlash.replace(/\/+$/, '')}/`;
}
