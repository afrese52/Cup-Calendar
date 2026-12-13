import { Feather } from '@expo/vector-icons';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetAdminTournamentTypeCorrectionHistoryQueryKey,
  getGetEventsQueryKey,
  getSearchAdminTournamentTypeEventsQueryKey,
  TournamentType,
  usePreviewTournamentTypeCorrection,
  useSearchAdminTournamentTypeEvents,
  useUpdateTournamentTypeCorrection,
} from '@workspace/api-client-react';
import type {
  AdminTournamentTypeEventSearchResult,
  TournamentType as TournamentTypeValue,
  TournamentTypeCorrectionPreview,
} from '@workspace/api-client-react';
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useColors } from '@/hooks/useColors';

const TOURNAMENT_TYPES = Object.values(TournamentType) as TournamentTypeValue[];

function isConflictError(error: unknown) {
  return Boolean(
    error
    && typeof error === 'object'
    && 'status' in error
    && error.status === 409,
  );
}

function formatEventTime(value: string) {
  return new Intl.DateTimeFormat('de-DE', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Europe/Berlin',
  }).format(new Date(value));
}

export function TournamentTypeCorrectionPanel({
  accessToken,
}: {
  accessToken: string | null;
}) {
  const colors = useColors();
  const queryClient = useQueryClient();
  const authRequest = accessToken
    ? { headers: { Authorization: `Bearer ${accessToken}` } }
    : undefined;
  const [searchInput, setSearchInput] = useState('');
  const [submittedSearch, setSubmittedSearch] = useState('');
  const [selectedEvent, setSelectedEvent] =
    useState<AdminTournamentTypeEventSearchResult | null>(null);
  const [newTournamentType, setNewTournamentType] = useState<TournamentTypeValue | null>(null);
  const [correctionPreview, setCorrectionPreview] =
    useState<TournamentTypeCorrectionPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const searchQuery = useSearchAdminTournamentTypeEvents(
    { q: submittedSearch },
    {
      query: {
        enabled: Boolean(accessToken && submittedSearch.length >= 2),
        retry: false,
      },
      request: authRequest,
    },
  );
  const previewMutation = usePreviewTournamentTypeCorrection({ request: authRequest });
  const saveMutation = useUpdateTournamentTypeCorrection({ request: authRequest });
  const correctionBusy = previewMutation.isPending || saveMutation.isPending;

  const searchStoredEvents = () => {
    const query = searchInput.trim();
    setError(null);
    setSuccess(null);
    setSelectedEvent(null);
    setNewTournamentType(null);
    setCorrectionPreview(null);
    if (query.length < 2) {
      setSubmittedSearch('');
      setError('Bitte gib mindestens zwei Zeichen aus Titel oder Termin-ID ein.');
      return;
    }
    setSubmittedSearch(query);
    if (query === submittedSearch) {
      void searchQuery.refetch();
    }
  };

  const previewStoredEventCorrection = async () => {
    if (!selectedEvent || !newTournamentType) return;
    setError(null);
    setSuccess(null);
    setCorrectionPreview(null);
    try {
      const nextPreview = await previewMutation.mutateAsync({
        data: {
          eventId: selectedEvent.id,
          tournamentType: newTournamentType,
        },
      });
      setCorrectionPreview(nextPreview);
    } catch {
      setError('Die Turnierart konnte nicht geprüft werden. Bitte lade die Suche neu und versuche es erneut.');
    }
  };

  const saveStoredEventCorrection = async () => {
    if (!correctionPreview) return;
    setError(null);
    setSuccess(null);
    try {
      const result = await saveMutation.mutateAsync({
        data: {
          eventId: correctionPreview.eventId,
          expectedTournamentType: correctionPreview.previousTournamentType,
          tournamentType: correctionPreview.tournamentType,
        },
      });
      setSelectedEvent((currentEvent) => (
        currentEvent?.id === result.eventId
          ? { ...currentEvent, tournamentType: result.tournamentType }
          : currentEvent
      ));
      setSuccess(
        `${correctionPreview.title}: ${result.previousTournamentType} → ${result.tournamentType} gespeichert.`,
      );
      setNewTournamentType(null);
      setCorrectionPreview(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetEventsQueryKey() }),
        queryClient.invalidateQueries({
          queryKey: getGetAdminTournamentTypeCorrectionHistoryQueryKey(),
        }),
        queryClient.invalidateQueries({
          queryKey: getSearchAdminTournamentTypeEventsQueryKey({ q: submittedSearch }),
        }),
      ]);
    } catch (saveError) {
      setCorrectionPreview(null);
      if (isConflictError(saveError)) {
        setError(
          'Dieser Termin wurde seit der Vorschau geändert oder gelöscht. Deine Änderung wurde nicht gespeichert. Prüfe den aktuellen Wert mit „Änderung prüfen“ und speichere erst danach erneut.',
        );
        return;
      }
      setError('Die Korrektur konnte nicht gespeichert werden. Bitte prüfe den aktuellen Wert und lade die Vorschau erneut.');
    }
  };

  return (
    <View
      testID="tournament-type-correction"
      style={[styles.card, { backgroundColor: colors.card, borderColor: colors.border }]}
    >
      <View style={styles.header}>
        <View style={styles.heading}>
          <Text style={[styles.sectionTitle, { color: colors.foreground }]}>
            Gespeicherte Termine korrigieren
          </Text>
          <Text style={[styles.cardCopy, { color: colors.mutedForeground }]}>
            Suche nach Titel oder genauer Termin-ID und prüfe die Änderung vor dem Speichern.
          </Text>
        </View>
        <Feather name="edit-3" size={18} color={colors.mutedForeground} />
      </View>

      <TextInput
        accessibilityLabel="Gespeicherten Termin nach Titel oder ID suchen"
        testID="correction-search-input"
        value={searchInput}
        onChangeText={(value) => {
          setSearchInput(value);
          setSubmittedSearch('');
          setSelectedEvent(null);
          setNewTournamentType(null);
          setCorrectionPreview(null);
          setError(null);
          setSuccess(null);
        }}
        onSubmitEditing={searchStoredEvents}
        placeholder="Titel oder genaue Termin-ID"
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        maxLength={255}
        editable={!correctionBusy}
        style={[
          styles.searchInput,
          { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.input },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        testID="correction-search-button"
        onPress={searchStoredEvents}
        disabled={searchQuery.isFetching || correctionBusy}
        style={[
          styles.secondaryButton,
          { borderColor: colors.border, backgroundColor: colors.card },
          searchQuery.isFetching || correctionBusy ? styles.disabled : null,
        ]}
      >
        {searchQuery.isFetching ? (
          <ActivityIndicator size="small" color={colors.primary} />
        ) : (
          <Feather name="search" size={16} color={colors.primary} />
        )}
        <Text style={[styles.secondaryButtonText, { color: colors.foreground }]}>
          {searchQuery.isFetching ? 'Suche läuft …' : 'Termine suchen'}
        </Text>
      </Pressable>

      {error ? (
        <View style={[styles.messageBox, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive }]}>
          <Feather name="alert-circle" size={17} color={colors.destructive} />
          <Text accessibilityRole="alert" style={[styles.messageText, { color: colors.foreground }]}>
            {error}
          </Text>
        </View>
      ) : null}
      {success ? (
        <View style={[styles.messageBox, { backgroundColor: colors.accent, borderColor: colors.primary }]}>
          <Feather name="check-circle" size={17} color={colors.primary} />
          <Text accessibilityRole="alert" testID="correction-success" style={[styles.messageText, { color: colors.foreground }]}>
            {success} Die Terminansicht wird aktualisiert.
          </Text>
        </View>
      ) : null}

      {submittedSearch ? (
        searchQuery.isLoading ? (
          <View style={styles.loadingState}>
            <ActivityIndicator color={colors.primary} />
            <Text style={[styles.detailCopy, { color: colors.mutedForeground }]}>
              Gespeicherte Termine werden gesucht …
            </Text>
          </View>
        ) : searchQuery.isError ? (
          <Text accessibilityRole="alert" style={[styles.detailCopy, { color: colors.destructive }]}>
            Die gespeicherten Termine konnten nicht geladen werden. Bitte versuche es erneut.
          </Text>
        ) : searchQuery.data?.events.length ? (
          <View style={styles.results} testID="correction-search-results">
            {searchQuery.data.events.map((event, index) => {
              const isSelected = selectedEvent?.id === event.id;
              return (
                <Pressable
                  key={event.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected, disabled: correctionBusy }}
                  accessibilityLabel={`${event.title}. ${event.region}. ${formatEventTime(event.startTime)}. Aktuelle Turnierart ${event.tournamentType}. Kennung ${event.id}.`}
                  testID={`correction-event-${index}`}
                  disabled={correctionBusy}
                  onPress={() => {
                    setSelectedEvent(event);
                    setNewTournamentType(null);
                    setCorrectionPreview(null);
                    setError(null);
                    setSuccess(null);
                  }}
                  style={[
                    styles.event,
                    {
                      borderColor: isSelected ? colors.primary : colors.border,
                      backgroundColor: isSelected ? colors.accent : colors.card,
                      opacity: correctionBusy ? 0.7 : 1,
                    },
                  ]}
                >
                  <View style={styles.eventCopy}>
                    <Text allowFontScaling style={[styles.eventTitle, { color: colors.foreground }]}>
                      {event.title}
                    </Text>
                    <Text allowFontScaling style={[styles.eventMeta, { color: colors.mutedForeground }]}>
                      {event.region} · {formatEventTime(event.startTime)}
                    </Text>
                    <Text allowFontScaling style={[styles.eventMeta, { color: colors.foreground }]}>
                      Aktuelle Turnierart: {event.tournamentType}
                    </Text>
                    <Text
                      allowFontScaling
                      selectable
                      style={[styles.eventId, { color: colors.mutedForeground }]}
                    >
                      ID: {'\u2068'}{event.id}{'\u2069'}
                    </Text>
                  </View>
                  {isSelected ? <Feather name="check-circle" size={19} color={colors.primary} /> : null}
                </Pressable>
              );
            })}
          </View>
        ) : searchQuery.data ? (
          <Text style={[styles.detailCopy, { color: colors.mutedForeground }]}>
            Keine gespeicherten Termine für diese Suche gefunden.
          </Text>
        ) : null
      ) : null}

      {selectedEvent ? (
        <View style={[styles.editor, { borderTopColor: colors.border }]}>
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>
            Neue Turnierart auswählen
          </Text>
          <View style={styles.types}>
            {TOURNAMENT_TYPES.map((tournamentType) => {
              const isCurrentType = selectedEvent.tournamentType === tournamentType;
              const isSelected = newTournamentType === tournamentType;
              const disabled = isCurrentType || correctionBusy;
              return (
                <Pressable
                  key={tournamentType}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: isSelected, disabled }}
                  accessibilityLabel={isCurrentType ? `${tournamentType}, aktuell` : tournamentType}
                  testID={`correction-type-${tournamentType.replaceAll(' ', '-')}`}
                  disabled={disabled}
                  onPress={() => {
                    setNewTournamentType(tournamentType);
                    setCorrectionPreview(null);
                    setError(null);
                    setSuccess(null);
                  }}
                  style={[
                    styles.type,
                    {
                      borderColor: isSelected ? colors.primary : colors.border,
                      backgroundColor: isSelected ? colors.accent : colors.card,
                      opacity: disabled ? 0.6 : 1,
                    },
                  ]}
                >
                  <Text style={[styles.typeText, { color: colors.foreground }]}>
                    {tournamentType}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Pressable
            accessibilityRole="button"
            testID="correction-preview-button"
            disabled={!newTournamentType || newTournamentType === selectedEvent.tournamentType || correctionBusy}
            onPress={previewStoredEventCorrection}
            style={[
              styles.primaryButton,
              { backgroundColor: colors.primary },
              !newTournamentType || newTournamentType === selectedEvent.tournamentType || correctionBusy
                ? styles.disabled
                : null,
            ]}
          >
            {previewMutation.isPending ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <Feather name="eye" size={16} color={colors.primaryForeground} />
            )}
            <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
              {previewMutation.isPending ? 'Änderung wird geprüft …' : 'Änderung prüfen'}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {correctionPreview ? (
        <View
          testID="tournament-type-correction-preview"
          style={[styles.preview, { borderColor: colors.primary, backgroundColor: colors.accent }]}
        >
          <Text style={[styles.cardTitle, { color: colors.foreground }]}>Korrekturvorschau</Text>
          <Text allowFontScaling style={[styles.cardCopy, { color: colors.foreground }]}>
            {correctionPreview.title}
          </Text>
          <Text allowFontScaling style={[styles.correctionChange, { color: colors.foreground }]}>
            Bisher: {correctionPreview.previousTournamentType}
          </Text>
          <Text allowFontScaling style={[styles.correctionChange, { color: colors.foreground }]}>
            Neu: {correctionPreview.tournamentType}
          </Text>
          <Text allowFontScaling selectable style={[styles.eventMeta, { color: colors.mutedForeground }]}>
            Termin-ID: {'\u2068'}{correctionPreview.eventId}{'\u2069'}
          </Text>
          <Pressable
            accessibilityRole="button"
            testID="correction-save-button"
            disabled={saveMutation.isPending}
            onPress={saveStoredEventCorrection}
            style={[
              styles.primaryButton,
              { backgroundColor: colors.primary },
              saveMutation.isPending ? styles.disabled : null,
            ]}
          >
            {saveMutation.isPending ? (
              <ActivityIndicator size="small" color={colors.primaryForeground} />
            ) : (
              <Feather name="check" size={16} color={colors.primaryForeground} />
            )}
            <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
              {saveMutation.isPending ? 'Speichere Korrektur …' : 'Korrektur speichern'}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderWidth: 1, borderRadius: 18, padding: 16 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 },
  heading: { flex: 1 },
  sectionTitle: { fontSize: 16, fontWeight: '700' },
  cardTitle: { fontSize: 16, fontWeight: '700' },
  cardCopy: { fontSize: 12, lineHeight: 17, marginTop: 5 },
  searchInput: { minHeight: 46, borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, fontSize: 14, marginTop: 14 },
  secondaryButton: { minHeight: 44, borderWidth: 1, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 15 },
  secondaryButtonText: { fontSize: 13, fontWeight: '700' },
  disabled: { opacity: 0.5 },
  messageBox: { borderWidth: 1, borderRadius: 13, padding: 13, flexDirection: 'row', gap: 9, alignItems: 'flex-start', marginTop: 12 },
  messageText: { flex: 1, fontSize: 12, lineHeight: 18 },
  loadingState: { minHeight: 54, flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 12 },
  detailCopy: { fontSize: 11, lineHeight: 16, marginTop: 8 },
  results: { gap: 8, marginTop: 14 },
  event: { minHeight: 76, flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderRadius: 12, padding: 11 },
  eventCopy: { flex: 1, gap: 3 },
  eventTitle: { fontSize: 12, fontWeight: '700' },
  eventMeta: { fontSize: 10, marginTop: 4 },
  eventId: { fontSize: 10, lineHeight: 15, writingDirection: 'auto' },
  editor: { gap: 10, borderTopWidth: StyleSheet.hairlineWidth, marginTop: 15, paddingTop: 14 },
  types: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  type: { minHeight: 42, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 12 },
  typeText: { fontSize: 13, fontWeight: '700' },
  primaryButton: { minHeight: 48, borderRadius: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 9, marginTop: 12, paddingHorizontal: 14 },
  primaryButtonText: { fontSize: 13, fontWeight: '800' },
  preview: { borderWidth: 1, borderRadius: 13, padding: 12, marginTop: 12 },
  correctionChange: { fontSize: 13, lineHeight: 19, fontWeight: '700', marginTop: 5 },
});
