import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

let client: SupabaseClient | null = null;
export const MHT_IMPORT_HISTORY_LIMIT = 20;
const MHT_IMPORT_HISTORY_QUERY_TIMEOUT_MS = 10_000;
const mhtImportHistoryDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => {
    const parsed = new Date(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
  });
const mhtImportHistoryEntrySchema = z.object({
  id: z.number().int().nonnegative(),
  importedAt: z.string().datetime({ offset: true }),
  adminUserId: z.string().uuid(),
  adminEmail: z.string().email(),
  sourceHint: z.string().nullable(),
  startDate: mhtImportHistoryDateSchema.nullable(),
  endDate: mhtImportHistoryDateSchema.nullable(),
  insertedCount: z.number().int().nonnegative(),
  updatedCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  skippedWarningCount: z.number().int().nonnegative().nullable(),
  skippedPastCount: z.number().int().nonnegative().nullable(),
  skippedInvalidCount: z.number().int().nonnegative().nullable(),
  skippedCards: z.array(z.object({
    id: z.string().nullable(),
    title: z.string().nullable(),
    reason: z.string(),
  }).strict()),
}).strict();

export interface MhtImportEvent {
  id: string;
  title: string;
  region: string;
  game_mode: string;
  game_ruleset: string | null;
  tournament_series: string | null;
  team_format: string;
  tournament_type: string;
  category: string;
  start_time: string;
  end_time: string;
  description: string;
  poster_url: string | null;
  is_featured: boolean;
  review_warnings: string[];
  review_notes?: string[];
}

export interface ExistingMhtEvent {
  title: string;
  game_mode: string;
  game_ruleset: string | null;
  tournament_series: string | null;
  team_format: string;
  tournament_type: string;
  category: string;
  start_time: string;
  end_time: string;
}

export const ALLOWED_TOURNAMENT_TYPES = [
  "FNCS",
  "Cash Cup",
  "Ranked Cup",
  "Community",
] as const;

export type TournamentType = (typeof ALLOWED_TOURNAMENT_TYPES)[number];

export interface EventTournamentTypeRecord {
  id: string;
  title: string;
  tournament_type: TournamentType;
}

export interface TournamentTypeCorrectionSearchEvent {
  id: string;
  title: string;
  region: string;
  start_time: string;
  tournament_type: TournamentType;
}

export class TournamentTypeCorrectionError extends Error {
  constructor() {
    super("Die Turnierart konnte nicht geändert werden.");
    this.name = "TournamentTypeCorrectionError";
  }
}

export class TournamentTypeCorrectionSearchError extends Error {
  constructor() {
    super("Gespeicherte Termine konnten nicht gesucht werden.");
    this.name = "TournamentTypeCorrectionSearchError";
  }
}

export class TournamentTypeCorrectionLogError extends Error {
  constructor() {
    super("Die Turnierart konnte nicht gemeinsam mit dem Änderungsprotokoll gespeichert werden.");
    this.name = "TournamentTypeCorrectionLogError";
  }
}

export interface TournamentTypeCorrectionHistoryEntry {
  id: number;
  eventId: string;
  eventTitle: string;
  previousTournamentType: TournamentType;
  tournamentType: TournamentType;
  adminUserId: string;
  adminEmail: string;
  correctedAt: string;
}

export function isMissingEventMetadataColumns(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { code?: unknown; message?: unknown; details?: unknown };
  if (candidate.code !== "42703") return false;
  const diagnostic = `${candidate.message ?? ""} ${candidate.details ?? ""}`;
  return /game_ruleset|tournament_series/.test(diagnostic);
}

export class EventMetadataMigrationRequiredError extends Error {
  constructor() {
    super("Die Datenbank benötigt zuerst die Migration für Turnierserie und Regelwerk.");
    this.name = "EventMetadataMigrationRequiredError";
  }
}

export function getMhtEventChanges(
  event: Pick<
    MhtImportEvent,
    | "title"
    | "game_mode"
    | "game_ruleset"
    | "tournament_series"
    | "team_format"
    | "tournament_type"
    | "category"
    | "start_time"
    | "end_time"
  >,
  existing: ExistingMhtEvent | null,
): {
  previousTitle: string | null;
  previousGameMode: string | null;
  previousGameRuleset: string | null;
  previousTournamentSeries: string | null;
  previousTeamFormat: string | null;
  previousTournamentType: string | null;
  previousCategory: string | null;
  previousStartTime: string | null;
  previousEndTime: string | null;
} {
  if (!existing) {
    return {
      previousTitle: null,
      previousGameMode: null,
      previousGameRuleset: null,
      previousTournamentSeries: null,
      previousTeamFormat: null,
      previousTournamentType: null,
      previousCategory: null,
      previousStartTime: null,
      previousEndTime: null,
    };
  }

  return {
    previousTitle: existing.title === event.title ? null : existing.title,
    previousGameMode: existing.game_mode === event.game_mode ? null : existing.game_mode,
    previousGameRuleset: existing.game_ruleset === event.game_ruleset
      ? null
      : existing.game_ruleset ?? "Nicht angegeben",
    previousTournamentSeries: existing.tournament_series === event.tournament_series
      ? null
      : existing.tournament_series ?? "Keine",
    previousTeamFormat: existing.team_format === event.team_format ? null : existing.team_format,
    previousTournamentType: existing.tournament_type === event.tournament_type
      ? null
      : existing.tournament_type,
    previousCategory: existing.category === event.category ? null : existing.category,
    previousStartTime: Date.parse(existing.start_time) === Date.parse(event.start_time)
      ? null
      : existing.start_time,
    previousEndTime: Date.parse(existing.end_time) === Date.parse(event.end_time)
      ? null
      : existing.end_time,
  };
}

export interface MhtImportHistoryEntry {
  id: number;
  importedAt: string;
  adminUserId: string;
  adminEmail: string;
  sourceHint: string | null;
  startDate: string | null;
  endDate: string | null;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  skippedWarningCount: number | null;
  skippedPastCount: number | null;
  skippedInvalidCount: number | null;
  skippedCards: MhtImportSkippedCard[];
}

export interface MhtImportSkippedCard {
  id: string | null;
  title: string | null;
  reason: string;
}

export interface MhtImportHistoryInput {
  adminUserId: string;
  adminEmail: string;
  sourceHint: string | null;
  startDate: string;
  endDate: string;
  insertedCount: number;
  updatedCount: number;
  skippedCount: number;
  skippedWarningCount: number;
  skippedPastCount: number;
  skippedInvalidCount: number;
  skippedCards: MhtImportSkippedCard[];
}

export type MhtImportCommitHistoryInput = Omit<
  MhtImportHistoryInput,
  "insertedCount" | "updatedCount"
> & {
  idempotencyKey?: string | null;
};

export interface MhtImportCommitResult {
  insertedCount: number;
  updatedCount: number;
}

export class ImportHistoryWriteError extends Error {
  constructor() {
    super("Der Import wurde gespeichert, aber die Historie konnte nicht geschrieben werden.");
    this.name = "ImportHistoryWriteError";
  }
}

export class MhtImportTransactionError extends Error {
  constructor() {
    super("Der Import konnte nicht gemeinsam mit der Historie gespeichert werden.");
    this.name = "MhtImportTransactionError";
  }
}

export class MhtImportDuplicateEventError extends Error {
  constructor() {
    super(
      "Die geprüfte Importdatei enthält dieselbe Event-/Rundenkennung mehrfach. Der Import wurde abgelehnt; es wurden keine Termine oder Historieneinträge übernommen.",
    );
    this.name = "MhtImportDuplicateEventError";
  }
}

const SUPABASE_API_PATH_SUFFIX = /\/(?:auth|rest|storage|functions)\/v1$/i;

export function normalizeSupabaseBaseUrl(value: string): string {
  const withoutTrailingSlashes = value.trim().replace(/\/+$/, "");
  return withoutTrailingSlashes.replace(SUPABASE_API_PATH_SUFFIX, "");
}

export function getSupabaseAdmin(): SupabaseClient {
  if (client) return client;

  const configuredUrl = process.env["SUPABASE_URL"];
  const serviceRoleKey = process.env["SUPABASE_SERVICE_ROLE_KEY"];
  if (!configuredUrl || !serviceRoleKey) {
    throw new Error("SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY müssen gesetzt sein.");
  }

  const url = normalizeSupabaseBaseUrl(configuredUrl);
  client = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return client;
}

export async function getEventTournamentType(
  eventId: string,
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<EventTournamentTypeRecord | null> {
  const { data, error } = await admin
    .from("fortnite_events")
    .select("id, title, tournament_type")
    .eq("id", eventId)
    .maybeSingle();

  if (error) throw new TournamentTypeCorrectionError();
  return data as EventTournamentTypeRecord | null;
}

export async function searchTournamentTypeCorrectionEvents(
  query: string,
  limit = 20,
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<TournamentTypeCorrectionSearchEvent[]> {
  const normalizedQuery = query.trim();
  const escapedQuery = normalizedQuery.replace(/[\\%_]/g, (character) => `\\${character}`);
  const selection = "id, title, region, start_time, tournament_type";
  const [exactMatch, titleMatches] = await Promise.all([
    admin
      .from("fortnite_events")
      .select(selection)
      .eq("id", normalizedQuery)
      .limit(1),
    admin
      .from("fortnite_events")
      .select(selection)
      .ilike("title", `%${escapedQuery}%`)
      .order("start_time", { ascending: false })
      .limit(limit),
  ]);

  if (exactMatch.error || titleMatches.error) {
    throw new TournamentTypeCorrectionSearchError();
  }

  const uniqueEvents = new Map<string, TournamentTypeCorrectionSearchEvent>();
  for (const event of [...(exactMatch.data ?? []), ...(titleMatches.data ?? [])]) {
    uniqueEvents.set(event.id, event as TournamentTypeCorrectionSearchEvent);
    if (uniqueEvents.size >= limit) break;
  }
  return [...uniqueEvents.values()];
}

export async function updateEventTournamentType(
  input: {
    eventId: string;
    expectedTournamentType: TournamentType;
    tournamentType: TournamentType;
    adminUserId: string;
    adminEmail: string;
  },
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<boolean> {
  const { data, error } = await admin.rpc("correct_event_tournament_type", {
    p_event_id: input.eventId,
    p_expected_tournament_type: input.expectedTournamentType,
    p_tournament_type: input.tournamentType,
    p_admin_user_id: input.adminUserId,
    p_admin_email: input.adminEmail,
  });

  if (error) throw new TournamentTypeCorrectionLogError();
  return data !== null && data.length > 0;
}

export async function listRecentTournamentTypeCorrections(
  limit = 50,
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<TournamentTypeCorrectionHistoryEntry[]> {
  const { data, error } = await admin
    .from("admin_tournament_type_correction_history")
    .select("id, event_id, event_title, previous_tournament_type, tournament_type, admin_user_id, admin_email, corrected_at")
    .order("corrected_at", { ascending: false })
    .limit(limit);
  if (error) {
    throw new Error("Das Änderungsprotokoll für Turnierarten konnte nicht geladen werden.");
  }
  return (data ?? []).map((row) => ({
    id: row.id,
    eventId: row.event_id,
    eventTitle: row.event_title,
    previousTournamentType: row.previous_tournament_type,
    tournamentType: row.tournament_type,
    adminUserId: row.admin_user_id,
    adminEmail: row.admin_email,
    correctedAt: row.corrected_at,
  }));
}

export function buildMhtEventUpsertRows(events: MhtImportEvent[]) {
  return events
    .filter((event) => event.review_warnings.length === 0)
    .map((event) => ({
      id: event.id,
      title: event.title,
      region: event.region,
      game_mode: event.game_mode,
      game_ruleset: event.game_ruleset,
      tournament_series: event.tournament_series,
      team_format: event.team_format,
      tournament_type: event.tournament_type,
      category: event.category,
      start_time: event.start_time,
      end_time: event.end_time,
      updated_at: new Date().toISOString(),
    }));
}

function assertUniqueMhtEventIds(rows: ReturnType<typeof buildMhtEventUpsertRows>): void {
  const seenIds = new Set<string>();
  for (const row of rows) {
    if (seenIds.has(row.id)) {
      throw new MhtImportDuplicateEventError();
    }
    seenIds.add(row.id);
  }
}

export async function upsertMhtEvents(
  events: MhtImportEvent[],
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<void> {
  const rows = buildMhtEventUpsertRows(events);
  if (rows.length === 0) return;
  assertUniqueMhtEventIds(rows);

  const { error } = await admin
    .from("fortnite_events")
    .upsert(rows, { onConflict: "id", defaultToNull: false });
  if (error) {
    if (isMissingEventMetadataColumns(error)) {
      throw new EventMetadataMigrationRequiredError();
    }
    // Do not expose provider error payloads, which may contain sensitive values.
    throw new Error("Die geprüften Termine konnten nicht gespeichert werden.");
  }
}

export async function recordMhtImportHistory(
  input: MhtImportHistoryInput,
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<void> {
  const { error } = await admin
    .from("admin_import_history")
    .insert({
      admin_user_id: input.adminUserId,
      admin_email: input.adminEmail,
      source_hint: input.sourceHint,
      start_date: input.startDate,
      end_date: input.endDate,
      inserted_count: input.insertedCount,
      updated_count: input.updatedCount,
      skipped_count: input.skippedCount,
      skipped_warning_count: input.skippedWarningCount,
      skipped_past_count: input.skippedPastCount,
      skipped_invalid_count: input.skippedInvalidCount,
      skipped_cards: input.skippedCards,
    });
  if (error) {
    throw new ImportHistoryWriteError();
  }
}

export async function commitMhtImport(
  events: MhtImportEvent[],
  history: MhtImportCommitHistoryInput,
  admin: SupabaseClient = getSupabaseAdmin(),
): Promise<MhtImportCommitResult> {
  const rows = buildMhtEventUpsertRows(events);
  if (rows.length === 0) {
    throw new MhtImportTransactionError();
  }
  assertUniqueMhtEventIds(rows);

  const { data, error } = await admin.rpc("commit_mht_import", {
    p_events: rows,
    p_history: {
      admin_user_id: history.adminUserId,
      admin_email: history.adminEmail,
      source_hint: history.sourceHint,
      ...(history.idempotencyKey ? { idempotency_key: history.idempotencyKey } : {}),
      start_date: history.startDate,
      end_date: history.endDate,
      skipped_count: history.skippedCount,
      skipped_warning_count: history.skippedWarningCount,
      skipped_past_count: history.skippedPastCount,
      skipped_invalid_count: history.skippedInvalidCount,
      skipped_cards: history.skippedCards,
    },
  });
  if (error) {
    if (isMissingEventMetadataColumns(error)) {
      throw new EventMetadataMigrationRequiredError();
    }
    throw new MhtImportTransactionError();
  }

  if (
    !data
    || typeof data !== "object"
    || !Number.isInteger(data.inserted_count)
    || !Number.isInteger(data.updated_count)
    || data.inserted_count < 0
    || data.updated_count < 0
    || data.inserted_count + data.updated_count !== rows.length
  ) {
    throw new MhtImportTransactionError();
  }

  return {
    insertedCount: data.inserted_count,
    updatedCount: data.updated_count,
  };
}

export async function listRecentMhtImports(
  limit = MHT_IMPORT_HISTORY_LIMIT,
  admin: SupabaseClient = getSupabaseAdmin(),
  dateRange?: { startDate: string; endDate: string },
  timeoutMs = MHT_IMPORT_HISTORY_QUERY_TIMEOUT_MS,
): Promise<MhtImportHistoryEntry[]> {
  let query = admin
    .from("admin_import_history")
    .select("id, imported_at, admin_user_id, admin_email, source_hint, start_date, end_date, inserted_count, updated_count, skipped_count, skipped_warning_count, skipped_past_count, skipped_invalid_count, skipped_cards")
  if (dateRange) {
    // An inclusive overlap excludes legacy rows whose saved period is NULL.
    query = query
      .lte("start_date", dateRange.endDate)
      .gte("end_date", dateRange.startDate);
  }
  const { data, error } = await query
    .order("imported_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit)
    .abortSignal(AbortSignal.timeout(timeoutMs));
  if (
    error
    || !Array.isArray(data)
    || data.some((row) => !row || typeof row !== "object" || Array.isArray(row))
  ) {
    throw new Error("Die Importhistorie konnte nicht geladen werden.");
  }
  const entries = data.map((row) => ({
    id: row.id,
    importedAt: row.imported_at,
    adminUserId: row.admin_user_id,
    adminEmail: row.admin_email,
    sourceHint: row.source_hint,
    // Rows created before the import-period migration remain readable.
    startDate: row.start_date ?? null,
    endDate: row.end_date ?? null,
    insertedCount: row.inserted_count,
    updatedCount: row.updated_count,
    skippedCount: row.skipped_count,
    // Older rows predate the breakdown and keep NULL for these columns.
    skippedWarningCount: row.skipped_warning_count ?? null,
    skippedPastCount: row.skipped_past_count ?? null,
    skippedInvalidCount: row.skipped_invalid_count ?? null,
    skippedCards: row.skipped_cards ?? [],
  }));
  const validation = z.array(mhtImportHistoryEntrySchema).safeParse(entries);
  if (!validation.success) {
    throw new Error("Die Importhistorie konnte nicht geladen werden.");
  }
  return validation.data;
}
