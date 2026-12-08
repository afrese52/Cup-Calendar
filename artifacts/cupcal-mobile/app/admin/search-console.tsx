import { Feather } from '@expo/vector-icons';
import {
  useGetSearchConsoleReport,
  useGetSearchConsoleStatus,
  type SearchConsoleReportItem,
} from '@workspace/api-client-react';
import * as Clipboard from 'expo-clipboard';
import { Stack, useRouter } from 'expo-router';
import { getName, registerLocale } from 'i18n-iso-countries/index';
import germanCountryNames from 'i18n-iso-countries/langs/de.json';
import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useColors } from '@/hooks/useColors';
import { buildSearchConsoleCsv, type SearchConsoleCsvPeriods } from '@/services/search-console-csv';
import {
  buildSearchConsoleXlsx,
  SEARCH_CONSOLE_XLSX_MIME_TYPE,
} from '@/services/search-console-xlsx';
import { shareSearchConsoleCsv } from '@/services/share-search-console-csv';
import { shareSearchConsoleXlsx } from '@/services/share-search-console-xlsx';

const DEFAULT_URL = 'https://cupcal.af-software.app/turnierkalender-app/';
const CANONICAL_HISTORY_PAGE_SIZE = 10;

registerLocale(germanCountryNames);

function formatCountryName(countryCode: string) {
  const normalizedCode = countryCode.trim().toUpperCase();
  return getName(normalizedCode, 'de') ?? countryCode;
}

function isCalendarDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateReportPeriods(periods: SearchConsoleCsvPeriods, now = new Date()) {
  const ranges = [
    { start: periods.startDate, end: periods.endDate },
    { start: periods.comparisonStartDate, end: periods.comparisonEndDate },
  ];
  const values = ranges.flatMap(({ start, end }) => [start, end]);

  if (values.some((value) => !value.trim())) {
    return 'Bitte fülle Start- und Enddatum für beide Zeiträume aus.';
  }
  if (!values.every(isCalendarDate)) {
    return 'Bitte gib gültige Kalenderdaten im Format JJJJ-MM-TT ein.';
  }
  if (ranges.some(({ start, end }) => start > end)) {
    return 'In beiden Zeiträumen muss das Startdatum vor oder am Enddatum liegen.';
  }
  const today = now.toISOString().slice(0, 10);
  if (ranges.some(({ end }) => end > today)) {
    return 'Die Zeiträume dürfen nicht in der Zukunft liegen.';
  }
  const maxRangeMs = 16 * 31 * 24 * 60 * 60 * 1000;
  if (ranges.some(({ start, end }) => Date.parse(`${end}T00:00:00.000Z`)
    - Date.parse(`${start}T00:00:00.000Z`) > maxRangeMs)) {
    return 'Jeder Zeitraum darf höchstens 16 Monate umfassen.';
  }
  return null;
}

function formatComparisonMetrics(
  clicks: number | null,
  impressions: number | null,
  ctr: number | null,
  position: number | null,
) {
  if (clicks === null && impressions === null && ctr === null && position === null) {
    return 'Keine Daten';
  }
  return `${clicks ?? '–'} Klicks · ${impressions ?? '–'} Impressionen · CTR ${
    ctr === null ? '–' : `${(ctr * 100).toFixed(1)} %`
  } · Pos. ${position?.toFixed(1) ?? '–'}`;
}

function comparisonPeriodLabel(periods: SearchConsoleCsvPeriods) {
  return `Aktuell (${periods.startDate} bis ${periods.endDate}) · Vergleich (${periods.comparisonStartDate} bis ${periods.comparisonEndDate})`;
}

function formatDate(value: string | null) {
  if (!value) return 'Noch kein Crawl-Zeitpunkt verfügbar';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Berlin',
      }).format(date);
}

function formatHistoryDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Berlin',
      }).format(date);
}

function formatMonitorTimestamp(value: string | null) {
  return value ? formatHistoryDate(value) : 'Noch kein Lauf';
}

function formatTrendDate(value: string) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat('de-DE', {
        dateStyle: 'short',
        timeZone: 'UTC',
      }).format(date);
}

function formatTrendPeriod(startDate: string, endDate: string) {
  const start = formatTrendDate(startDate);
  return startDate === endDate ? start : `${start}–${formatTrendDate(endDate)}`;
}

function defaultDate(daysAgo: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - daysAgo);
  return date.toISOString().slice(0, 10);
}

function formatDevice(device: string) {
  switch (device) {
    case 'DESKTOP': return 'Computer';
    case 'MOBILE': return 'Mobilgerät';
    case 'TABLET': return 'Tablet';
    default: return device;
  }
}

function queryAccessibilityLabel(query: string) {
  return `Suchbegriff: \u2068${query}\u2069`;
}

function queryPageAccessibilityLabel(pageUrl: string) {
  return `Seite: \u2068${pageUrl}\u2069`;
}

const PAGE_FETCH_STATE_LABELS: Record<string, string> = {
  SUCCESSFUL: 'Abruf erfolgreich',
  SOFT_404: 'Seite scheint nicht vorhanden zu sein (Soft-404)',
  BLOCKED_ROBOTS_TXT: 'Durch robots.txt blockiert',
  NOT_FOUND: 'Seite nicht gefunden',
  ACCESS_DENIED: 'Zugriff verweigert',
  SERVER_ERROR: 'Serverfehler beim Abruf',
  REDIRECT_ERROR: 'Weiterleitungsfehler',
  BLOCKED_4XX: 'Durch einen 4xx-Fehler blockiert',
  INTERNAL_CRAWL_ERROR: 'Interner Google-Crawlfehler',
};

type PageFetchOutcome = 'successful' | 'blocked' | 'failed';

const PAGE_FETCH_OUTCOME_LABELS: Record<PageFetchOutcome, string> = {
  successful: 'Erfolgreich',
  blocked: 'Blockiert',
  failed: 'Fehlgeschlagen',
};

function getPageFetchOutcome(
  pageFetchState: string | null,
  robotsTxtState: string | null,
): PageFetchOutcome | null {
  if (pageFetchState === 'SUCCESSFUL') return 'successful';
  if (
    pageFetchState === 'BLOCKED_ROBOTS_TXT'
    || pageFetchState === 'BLOCKED_4XX'
    || pageFetchState === 'ACCESS_DENIED'
    || robotsTxtState === 'DISALLOWED'
  ) {
    return 'blocked';
  }
  return pageFetchState && PAGE_FETCH_STATE_LABELS[pageFetchState] ? 'failed' : null;
}

function PageFetchStatus({
  pageFetchState,
  robotsTxtState,
  colors,
}: {
  pageFetchState: string | null;
  robotsTxtState: string | null;
  colors: ReturnType<typeof useColors>;
}) {
  const outcome = getPageFetchOutcome(pageFetchState, robotsTxtState);
  if (!outcome) return null;
  const statusColor = outcome === 'successful'
    ? colors.success
    : outcome === 'blocked'
      ? colors.warning
      : colors.destructive;
  const outcomeLabel = PAGE_FETCH_OUTCOME_LABELS[outcome];

  return (
    <View style={[styles.fetchStatus, { borderColor: statusColor }]}>
      <Feather
        name={outcome === 'successful' ? 'check-circle' : outcome === 'blocked' ? 'slash' : 'alert-triangle'}
        size={13}
        color={statusColor}
      />
      <Text
        testID="search-console-fetch-status"
        accessibilityRole="text"
        accessibilityLabel={`Google-Abrufstatus: ${outcomeLabel}`}
        style={[styles.fetchStatusText, { color: statusColor }]}
      >
        {outcomeLabel}
      </Text>
    </View>
  );
}

const ROBOTS_TXT_STATE_LABELS: Record<string, string> = {
  ALLOWED: 'Abruf durch robots.txt erlaubt',
  DISALLOWED: 'Durch robots.txt nicht erlaubt',
  ROBOTS_TXT_STATE_UNSPECIFIED: 'Google meldet keinen Robotsstatus',
};

const INDEXING_STATE_LABELS: Record<string, string> = {
  INDEXING_ALLOWED: 'Indexierung erlaubt',
  BLOCKED_BY_META_TAG: 'Durch noindex-Meta-Angabe blockiert',
  BLOCKED_BY_HTTP_HEADER: 'Durch noindex-HTTP-Header blockiert',
  BLOCKED_BY_ROBOTS_TXT: 'Durch robots.txt blockiert',
  INDEXING_STATE_UNSPECIFIED: 'Google meldet keinen Indexierungsstatus',
};

function formatInspectionState(value: string | null, labels: Record<string, string>) {
  const normalizedValue = value?.trim();
  if (!normalizedValue) return 'Nicht verfügbar (Google hat keinen Wert geliefert)';
  return labels[normalizedValue] ?? normalizedValue
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/\b\w/g, (character) => character.toLocaleUpperCase('de-DE'));
}

type CanonicalComparisonState = 'match' | 'different' | 'unavailable';

function compareCanonicals(userCanonical: string | null, googleCanonical: string | null) {
  const website = userCanonical?.trim() || null;
  const google = googleCanonical?.trim() || null;
  const state: CanonicalComparisonState = !website || !google
    ? 'unavailable'
    : website === google
      ? 'match'
      : 'different';
  return { state, website, google };
}

function CanonicalComparison({
  userCanonical,
  googleCanonical,
  history,
  colors,
}: {
  userCanonical: string | null;
  googleCanonical: string | null;
  history: SearchConsoleReportItem['indexing']['canonicalHistory'];
  colors: ReturnType<typeof useColors>;
}) {
  const [historyExpanded, setHistoryExpanded] = useState(false);
  const [visibleHistoryCount, setVisibleHistoryCount] = useState(CANONICAL_HISTORY_PAGE_SIZE);
  const [copyConfirmation, setCopyConfirmation] = useState<{
    message: string;
    revision: number;
  } | null>(null);
  const copyConfirmationRevisionRef = useRef(0);
  const comparison = compareCanonicals(userCanonical, googleCanonical);
  const copyCanonical = async (value: string | null, label: string) => {
    if (!value) return;
    try {
      await Clipboard.setStringAsync(value);
      if (Platform.OS === 'android') {
        copyConfirmationRevisionRef.current += 1;
        setCopyConfirmation({
          message: `${label} kopiert.`,
          revision: copyConfirmationRevisionRef.current,
        });
      }
    } catch {
      setCopyConfirmation(null);
      Alert.alert('Kopieren fehlgeschlagen', `${label} konnte nicht in die Zwischenablage kopiert werden.`);
    }
  };
  useEffect(() => {
    if (!copyConfirmation) return undefined;
    const timeout = setTimeout(() => setCopyConfirmation(null), 2_500);
    return () => clearTimeout(timeout);
  }, [copyConfirmation]);
  const statusColor = comparison.state === 'match'
    ? colors.success
    : comparison.state === 'different'
      ? colors.warning
      : colors.mutedForeground;
  const statusText = comparison.state === 'match'
    ? 'Canonical-Adressen stimmen überein'
    : comparison.state === 'different'
      ? 'Abweichung: Google verwendet eine andere Canonical-Adresse'
      : `Vergleich nicht möglich: ${
          [
            !comparison.website ? 'Website-Canonical' : null,
            !comparison.google ? 'Google-Canonical' : null,
          ].filter(Boolean).join(' und ')
        } ${!comparison.website && !comparison.google ? 'fehlen' : 'fehlt'}`;

  return (
    <View style={[styles.canonicalPanel, { backgroundColor: colors.input, borderColor: colors.border }]}>
      <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>CANONICAL-ADRESSEN</Text>
      <Text style={[styles.canonicalLabel, { color: colors.mutedForeground }]}>Website-Canonical</Text>
      <Text
        testID="website-canonical-value"
        selectable
        accessibilityRole="text"
        accessibilityLabel={`Website-Canonical: ${comparison.website ? `\u2068${comparison.website}\u2069` : 'Nicht verfügbar'}`}
        style={[styles.canonicalUrl, { color: colors.foreground, writingDirection: 'auto' }]}
      >
        {comparison.website ?? 'Nicht verfügbar'}
      </Text>
      <Pressable
        testID="website-canonical-copy"
        accessibilityRole="button"
        accessibilityLabel="Website-Canonical kopieren"
        accessibilityState={{ disabled: !comparison.website }}
        disabled={!comparison.website}
        onPress={() => copyCanonical(comparison.website, 'Website-Canonical')}
        style={({ pressed }) => [
          styles.canonicalCopyButton,
          { borderColor: colors.border, backgroundColor: colors.card },
          pressed && styles.pressed,
          !comparison.website && styles.disabled,
        ]}
      >
        <Feather name="copy" size={14} color={colors.foreground} />
        <Text style={[styles.canonicalCopyText, { color: colors.foreground }]}>Kopieren</Text>
      </Pressable>
      <Text style={[styles.canonicalLabel, styles.googleCanonicalLabel, { color: colors.mutedForeground }]}>
        Google-Canonical
      </Text>
      <Text
        testID="google-canonical-value"
        selectable
        accessibilityRole="text"
        accessibilityLabel={`Google-Canonical: ${comparison.google ? `\u2068${comparison.google}\u2069` : 'Nicht verfügbar'}`}
        style={[styles.canonicalUrl, { color: colors.foreground, writingDirection: 'auto' }]}
      >
        {comparison.google ?? 'Nicht verfügbar'}
      </Text>
      <Pressable
        testID="google-canonical-copy"
        accessibilityRole="button"
        accessibilityLabel="Google-Canonical kopieren"
        accessibilityState={{ disabled: !comparison.google }}
        disabled={!comparison.google}
        onPress={() => copyCanonical(comparison.google, 'Google-Canonical')}
        style={({ pressed }) => [
          styles.canonicalCopyButton,
          { borderColor: colors.border, backgroundColor: colors.card },
          pressed && styles.pressed,
          !comparison.google && styles.disabled,
        ]}
      >
        <Feather name="copy" size={14} color={colors.foreground} />
        <Text style={[styles.canonicalCopyText, { color: colors.foreground }]}>Kopieren</Text>
      </Pressable>
      {Platform.OS === 'android' && copyConfirmation ? (
        <Text
          key={copyConfirmation.revision}
          accessible
          accessibilityRole="text"
          accessibilityLiveRegion="polite"
          testID="canonical-copy-status"
          style={[styles.canonicalCopyConfirmation, { color: colors.success }]}
        >
          {copyConfirmation.message}
        </Text>
      ) : null}
      <View style={[styles.canonicalStatus, { borderColor: statusColor }]}>
        <Feather
          name={comparison.state === 'match' ? 'check-circle' : comparison.state === 'different' ? 'alert-triangle' : 'info'}
          size={15}
          color={statusColor}
        />
        <Text
          testID="canonical-comparison-status"
          accessibilityRole="text"
          accessibilityLabel={`Vergleichsstatus: ${statusText}`}
          style={[styles.canonicalStatusText, { color: statusColor }]}
        >
          {statusText}
        </Text>
      </View>
      {history.firstDetectedAt || history.lastChangedAt ? (
        <View style={styles.canonicalHistory}>
          {history.firstDetectedAt ? (
            <Text style={[styles.canonicalHistoryText, { color: colors.mutedForeground }]}>
              Abweichung erstmals erfasst: {formatHistoryDate(history.firstDetectedAt)}
            </Text>
          ) : null}
          {history.lastChangedAt ? (
            <Text style={[styles.canonicalHistoryText, { color: colors.mutedForeground }]}>
              Canonical-Werte zuletzt geändert: {formatHistoryDate(history.lastChangedAt)}
            </Text>
          ) : null}
        </View>
      ) : null}
      {history.entries.length > 0 ? (
        <View testID="canonical-history">
          <Pressable
            testID="canonical-history-toggle"
            accessibilityRole="button"
            accessibilityLabel={historyExpanded
              ? 'Canonical-Verlauf einklappen'
              : `Canonical-Verlauf anzeigen, ${history.entries.length} gespeicherte Zustände`}
            accessibilityState={{ expanded: historyExpanded }}
            onPress={() => setHistoryExpanded((expanded) => !expanded)}
            style={({ pressed }) => [
              styles.canonicalHistoryToggle,
              { borderColor: colors.border, backgroundColor: colors.card },
              pressed && styles.pressed,
            ]}
          >
            <Text style={[styles.canonicalHistoryToggleText, { color: colors.foreground }]}>
              Gespeicherte Werte ({history.entries.length})
            </Text>
            <Feather
              name={historyExpanded ? 'chevron-up' : 'chevron-down'}
              size={16}
              color={colors.foreground}
            />
          </Pressable>
          {historyExpanded ? (
            <View testID="canonical-history-list" style={styles.canonicalHistoryList}>
              {history.entries.slice(0, visibleHistoryCount).map((entry, index) => {
                const historicalComparison = compareCanonicals(entry.userCanonical, entry.googleCanonical);
                const historicalStatus = historicalComparison.state === 'match'
                  ? 'Übereinstimmend'
                  : historicalComparison.state === 'different'
                    ? 'Abweichend'
                    : 'Unvollständig';
                const historicalStatusColor = historicalComparison.state === 'match'
                  ? colors.success
                  : historicalComparison.state === 'different'
                    ? colors.warning
                    : colors.mutedForeground;

                return (
                  <View
                    key={`${entry.observedAt}-${index}`}
                    testID="canonical-history-entry"
                    style={[styles.canonicalHistoryEntry, { borderColor: colors.border }]}
                  >
                    <Text
                      testID="canonical-history-timestamp"
                      style={[styles.canonicalHistoryTimestamp, { color: colors.mutedForeground }]}
                    >
                      {formatHistoryDate(entry.observedAt)}
                    </Text>
                    <View style={[styles.canonicalHistoryStatus, { borderColor: historicalStatusColor }]}>
                      <Feather
                        name={historicalComparison.state === 'match'
                          ? 'check-circle'
                          : historicalComparison.state === 'different'
                            ? 'alert-triangle'
                            : 'info'}
                        size={14}
                        color={historicalStatusColor}
                      />
                      <Text
                        testID="canonical-history-status"
                        accessibilityRole="text"
                        accessibilityLabel={`Verlaufstatus: ${historicalStatus}`}
                        style={[styles.canonicalHistoryStatusText, { color: historicalStatusColor }]}
                      >
                        {historicalStatus}
                      </Text>
                    </View>
                    <Text style={[styles.canonicalHistoryValueLabel, { color: colors.mutedForeground }]}>
                      Website-Canonical
                    </Text>
                    <Text
                      selectable
                      accessibilityRole="text"
                      accessibilityLabel={`Website-Canonical: ${historicalComparison.website
                        ? `\u2068${historicalComparison.website}\u2069`
                        : 'Nicht verfügbar'}`}
                      style={[styles.canonicalHistoryValue, { color: colors.foreground, writingDirection: 'auto' }]}
                    >
                      {historicalComparison.website ?? 'Nicht verfügbar'}
                    </Text>
                    <Text style={[styles.canonicalHistoryValueLabel, { color: colors.mutedForeground }]}>
                      Google-Canonical
                    </Text>
                    <Text
                      selectable
                      accessibilityRole="text"
                      accessibilityLabel={`Google-Canonical: ${historicalComparison.google
                        ? `\u2068${historicalComparison.google}\u2069`
                        : 'Nicht verfügbar'}`}
                      style={[styles.canonicalHistoryValue, { color: colors.foreground, writingDirection: 'auto' }]}
                    >
                      {historicalComparison.google ?? 'Nicht verfügbar'}
                    </Text>
                  </View>
                );
              })}
              {history.entries.length > visibleHistoryCount ? (
                <Pressable
                  testID="canonical-history-show-more"
                  accessibilityRole="button"
                  onPress={() => setVisibleHistoryCount((count) =>
                    Math.min(count + CANONICAL_HISTORY_PAGE_SIZE, history.entries.length))}
                  style={({ pressed }) => [
                    styles.canonicalHistoryMoreButton,
                    { borderColor: colors.border },
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.canonicalHistoryMoreText, { color: colors.primary }]}>
                    Weitere {Math.min(CANONICAL_HISTORY_PAGE_SIZE, history.entries.length - visibleHistoryCount)} Werte anzeigen
                  </Text>
                </Pressable>
              ) : null}
              <Text style={[styles.canonicalHistoryNote, { color: colors.mutedForeground }]}>
                Chronologisch sortiert, älteste Werte zuerst. Der Verlauf beginnt mit der ersten gespeicherten Abfrage.
              </Text>
            </View>
          ) : null}
        </View>
      ) : (
        <Text testID="canonical-history-empty" style={[styles.canonicalHistoryNote, { color: colors.mutedForeground }]}>
          Noch keine Canonical-Werte gespeichert.
        </Text>
      )}
    </View>
  );
}

export default function SearchConsoleScreen() {
  const colors = useColors();
  const router = useRouter();
  const statusQuery = useGetSearchConsoleStatus({
    query: { retry: false },
  });
  const reportMutation = useGetSearchConsoleReport();
  const status = statusQuery.data;
  const statusLoading = statusQuery.isLoading;
  const results = reportMutation.data?.data ?? [];
  const loading = reportMutation.isPending;
  const [periodError, setPeriodError] = useState<string | null>(null);
  const error = periodError ?? reportMutation.error?.message ?? statusQuery.error?.message ?? null;
  const [urls, setUrls] = useState(DEFAULT_URL);
  const [startDate, setStartDate] = useState(() => defaultDate(28));
  const [endDate, setEndDate] = useState(() => defaultDate(1));
  const [comparisonStartDate, setComparisonStartDate] = useState(() => defaultDate(56));
  const [comparisonEndDate, setComparisonEndDate] = useState(() => defaultDate(29));
  const [loadedPeriods, setLoadedPeriods] = useState<SearchConsoleCsvPeriods | null>(null);
  const [exportingFormat, setExportingFormat] = useState<'csv' | 'xlsx' | null>(null);
  const exporting = exportingFormat !== null;

  const loadReport = async () => {
    if (loading) return;
    const requestPeriods = {
      startDate,
      endDate,
      comparisonStartDate,
      comparisonEndDate,
    };
    const validationError = validateReportPeriods(requestPeriods);
    if (validationError) {
      reportMutation.reset();
      setLoadedPeriods(null);
      setPeriodError(validationError);
      return;
    }
    setPeriodError(null);
    reportMutation.reset();
    setLoadedPeriods(null);
    try {
      await reportMutation.mutateAsync({
        data: {
            urls: urls.split('\n').map((url) => url.trim()).filter(Boolean),
            ...requestPeriods,
        },
      });
      setLoadedPeriods(requestPeriods);
    } catch {
      // React Query exposes the request error to the error notice below.
    }
  };

  const exportReport = async (format: 'csv' | 'xlsx') => {
    const report = reportMutation.data;
    if (!report || !loadedPeriods || exporting) return;

    setExportingFormat(format);
    try {
      if (Platform.OS === 'web') {
        const filename =
          `cupcal-suchbegriffe-${loadedPeriods.startDate}-${loadedPeriods.endDate}.${format}`;
        const contents = format === 'csv'
          ? buildSearchConsoleCsv(report.data, loadedPeriods)
          : buildSearchConsoleXlsx(report.data, loadedPeriods);
        const blob = format === 'csv'
          ? new Blob([contents as string], { type: 'text/csv;charset=utf-8' })
          : new Blob([(contents as Uint8Array).buffer as ArrayBuffer], {
            type: SEARCH_CONSOLE_XLSX_MIME_TYPE,
          });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else if (format === 'csv') {
        await shareSearchConsoleCsv(report.data, loadedPeriods);
      } else {
        await shareSearchConsoleXlsx(report.data, loadedPeriods);
      }
    } catch {
      Alert.alert(
        'Export fehlgeschlagen',
        'Der Export wurde nicht abgeschlossen. Bitte versuche es erneut oder wähle eine andere Teilen-App.',
      );
    } finally {
      setExportingFormat(null);
    }
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <Stack.Screen options={{ title: 'Google-Suchdaten', headerShown: false }} />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Zurück"
          onPress={() => router.back()}
          style={[styles.backButton, { backgroundColor: colors.card, borderColor: colors.border }]}
        >
          <Feather name="arrow-left" size={20} color={colors.foreground} />
        </Pressable>
        <Text style={[styles.eyebrow, { color: colors.primary }]}>CUPCAL · ADMIN</Text>
        <Text style={[styles.heading, { color: colors.foreground }]}>Google-Suchdaten</Text>
        <Text style={[styles.intro, { color: colors.mutedForeground }]}>
          Indexierungsstatus und Suchleistung mit Tages- oder Wochenverlauf direkt aus der Google Search Console. Die Abfrage ist nur lesend.
        </Text>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>PROPERTY</Text>
          <Text style={[styles.property, { color: colors.foreground }]}>{status?.property ?? DEFAULT_URL}</Text>
          {statusLoading ? (
            <View style={styles.statusRow}>
              <ActivityIndicator color={colors.primary} />
              <Text style={[styles.statusText, { color: colors.mutedForeground }]}>Zugriff wird geprüft …</Text>
            </View>
          ) : status?.configured ? (
            <>
              <Text style={[styles.statusText, { color: colors.success }]}>Google-Dienstkonto ist eingerichtet.</Text>
              <Text style={[styles.help, { color: colors.mutedForeground }]}>
                Prüfe, ob {status.serviceAccountEmail} in der Search Console für diese Property freigegeben ist.
              </Text>
            </>
          ) : (
            <Text style={[styles.statusText, { color: colors.warning }]}>
              Google-Dienstkonto und Leseberechtigung für diese Property müssen noch eingerichtet werden. Die Einrichtung ist in der Projektanleitung beschrieben.
            </Text>
          )}
          {status?.canonicalMonitoring && (
            <View testID="search-console-canonical-monitor-status" style={styles.canonicalHistory}>
              <Text style={[styles.label, { color: colors.foreground }]}>
                Automatische Canonical-Prüfung · alle {status.canonicalMonitoring.intervalHours} Stunden
              </Text>
              {status.canonicalMonitoring.isRunning && (
                <Text style={[styles.help, { color: colors.primary }]}>Prüfung läuft gerade.</Text>
              )}
              <Text style={[styles.help, { color: colors.mutedForeground }]}>
                Letzter Lauf: {formatMonitorTimestamp(status.canonicalMonitoring.lastAttemptAt)}
              </Text>
              <Text style={[styles.help, { color: colors.mutedForeground }]}>
                Letzter erfolgreicher Lauf: {formatMonitorTimestamp(status.canonicalMonitoring.lastSuccessAt)}
              </Text>
              {status.canonicalMonitoring.nextRunAt && (
                <Text style={[styles.help, { color: colors.mutedForeground }]}>
                  Nächster Lauf: {formatMonitorTimestamp(status.canonicalMonitoring.nextRunAt)}
                </Text>
              )}
              {status.canonicalMonitoring.lastError && (
                <Text accessibilityRole="alert" style={[styles.help, { color: colors.warning }]}>
                  Letzter Fehler: {status.canonicalMonitoring.lastError}
                </Text>
              )}
            </View>
          )}
        </View>

        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
          <Text style={[styles.label, { color: colors.foreground }]}>Seiten-URLs</Text>
          <Text style={[styles.help, { color: colors.mutedForeground }]}>
            Eine URL pro Zeile, höchstens zehn CupCal-Seiten.
          </Text>
          <TextInput
            accessibilityLabel="Seiten-URLs"
            multiline
            autoCapitalize="none"
            autoCorrect={false}
            value={urls}
            onChangeText={setUrls}
            style={[styles.input, styles.urlsInput, { color: colors.foreground, backgroundColor: colors.input, borderColor: colors.border }]}
          />
          <Text style={[styles.label, { color: colors.foreground }]}>Aktueller Zeitraum</Text>
          <View style={styles.dateRow}>
            <TextInput
              accessibilityLabel="Startdatum"
              value={startDate}
              onChangeText={(value) => {
                setStartDate(value);
                setPeriodError(null);
              }}
              placeholder="JJJJ-MM-TT"
              autoCapitalize="none"
              style={[styles.input, styles.dateInput, { color: colors.foreground, backgroundColor: colors.input, borderColor: colors.border }]}
            />
            <Text style={[styles.dateSeparator, { color: colors.mutedForeground }]}>bis</Text>
            <TextInput
              accessibilityLabel="Enddatum"
              value={endDate}
              onChangeText={(value) => {
                setEndDate(value);
                setPeriodError(null);
              }}
              placeholder="JJJJ-MM-TT"
              autoCapitalize="none"
              style={[styles.input, styles.dateInput, { color: colors.foreground, backgroundColor: colors.input, borderColor: colors.border }]}
            />
          </View>
          <Text style={[styles.label, { color: colors.foreground }]}>Vergleichszeitraum</Text>
          <View style={styles.dateRow}>
            <TextInput
              accessibilityLabel="Vergleich Startdatum"
              value={comparisonStartDate}
              onChangeText={(value) => {
                setComparisonStartDate(value);
                setPeriodError(null);
              }}
              placeholder="JJJJ-MM-TT"
              autoCapitalize="none"
              style={[styles.input, styles.dateInput, { color: colors.foreground, backgroundColor: colors.input, borderColor: colors.border }]}
            />
            <Text style={[styles.dateSeparator, { color: colors.mutedForeground }]}>bis</Text>
            <TextInput
              accessibilityLabel="Vergleich Enddatum"
              value={comparisonEndDate}
              onChangeText={(value) => {
                setComparisonEndDate(value);
                setPeriodError(null);
              }}
              placeholder="JJJJ-MM-TT"
              autoCapitalize="none"
              style={[styles.input, styles.dateInput, { color: colors.foreground, backgroundColor: colors.input, borderColor: colors.border }]}
            />
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Suchdaten abrufen"
            accessibilityState={{ disabled: loading || statusLoading || !status?.configured, busy: loading }}
            disabled={loading || statusLoading || !status?.configured}
            onPress={() => void loadReport()}
            style={({ pressed }) => [
              styles.primaryButton,
              { backgroundColor: colors.primary },
              pressed && styles.pressed,
              (loading || statusLoading || !status?.configured) && styles.disabled,
            ]}
          >
            {loading
              ? <ActivityIndicator color={colors.primaryForeground} />
              : <Feather name="search" size={17} color={colors.primaryForeground} />}
            <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
              {loading ? 'Bericht wird geladen …' : 'Suchdaten abrufen'}
            </Text>
          </Pressable>
        </View>

        {error ? (
          <Text accessibilityRole="alert" style={[styles.notice, { color: colors.destructive, borderColor: colors.destructive }]}>
            {error}
          </Text>
        ) : null}

        {reportMutation.data && loadedPeriods ? (
          <>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Suchbericht als CSV exportieren"
              accessibilityState={{ disabled: exporting, busy: exportingFormat === 'csv' }}
              disabled={exporting}
              onPress={() => void exportReport('csv')}
              style={({ pressed }) => [
                styles.exportButton,
                { backgroundColor: colors.card, borderColor: colors.border },
                pressed && styles.pressed,
                exporting && styles.disabled,
              ]}
            >
              {exportingFormat === 'csv'
                ? <ActivityIndicator color={colors.primary} />
                : <Feather name="download" size={17} color={colors.primary} />}
              <Text style={[styles.exportButtonText, { color: colors.foreground }]}>
                {exportingFormat === 'csv' ? 'CSV wird vorbereitet …' : 'Suchbericht als CSV exportieren'}
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Suchbericht als Excel-Datei exportieren"
              accessibilityState={{ disabled: exporting, busy: exportingFormat === 'xlsx' }}
              disabled={exporting}
              onPress={() => void exportReport('xlsx')}
              style={({ pressed }) => [
                styles.exportButton,
                { backgroundColor: colors.card, borderColor: colors.border },
                pressed && styles.pressed,
                exporting && styles.disabled,
              ]}
            >
              {exportingFormat === 'xlsx'
                ? <ActivityIndicator color={colors.primary} />
                : <Feather name="download" size={17} color={colors.primary} />}
              <Text style={[styles.exportButtonText, { color: colors.foreground }]}>
                {exportingFormat === 'xlsx'
                  ? 'Excel-Datei wird vorbereitet …'
                  : 'Suchbericht als Excel-Datei exportieren'}
              </Text>
            </Pressable>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Excel-Dateien speichern Klicks, Impressionen und Positionen als Zahlen. Canonical-Adressen, Status und Suchbegriffe stehen in getrennten Spalten; Umlaute bleiben erhalten.
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Für Excel mit deutschem Gebietsschema empfiehlt sich der XLSX-Export: Datei direkt öffnen, Positionen bleiben Zahlen; CSV-Trennzeichen oder Zeichensatz müssen nicht gewählt werden. CSV-Positionen nutzen den Punkt (z. B. 3.5); beim CSV-Import kann Power Query mit Gebietsschema Englisch (USA) nötig sein. Google Tabellen: vor dem CSV-Import unter Datei &gt; Einstellungen das Gebietsschema USA wählen; danach bei Bedarf auf Deutschland zurückstellen.
            </Text>
          </>
        ) : null}

        {results.map((result) => (
          <View key={result.url} style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Text style={[styles.resultUrl, { color: colors.foreground }]}>{result.url}</Text>
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>INDEXIERUNG</Text>
            <Text style={[styles.resultValue, { color: result.indexing.verdict === 'PASS' ? colors.success : colors.foreground }]}>
              {result.indexing.coverageState ?? result.indexing.verdict ?? 'Kein Indexierungsstatus verfügbar'}
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Indexierung: {formatInspectionState(result.indexing.indexingState, INDEXING_STATE_LABELS)}
            </Text>
            <PageFetchStatus
              pageFetchState={result.indexing.pageFetchState}
              robotsTxtState={result.indexing.robotsTxtState}
              colors={colors}
            />
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Google-Abruf: {formatInspectionState(result.indexing.pageFetchState, PAGE_FETCH_STATE_LABELS)}
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Robots.txt: {formatInspectionState(result.indexing.robotsTxtState, ROBOTS_TXT_STATE_LABELS)}
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Letzter Crawl: {formatDate(result.indexing.lastCrawlTime)}
            </Text>
            {result.indexing.crawlStatusHistory.problemStartedAt ? (
              <View testID="search-console-crawl-status-history" style={styles.canonicalHistory}>
                <Text style={[styles.canonicalHistoryText, { color: colors.mutedForeground }]}>
                  Crawling- oder Indexierungsproblem erstmals erfasst: {formatHistoryDate(result.indexing.crawlStatusHistory.problemStartedAt)}
                </Text>
                {result.indexing.crawlStatusHistory.problemLastChangedAt ? (
                  <Text style={[styles.canonicalHistoryText, { color: colors.mutedForeground }]}>
                    Status zuletzt geändert: {formatHistoryDate(result.indexing.crawlStatusHistory.problemLastChangedAt)}
                  </Text>
                ) : null}
                <Text style={[styles.canonicalHistoryText, { color: colors.mutedForeground }]}>
                  Die Historie beginnt mit der ersten Abfrage; frühere Änderungen sind nicht erfasst.
                </Text>
              </View>
            ) : null}
            <CanonicalComparison
              userCanonical={result.indexing.userCanonical}
              googleCanonical={result.indexing.googleCanonical}
              history={result.indexing.canonicalHistory}
              colors={colors}
            />
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 18 }]}>
              BERICHTETE MESSWERTE IM AKTUELLEN ZEITRAUM
            </Text>
            <Text style={[styles.resultValue, { color: colors.foreground }]}>
              {result.performance.clicks} Klicks · {result.performance.impressions} Impressionen
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              CTR: {(result.performance.ctr * 100).toFixed(1)} % · Ø Position: {result.performance.position?.toFixed(1) ?? '–'}
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              {loadedPeriods ? comparisonPeriodLabel(loadedPeriods) : ''}
            </Text>
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 18 }]}>
              KLICKS UND IMPRESSIONEN IM ZEITVERLAUF
            </Text>
            <Text
              testID="search-console-trend-period"
              style={[styles.help, { color: colors.foreground }]}
            >
              {formatTrendPeriod(result.performanceTrend.startDate, result.performanceTrend.endDate)}
              {' · '}
              {result.performanceTrend.granularity === 'day' ? 'täglich' : 'wöchentlich'}
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Für den Abgleich mit Analytics-Seitenaufrufen denselben Zeitraum wählen. Search-Console-Klicks sind keine Seitenaufrufe.
            </Text>
            {result.performanceTrend.status === 'empty' ? (
              <Text
                testID="search-console-trend-empty"
                accessibilityRole="text"
                style={[styles.notice, { color: colors.warning, borderColor: colors.warning, marginTop: 10 }]}
              >
                Google hat im gewählten Zeitraum keine Tageswerte geliefert. Fehlende Zeilen sind nicht automatisch null.
              </Text>
            ) : result.performanceTrend.status === 'partial' ? (
              <Text
                testID="search-console-trend-partial"
                accessibilityRole="text"
                style={[styles.help, { color: colors.mutedForeground, marginTop: 8 }]}
              >
                Google hat nicht für alle Tage Werte gemeldet. Fehlende Tageszeilen werden nicht als null gezählt.
              </Text>
            ) : null}
            {result.performanceTrend.possiblyDelayed ? (
              <Text
                testID="search-console-trend-delay"
                accessibilityRole="text"
                style={[styles.help, { color: colors.warning, marginTop: 6 }]}
              >
                Die jüngsten Search-Console-Daten können einige Tage verspätet eintreffen. Prüfe den Zeitraum später erneut.
              </Text>
            ) : null}
            <View testID="search-console-performance-trend" style={styles.trendList}>
              {result.performanceTrend.points.map((point) => {
                const periodLabel = formatTrendPeriod(point.startDate, point.endDate);
                const metricLabel = point.clicks === null || point.impressions === null
                  ? 'Keine Tageswerte gemeldet'
                  : `${point.clicks} Klicks · ${point.impressions} Impressionen${
                      result.performanceTrend.granularity === 'week'
                        ? ` · ${point.reportedDays} von ${point.periodDays} Tagen gemeldet`
                        : ''
                    }`;
                return (
                  <View
                    key={point.startDate}
                    testID={`search-console-trend-${point.startDate}`}
                    accessible
                    accessibilityRole="text"
                    accessibilityLabel={`${periodLabel}: ${metricLabel}`}
                    style={[styles.trendRow, { borderColor: colors.border }]}
                  >
                    <Text style={[styles.trendDate, { color: colors.foreground }]}>{periodLabel}</Text>
                    <Text style={[styles.trendMetrics, { color: colors.mutedForeground }]}>{metricLabel}</Text>
                  </View>
                );
              })}
            </View>
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 14 }]}>
              SEO-EINORDNUNG
            </Text>
            <Text
              testID="search-performance-assessment"
              accessibilityRole="text"
              style={[
                styles.notice,
                {
                  color: result.performance.recommendationBasis.status === 'limited'
                    ? colors.warning
                    : colors.success,
                  borderColor: result.performance.recommendationBasis.status === 'limited'
                    ? colors.warning
                    : colors.success,
                },
              ]}
            >
              {result.performance.recommendationBasis.status === 'limited'
                ? `Geringe Datenbasis: Google hat im ausgewählten Zeitraum nur ${result.performance.impressions} Impressionen gemeldet. Das sind berichtete Messwerte, keine belastbare SEO-Empfehlung. Ändere Titel oder Beschreibung nicht allein aufgrund dieser kleinen Stichprobe. Eine erste Richtungsbewertung ist ab ${result.performance.recommendationBasis.minimumImpressions} Impressionen möglich.`
                : `Die Schwelle für eine erste Richtungsbewertung ist mit ${result.performance.impressions} Impressionen erreicht. Das sind weiterhin berichtete Messwerte, keine automatische SEO-Empfehlung; prüfe für Änderungen an Titel oder Beschreibung zusätzlich den Seitenkontext.`}
            </Text>
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 18 }]}>
              LÄNDER IM ZEITRAUMVERGLEICH
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Ländernamen basieren auf den von Google gelieferten ISO-Ländercodes; fehlende Werte bedeuten, dass Google für diesen Zeitraum keine Zeile gemeldet hat.
            </Text>
            {result.countryComparisons.length === 0 ? (
              <Text style={[styles.emptyQueries, { color: colors.mutedForeground }]}>
                Google hat für diese Seite in keinem der beiden Zeiträume Länderwerte geliefert.
              </Text>
            ) : (
              <View style={styles.queryList}>
                {result.countryComparisons.map((country) => (
                  <View key={country.country} style={[styles.queryRow, { borderColor: colors.border }]}>
                    <Text style={[styles.queryText, { color: colors.foreground }]}>
                      {formatCountryName(country.country)}
                    </Text>
                    <Text style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                      Aktuell: {formatComparisonMetrics(
                        country.currentClicks,
                        country.currentImpressions,
                        country.currentCtr,
                        country.currentPosition,
                      )}
                    </Text>
                    <Text style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                      Vergleich: {formatComparisonMetrics(
                        country.comparisonClicks,
                        country.comparisonImpressions,
                        country.comparisonCtr,
                        country.comparisonPosition,
                      )}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 18 }]}>
              GERÄTE IM ZEITRAUMVERGLEICH
            </Text>
            {result.deviceComparisons.length === 0 ? (
              <Text style={[styles.emptyQueries, { color: colors.mutedForeground }]}>
                Google hat für diese Seite in keinem der beiden Zeiträume Gerätedaten geliefert.
              </Text>
            ) : (
              <View style={styles.queryList}>
                {result.deviceComparisons.map((device) => (
                  <View key={device.device} style={[styles.queryRow, { borderColor: colors.border }]}>
                    <Text style={[styles.queryText, { color: colors.foreground }]}>{formatDevice(device.device)}</Text>
                    <Text style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                      Aktuell: {formatComparisonMetrics(
                        device.currentClicks,
                        device.currentImpressions,
                        device.currentCtr,
                        device.currentPosition,
                      )}
                    </Text>
                    <Text style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                      Vergleich: {formatComparisonMetrics(
                        device.comparisonClicks,
                        device.comparisonImpressions,
                        device.comparisonCtr,
                        device.comparisonPosition,
                      )}
                    </Text>
                  </View>
                ))}
              </View>
            )}
            <Text style={[styles.sectionLabel, { color: colors.mutedForeground, marginTop: 18 }]}>
              SUCHBEGRIFFE IM ZEITRAUMVERGLEICH
            </Text>
            <Text style={[styles.help, { color: colors.mutedForeground }]}>
              Klicks und Impressionen je Begriff in beiden ausgewählten Zeiträumen. „Neu“ bedeutet, dass der Begriff nur im aktuellen Zeitraum sichtbar ist; „Nicht mehr sichtbar“ bedeutet, dass Google ihn nur im Vergleichszeitraum meldet. Google blendet seltene oder anonymisierte Suchanfragen möglicherweise aus. Diese Suchanfragen erscheinen dann nicht in der Liste.
            </Text>
            {result.queryLimitReached.current ? (
              <Text
                testID="query-limit-warning-current"
                accessibilityRole="text"
                style={[styles.notice, { color: colors.warning, borderColor: colors.warning }]}
              >
                Google hat im aktuellen Zeitraum die Grenze von 100 Suchbegriffen erreicht. Weitere Begriffe können fehlen.
              </Text>
            ) : null}
            {result.queryLimitReached.comparison ? (
              <Text
                testID="query-limit-warning-comparison"
                accessibilityRole="text"
                style={[styles.notice, { color: colors.warning, borderColor: colors.warning }]}
              >
                Google hat im Vergleichszeitraum die Grenze von 100 Suchbegriffen erreicht. Weitere Begriffe können fehlen.
              </Text>
            ) : null}
            {result.queryComparisons.length === 0 ? (
              <Text style={[styles.emptyQueries, { color: colors.mutedForeground }]}>
                Für diese Seite wurden in beiden Zeiträumen keine sichtbaren Suchbegriffe gemeldet.
              </Text>
            ) : (
              <>
                <View style={styles.queryList}>
                  {result.queryComparisons.slice(0, 20).map((comparison) => {
                    const status = comparison.status === 'new'
                      ? 'Neu'
                      : comparison.status === 'not_visible'
                        ? 'Nicht mehr sichtbar'
                        : 'In beiden Zeiträumen';
                    const currentMetrics =
                      `Aktuell: ${comparison.currentClicks ?? '–'} Klicks · ${comparison.currentImpressions ?? '–'} Impressionen`;
                    const comparisonMetrics =
                      `Vergleich: ${comparison.comparisonClicks ?? '–'} Klicks · ${comparison.comparisonImpressions ?? '–'} Impressionen`;
                    return (
                      <View
                        key={comparison.query}
                        accessible
                        accessibilityRole="text"
                        accessibilityLabel={`${queryAccessibilityLabel(comparison.query)}. ${queryPageAccessibilityLabel(result.url)}. ${currentMetrics}. ${comparisonMetrics}. ${status}`}
                        style={[styles.queryRow, { borderColor: colors.border }]}
                      >
                        <Text
                          accessible={false}
                          style={[styles.queryText, { color: colors.foreground }]}
                        >
                          {comparison.query}
                        </Text>
                        <Text accessible={false} style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                          {currentMetrics}
                        </Text>
                        <Text accessible={false} style={[styles.queryMetrics, { color: colors.mutedForeground }]}>
                          {comparisonMetrics}
                        </Text>
                        <Text
                          accessible={false}
                          style={[styles.queryMetrics, { color: comparison.status === 'both' ? colors.mutedForeground : colors.primary }]}
                        >
                          {status}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                {result.queryComparisons.length > 20 ? (
                  <Text style={[styles.help, { color: colors.mutedForeground }]}>
                    Angezeigt werden die 20 Begriffe mit den meisten Impressionen über beide Zeiträume von insgesamt {result.queryComparisons.length}.
                  </Text>
                ) : null}
              </>
            )}
          </View>
        ))}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  content: { paddingHorizontal: 20, paddingBottom: 36 },
  backButton: { width: 44, height: 44, borderRadius: 14, borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginTop: 8, marginBottom: 24 },
  eyebrow: { fontSize: 10, fontWeight: '800', letterSpacing: 1.8, marginBottom: 8 },
  heading: { fontSize: 30, fontWeight: '700', letterSpacing: -0.7 },
  intro: { fontSize: 13, lineHeight: 19, marginTop: 6, marginBottom: 22 },
  card: { borderWidth: 1, borderRadius: 18, padding: 16, marginBottom: 14 },
  sectionLabel: { fontSize: 10, fontWeight: '800', letterSpacing: 1.2, marginBottom: 8 },
  property: { fontSize: 14, fontWeight: '700' },
  statusRow: { flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 12 },
  statusText: { fontSize: 12, lineHeight: 18, marginTop: 10 },
  label: { fontSize: 13, fontWeight: '700', marginTop: 12 },
  help: { fontSize: 12, lineHeight: 18, marginTop: 5 },
  input: { minHeight: 46, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, fontSize: 13, marginTop: 8 },
  urlsInput: { minHeight: 78, textAlignVertical: 'top' },
  dateRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  dateInput: { flex: 1, minWidth: 0 },
  dateSeparator: { fontSize: 12, marginTop: 8 },
  primaryButton: { minHeight: 48, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginTop: 16 },
  primaryButtonText: { fontSize: 14, fontWeight: '700' },
  exportButton: { minHeight: 48, borderRadius: 12, borderWidth: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginBottom: 14 },
  exportButtonText: { fontSize: 13, fontWeight: '700' },
  pressed: { opacity: 0.8 },
  disabled: { opacity: 0.55 },
  notice: { borderWidth: 1, borderRadius: 14, padding: 13, fontSize: 13, lineHeight: 19, marginBottom: 14 },
  resultUrl: { fontSize: 13, fontWeight: '700', marginBottom: 18 },
  resultValue: { fontSize: 14, fontWeight: '700', lineHeight: 20 },
  fetchStatus: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 5, marginTop: 8 },
  fetchStatusText: { fontSize: 11, fontWeight: '700', lineHeight: 15 },
  canonicalPanel: { borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 12 },
  canonicalLabel: { fontSize: 11, fontWeight: '700', marginTop: 3 },
  googleCanonicalLabel: { marginTop: 11 },
  canonicalUrl: { fontSize: 11, lineHeight: 16, marginTop: 3 },
  canonicalCopyButton: { minHeight: 40, borderWidth: 1, borderRadius: 9, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, marginTop: 7 },
  canonicalCopyText: { fontSize: 12, fontWeight: '700' },
  canonicalCopyConfirmation: { fontSize: 12, fontWeight: '700', lineHeight: 17, marginTop: 8 },
  canonicalStatus: { flexDirection: 'row', alignItems: 'center', gap: 7, borderWidth: 1, borderRadius: 9, padding: 9, marginTop: 12 },
  canonicalStatusText: { flex: 1, fontSize: 11, fontWeight: '700', lineHeight: 16 },
  canonicalHistory: { gap: 4, marginTop: 10 },
  canonicalHistoryText: { fontSize: 11, lineHeight: 16 },
  canonicalHistoryToggle: { minHeight: 44, borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, paddingVertical: 9, marginTop: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  canonicalHistoryToggleText: { flex: 1, fontSize: 12, fontWeight: '700', lineHeight: 17 },
  canonicalHistoryList: { marginTop: 4 },
  canonicalHistoryEntry: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 11, gap: 5 },
  canonicalHistoryTimestamp: { fontSize: 11, fontWeight: '700', lineHeight: 16 },
  canonicalHistoryStatus: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  canonicalHistoryStatusText: { fontSize: 11, fontWeight: '700', lineHeight: 15 },
  canonicalHistoryValueLabel: { fontSize: 10, fontWeight: '700', lineHeight: 14 },
  canonicalHistoryValue: { flexShrink: 1, fontSize: 11, lineHeight: 16 },
  canonicalHistoryMoreButton: { minHeight: 44, justifyContent: 'center', borderWidth: 1, borderRadius: 9, paddingHorizontal: 11, marginTop: 10 },
  canonicalHistoryMoreText: { fontSize: 12, fontWeight: '700', lineHeight: 17, textAlign: 'center' },
  canonicalHistoryNote: { fontSize: 11, lineHeight: 16, marginTop: 8 },
  emptyQueries: { fontSize: 13, lineHeight: 19, marginTop: 10 },
  queryList: { marginTop: 8 },
  trendList: { marginTop: 6 },
  trendRow: { minHeight: 43, flexDirection: 'row', alignItems: 'center', gap: 12, borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 8 },
  trendDate: { width: 82, fontSize: 11, fontWeight: '700', lineHeight: 16 },
  trendMetrics: { flex: 1, fontSize: 11, lineHeight: 16, textAlign: 'right' },
  queryRow: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 10 },
  queryText: { fontSize: 13, fontWeight: '700', lineHeight: 18, writingDirection: 'auto' },
  queryMetrics: { fontSize: 11, lineHeight: 16, marginTop: 3 },
});
