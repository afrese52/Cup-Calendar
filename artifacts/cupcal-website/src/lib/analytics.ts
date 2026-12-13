import {
  onCLS,
  onINP,
  onLCP,
  type CLSMetric,
  type INPMetric,
  type LCPMetric,
} from 'web-vitals';
import { normalizeWebsitePath, seoTopicPages } from '../content/seo-pages';

type AnalyticsData = Record<string, string | number | boolean>;

const AVAILABILITY_CTA_PLACEMENT_KEY = 'cupcal:availability-cta-placement';
const TOPIC_ENTRY_ATTRIBUTION_KEY = 'cupcal:topic-entry-attribution';
const TOPIC_ENTRY_ATTRIBUTION_MAX_AGE_MS = 5 * 60 * 1000;
let webVitalsTrackingStarted = false;

export type FieldPerformancePageType = 'home' | 'topic';

type WebVitalsRegistrars = {
  onLCP: typeof onLCP;
  onCLS: typeof onCLS;
  onINP: typeof onINP;
};

const webVitalsRegistrars: WebVitalsRegistrars = { onLCP, onCLS, onINP };

declare global {
  interface Window {
    umami?: {
      track(name: string, data?: AnalyticsData): void;
    };
  }
}

export function trackEvent(name: string, data?: AnalyticsData): void {
  if (typeof window === 'undefined') return;

  try {
    window.umami?.track(name, data);
  } catch {
    // Tracking must never interrupt normal site behavior.
  }
}

export function trackTopicNavigationClick(destination: string, placement: string): void {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(
        TOPIC_ENTRY_ATTRIBUTION_KEY,
        JSON.stringify({ destination, placement, clickedAt: Date.now() }),
      );
    } catch {
      // Analytics storage must never interrupt normal site behavior.
    }
  }

  trackEvent('site_navigation_click', { destination, placement });
}

export function trackTopicPageEntry(destination: string): void {
  if (typeof window === 'undefined') return;

  try {
    const attribution = window.sessionStorage.getItem(TOPIC_ENTRY_ATTRIBUTION_KEY);
    if (!attribution) return;

    window.sessionStorage.removeItem(TOPIC_ENTRY_ATTRIBUTION_KEY);
    const parsed: unknown = JSON.parse(attribution);
    if (
      typeof parsed !== 'object'
      || parsed === null
      || !('destination' in parsed)
      || !('placement' in parsed)
      || !('clickedAt' in parsed)
      || parsed.destination !== destination
      || typeof parsed.placement !== 'string'
      || parsed.placement.trim().length === 0
      || typeof parsed.clickedAt !== 'number'
      || !Number.isFinite(parsed.clickedAt)
      || Date.now() - parsed.clickedAt > TOPIC_ENTRY_ATTRIBUTION_MAX_AGE_MS
      || parsed.clickedAt > Date.now()
    ) {
      return;
    }

    trackEvent('topic_page_entry', {
      destination,
      placement: parsed.placement,
    });
  } catch {
    // Analytics storage must never interrupt normal site behavior.
  }
}

export function trackAvailabilityCtaClick(placement: string): void {
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(AVAILABILITY_CTA_PLACEMENT_KEY, placement);
    } catch {
      // Analytics storage must never interrupt normal site behavior.
    }
  }

  trackEvent('availability_cta_click', {
    placement,
    destination: 'availability_status',
  });
}

export function trackStoreOpenClick(platform: 'android' | 'ios', placement: string): void {
  trackEvent('availability_cta_click', {
    placement,
    destination: 'store',
    platform,
  });
  trackEvent('store_open_click', { platform, placement });
}

export function getAvailabilityCtaPlacement(): string | undefined {
  if (typeof window === 'undefined') return undefined;

  try {
    return window.sessionStorage.getItem(AVAILABILITY_CTA_PLACEMENT_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function getFieldPerformancePageType(
  pathname: string,
  configuredBasePath = import.meta.env.BASE_URL,
): FieldPerformancePageType | undefined {
  const normalizedPath = normalizeWebsitePath(pathname);
  const normalizedBasePath = configuredBasePath.startsWith('/')
    ? normalizeWebsitePath(configuredBasePath)
    : '/';
  const appPath = normalizedBasePath !== '/' && normalizedPath.startsWith(normalizedBasePath)
    ? normalizeWebsitePath(normalizedPath.slice(normalizedBasePath.length - 1))
    : normalizedPath;

  if (appPath === '/') return 'home';
  return seoTopicPages.some((page) => normalizeWebsitePath(page.path) === appPath)
    ? 'topic'
    : undefined;
}

export function startWebVitalsTracking(
  registerers: WebVitalsRegistrars = webVitalsRegistrars,
  pathname?: string,
  configuredBasePath = import.meta.env.BASE_URL,
): void {
  if (typeof window === 'undefined' || webVitalsTrackingStarted) return;
  const pageType = getFieldPerformancePageType(pathname ?? window.location.pathname, configuredBasePath);
  if (!pageType) return;
  webVitalsTrackingStarted = true;

  let latestLCP: { value_ms: number; rating: LCPMetric['rating'] } | undefined;
  let latestCLS: { value: number; rating: CLSMetric['rating'] } | undefined;
  let latestINP: { value_ms: number; rating: INPMetric['rating'] } | undefined;
  let reportedForActivation = false;

  registerers.onLCP((metric) => {
    if (!Number.isFinite(metric.value) || metric.value <= 0) return;

    latestLCP = {
      value_ms: Math.round(metric.value),
      rating: metric.rating,
    };
  });

  registerers.onCLS((metric) => {
    if (!Number.isFinite(metric.value) || metric.value < 0) return;

    latestCLS = {
      value: Math.round((metric.value + Number.EPSILON) * 1000) / 1000,
      rating: metric.rating,
    };
  });

  registerers.onINP((metric) => {
    if (!Number.isFinite(metric.value) || metric.value <= 0) return;

    latestINP = {
      value_ms: Math.round(metric.value),
      rating: metric.rating,
    };
  });

  window.addEventListener('pagehide', () => {
    if (reportedForActivation || (!latestLCP && !latestCLS && !latestINP)) return;
    reportedForActivation = true;
    if (latestLCP) trackEvent('web_vital_lcp', { ...latestLCP, page_type: pageType });
    if (latestCLS) trackEvent('web_vital_cls', { ...latestCLS, page_type: pageType });
    if (latestINP) trackEvent('web_vital_inp', { ...latestINP, page_type: pageType });
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    latestLCP = undefined;
    latestCLS = undefined;
    latestINP = undefined;
    reportedForActivation = false;
  });
}
