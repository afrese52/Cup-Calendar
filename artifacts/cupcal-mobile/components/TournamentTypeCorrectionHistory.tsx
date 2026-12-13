import { Feather } from '@expo/vector-icons';
import { useGetAdminTournamentTypeCorrectionHistory } from '@workspace/api-client-react';
import type { AdminTournamentTypeCorrectionHistoryEntry } from '@workspace/api-client-react';
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useColors } from '@/hooks/useColors';

function formatCorrectionTime(value: string) {
  return new Intl.DateTimeFormat('de-DE', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  }).format(new Date(value));
}

export function TournamentTypeCorrectionHistory({
  accessToken,
}: {
  accessToken: string | null;
}) {
  const colors = useColors();
  const request = accessToken
    ? { headers: { Authorization: `Bearer ${accessToken}` } }
    : undefined;
  const historyQuery = useGetAdminTournamentTypeCorrectionHistory({
    query: {
      enabled: Boolean(accessToken),
      retry: false,
    },
    request,
  });

  if (!accessToken) return null;

  return (
    <View
      testID="admin-tournament-type-correction-history"
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.radius,
        },
      ]}
    >
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
            Turnierart-Korrekturen
          </Text>
          <Text style={[styles.cardCopy, { color: colors.mutedForeground }]}>
            Die letzten Änderungen mit Termin, Admin und Zeitpunkt
          </Text>
        </View>
        <Feather name="clipboard" size={18} color={colors.mutedForeground} />
      </View>

      {historyQuery.isLoading ? (
        <View style={styles.state} testID="correction-history-loading">
          <ActivityIndicator color={colors.primary} />
          <Text style={[styles.stateText, { color: colors.mutedForeground }]}>
            Korrekturhistorie wird geladen …
          </Text>
        </View>
      ) : historyQuery.isError ? (
        <Text
          accessibilityRole="alert"
          testID="correction-history-error"
          style={[styles.stateText, { color: colors.destructive }]}
        >
          Das Änderungsprotokoll konnte nicht geladen werden. Bitte versuche es später erneut.
        </Text>
      ) : historyQuery.data?.entries.length ? (
        historyQuery.data.entries.map((entry) => (
          <CorrectionHistoryRow key={entry.id} entry={entry} />
        ))
      ) : (
        <Text
          testID="correction-history-empty"
          style={[styles.stateText, { color: colors.mutedForeground }]}
        >
          Bisher wurden keine Turnierarten korrigiert.
        </Text>
      )}
    </View>
  );
}

function CorrectionHistoryRow({
  entry,
}: {
  entry: AdminTournamentTypeCorrectionHistoryEntry;
}) {
  const colors = useColors();
  const correctedAt = formatCorrectionTime(entry.correctedAt);

  return (
    <View
      testID={`correction-history-entry-${entry.id}`}
      style={[styles.row, { borderBottomColor: colors.border }]}
    >
      <Text
        accessibilityRole="header"
        allowFontScaling
        testID={`correction-history-title-${entry.id}`}
        style={[styles.eventTitle, { color: colors.foreground }]}
      >
        {entry.eventTitle}
      </Text>
      <View style={styles.typeChange}>
        <View style={[styles.typePill, { backgroundColor: colors.secondary }]}>
          <Text
            allowFontScaling
            testID={`correction-history-previous-${entry.id}`}
            style={[styles.typeText, { color: colors.foreground }]}
          >
            Bisher: {entry.previousTournamentType}
          </Text>
        </View>
        <Feather name="arrow-right" size={15} color={colors.mutedForeground} />
        <View style={[styles.typePill, styles.newTypePill, { backgroundColor: colors.accent }]}>
          <Text
            allowFontScaling
            testID={`correction-history-current-${entry.id}`}
            style={[styles.typeText, { color: colors.foreground }]}
          >
            Neu: {entry.tournamentType}
          </Text>
        </View>
      </View>
      <Text
        allowFontScaling
        testID={`correction-history-admin-${entry.id}`}
        style={[styles.metaText, { color: colors.mutedForeground }]}
      >
        Admin: {entry.adminEmail}
      </Text>
      <Text
        allowFontScaling
        accessibilityLabel={`Geändert am ${correctedAt} Uhr`}
        testID={`correction-history-time-${entry.id}`}
        style={[styles.metaText, { color: colors.mutedForeground }]}
      >
        {correctedAt}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, padding: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 },
  heading: { flex: 1 },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  cardCopy: { fontSize: 12, lineHeight: 17, marginTop: 5 },
  state: { minHeight: 52, flexDirection: 'row', alignItems: 'center', gap: 9 },
  stateText: { fontSize: 12, lineHeight: 18, marginTop: 6 },
  row: { borderBottomWidth: StyleSheet.hairlineWidth, paddingVertical: 12, gap: 8 },
  eventTitle: { fontSize: 13, fontWeight: '700', lineHeight: 18 },
  typeChange: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 7 },
  typePill: { borderRadius: 9, paddingHorizontal: 8, paddingVertical: 6 },
  newTypePill: { borderWidth: 1, borderColor: 'transparent' },
  typeText: { fontSize: 11, lineHeight: 16, fontWeight: '700' },
  metaText: { fontSize: 11, lineHeight: 16 },
});
