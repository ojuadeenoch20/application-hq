import type { ServiceSupabaseClient } from "@/lib/supabase/server";
import {
  discoveredApplicationTitle,
  discoveredNextAction,
  groupDiscoveryCandidates,
  normalizeLookbackDays,
  planDiscovery,
  type DiscoveryCandidate,
  type ExistingDiscovery,
} from "./discovery";
import type { SyncStore } from "./sync";
import type {
  ApplicationRecord,
  ApplicationStatus,
  EmailDerivedStatus,
  PlannedEmailEvent,
  SyncPlan,
  UserGmailSettings,
} from "./types";
import { DEFAULT_SETTINGS } from "./types";

/**
 * Supabase persistence for the Gmail integration.
 *
 * IMPORTANT: every function here takes the SERVICE-ROLE client, which
 * bypasses Row Level Security. That is required for the token table
 * (revoked from anon/authenticated so tokens can never be read from the
 * browser — see supabase/schema.sql), and it means every single query
 * below MUST scope by the authenticated user's id, which callers obtain
 * from the session (lib/supabase/server.getAuthenticatedUser), never
 * from request input.
 *
 * Stored email data is metadata only: sender, subject, truncated snippet,
 * dates, and parser output. No message bodies, no raw tokens (encrypted
 * ciphertext only), and nothing here logs email content or tokens.
 */

export interface GmailConnectionRow {
  id: string;
  user_id: string;
  gmail_address: string | null;
  encrypted_access_token: string;
  encrypted_refresh_token: string | null;
  token_expires_at: string | null;
  scopes: string;
  connected_at: string;
  last_synced_at: string | null;
}

function truncate(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

function throwIfError(error: { message: string } | null, context: string): void {
  if (error) throw new Error(`${context}: ${error.message}`);
}

// ---------------------------------------------------------------- settings

export async function getSettings(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<UserGmailSettings> {
  let { data, error } = await db
    .from("user_settings")
    .select(
      "auto_apply_enabled, auto_apply_threshold, retention_days, lookback_days",
    )
    .eq("user_id", userId)
    .maybeSingle();
  if (error && /lookback_days/.test(error.message)) {
    // Pre-migration database (002 not run yet): fall back to defaults
    // rather than breaking sync; lookback simply stays at 15 days.
    ({ data, error } = await db
      .from("user_settings")
      .select("auto_apply_enabled, auto_apply_threshold, retention_days")
      .eq("user_id", userId)
      .maybeSingle());
  }
  throwIfError(error, "Failed to load settings");
  if (!data) return { ...DEFAULT_SETTINGS };
  return {
    autoApplyEnabled: Boolean(data.auto_apply_enabled),
    autoApplyThreshold: Number(data.auto_apply_threshold),
    retentionDays: Number(data.retention_days),
    lookbackDays: normalizeLookbackDays(
      (data as Record<string, unknown>).lookback_days,
    ),
  };
}

export async function updateSettings(
  db: ServiceSupabaseClient,
  userId: string,
  patch: Partial<UserGmailSettings>,
): Promise<UserGmailSettings> {
  const current = await getSettings(db, userId);
  const next: UserGmailSettings = {
    autoApplyEnabled: patch.autoApplyEnabled ?? current.autoApplyEnabled,
    autoApplyThreshold: Math.min(
      1,
      Math.max(0.5, patch.autoApplyThreshold ?? current.autoApplyThreshold),
    ),
    retentionDays: Math.min(
      3650,
      Math.max(30, Math.round(patch.retentionDays ?? current.retentionDays)),
    ),
    lookbackDays: normalizeLookbackDays(
      patch.lookbackDays ?? current.lookbackDays,
    ),
  };
  const { error } = await db.from("user_settings").upsert(
    {
      user_id: userId,
      auto_apply_enabled: next.autoApplyEnabled,
      auto_apply_threshold: next.autoApplyThreshold,
      retention_days: next.retentionDays,
      lookback_days: next.lookbackDays,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  throwIfError(error, "Failed to save settings");
  return next;
}

// -------------------------------------------------------------- connection

export async function getConnection(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<GmailConnectionRow | null> {
  const { data, error } = await db
    .from("gmail_connections")
    .select("*")
    .eq("user_id", userId)
    .maybeSingle();
  throwIfError(error, "Failed to load Gmail connection");
  return (data as GmailConnectionRow | null) ?? null;
}

export async function upsertConnection(
  db: ServiceSupabaseClient,
  userId: string,
  args: {
    gmailAddress: string | null;
    encryptedAccessToken: string;
    encryptedRefreshToken: string | null;
    tokenExpiresAt: string;
    scopes: string;
  },
): Promise<void> {
  const { error } = await db.from("gmail_connections").upsert(
    {
      user_id: userId,
      gmail_address: args.gmailAddress,
      encrypted_access_token: args.encryptedAccessToken,
      // Keep an existing refresh token if Google didn't send a new one:
      // handled by the caller merging before encrypting.
      encrypted_refresh_token: args.encryptedRefreshToken,
      token_expires_at: args.tokenExpiresAt,
      scopes: args.scopes,
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "user_id" },
  );
  throwIfError(error, "Failed to save Gmail connection");
}

export async function updateConnectionTokens(
  db: ServiceSupabaseClient,
  userId: string,
  args: {
    encryptedAccessToken: string;
    encryptedRefreshToken: string | null;
    tokenExpiresAt: string;
  },
): Promise<void> {
  const { error } = await db
    .from("gmail_connections")
    .update({
      encrypted_access_token: args.encryptedAccessToken,
      encrypted_refresh_token: args.encryptedRefreshToken,
      token_expires_at: args.tokenExpiresAt,
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId);
  throwIfError(error, "Failed to refresh Gmail tokens");
}

export async function markSynced(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<void> {
  await db
    .from("gmail_connections")
    .update({ last_synced_at: new Date().toISOString() })
    .eq("user_id", userId);
}

export async function deleteConnection(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<void> {
  const { error } = await db
    .from("gmail_connections")
    .delete()
    .eq("user_id", userId);
  throwIfError(error, "Failed to delete Gmail connection");
}

// ------------------------------------------------------------------- sync

export function createSyncStore(db: ServiceSupabaseClient): SyncStore {
  return {
    async listApplications(userId) {
      const { data, error } = await db
        .from("applications")
        .select("id, user_id, title, organization, category, status, deadline, next_action")
        .eq("user_id", userId);
      throwIfError(error, "Failed to load applications");
      return (data ?? []).map(
        (row: Record<string, unknown>): ApplicationRecord => ({
          id: String(row.id),
          userId: String(row.user_id),
          title: String(row.title),
          organization: String(row.organization),
          category: row.category ? String(row.category) : undefined,
          status: row.status as ApplicationStatus,
          deadline: (row.deadline as string | null) ?? null,
          nextAction: (row.next_action as string | null) ?? null,
        }),
      );
    },

    async listExistingMessageIds(userId) {
      const { data, error } = await db
        .from("email_events")
        .select("gmail_message_id")
        .eq("user_id", userId)
        .limit(5000);
      throwIfError(error, "Failed to load existing email events");
      return new Set(
        (data ?? []).map((row: { gmail_message_id: string }) =>
          String(row.gmail_message_id),
        ),
      );
    },

    getSettings: (userId) => getSettings(db, userId),

    async applyPlan(userId, plan: SyncPlan, options) {
      const source = options.demo ? "demo" : "gmail";

      const rows = plan.events.map(({ email, parsed, match, combinedConfidence, decision }) => ({
        user_id: userId,
        gmail_message_id: email.gmailMessageId,
        thread_id: email.threadId ?? null,
        sender: truncate(email.from, 200),
        subject: truncate(email.subject, 300),
        snippet: truncate(email.snippet, 280),
        received_at: email.receivedAt,
        parsed_company: parsed.company ? truncate(parsed.company, 120) : null,
        parsed_role: parsed.role ? truncate(parsed.role, 160) : null,
        proposed_status: parsed.status,
        parse_confidence: parsed.parseConfidence,
        match_confidence: match?.matchConfidence ?? null,
        combined_confidence: combinedConfidence,
        application_id: match?.application.id ?? null,
        decision,
        source,
        signals: parsed.signals,
        extracted_date: parsed.extractedDate,
      }));

      // Idempotent insert: unique(user_id, gmail_message_id) + ignore
      // duplicates means a repeated/concurrent sync inserts nothing new,
      // and only genuinely inserted rows come back for follow-up writes.
      const { data: inserted, error } =
        rows.length === 0
          ? { data: [], error: null }
          : await db
              .from("email_events")
              .upsert(rows, {
                onConflict: "user_id,gmail_message_id",
                ignoreDuplicates: true,
              })
              .select("id, gmail_message_id");
      throwIfError(error, "Failed to store email events");

      const insertedByMessageId = new Map<string, string>(
        (inserted ?? []).map((row: { id: string; gmail_message_id: string }) => [
          String(row.gmail_message_id),
          String(row.id),
        ]),
      );

      let suggestionsCreated = 0;
      let autoApplied = 0;
      let unmatched = 0;

      for (const event of plan.events) {
        const emailEventId = insertedByMessageId.get(event.email.gmailMessageId);
        if (!emailEventId) continue; // duplicate: already processed earlier
        const { parsed, match, decision } = event;
        if (!match || !parsed.status) {
          unmatched += 1;
          continue;
        }

        const summary = `${source === "demo" ? "Demo email" : "Email"} from ${
          parsed.company ?? "sender"
        } suggests status "${parsed.status}"`;

        if (decision === "suggest") {
          const { error: suggestionError } = await db
            .from("suggested_updates")
            .upsert(
              {
                user_id: userId,
                email_event_id: emailEventId,
                application_id: match.application.id,
                previous_status: match.application.status,
                proposed_status: parsed.status,
                confidence: event.combinedConfidence,
                reason: truncate(match.reasons.join("; ") || summary, 500),
                status: "pending",
              },
              { onConflict: "email_event_id", ignoreDuplicates: true },
            );
          throwIfError(suggestionError, "Failed to create suggestion");
          suggestionsCreated += 1;
          await insertActivity(db, {
            userId,
            applicationId: match.application.id,
            emailEventId,
            source,
            eventType: "suggestion_created",
            fromStatus: match.application.status,
            toStatus: parsed.status,
            summary,
            gmailMessageId: event.email.gmailMessageId,
          });
        } else if (decision === "auto_apply") {
          // Guard on the expected previous status so a concurrent manual
          // edit is never silently overwritten.
          const { data: updated, error: updateError } = await db
            .from("applications")
            .update({
              status: parsed.status,
              updated_at: new Date().toISOString(),
            })
            .eq("id", match.application.id)
            .eq("user_id", userId)
            .eq("status", match.application.status)
            .select("id");
          throwIfError(updateError, "Failed to auto-apply status");
          const applied = (updated ?? []).length > 0;

          await db.from("suggested_updates").upsert(
            {
              user_id: userId,
              email_event_id: emailEventId,
              application_id: match.application.id,
              previous_status: match.application.status,
              proposed_status: parsed.status,
              confidence: event.combinedConfidence,
              reason: truncate(match.reasons.join("; ") || summary, 500),
              status: applied ? "auto_applied" : "pending",
              resolved_at: applied ? new Date().toISOString() : null,
            },
            { onConflict: "email_event_id", ignoreDuplicates: true },
          );
          if (applied) {
            autoApplied += 1;
            await insertActivity(db, {
              userId,
              applicationId: match.application.id,
              emailEventId,
              source,
              eventType: "status_auto_applied",
              fromStatus: match.application.status,
              toStatus: parsed.status,
              summary: `${summary} (auto-applied, confidence ${event.combinedConfidence.toFixed(2)})`,
              gmailMessageId: event.email.gmailMessageId,
            });
          } else {
            // Status changed under us: fall back to asking the user.
            suggestionsCreated += 1;
          }
        } else if (decision === "record_only") {
          await insertActivity(db, {
            userId,
            applicationId: match.application.id,
            emailEventId,
            source,
            eventType: "email_detected",
            fromStatus: match.application.status,
            toStatus: parsed.status,
            summary,
            gmailMessageId: event.email.gmailMessageId,
          });
        }
      }

      // Auto-discovery: unmatched recruiting email (including events
      // stored by earlier syncs, so enabling this feature backfills)
      // becomes "found in your inbox" suggestions. Nothing is added to
      // the tracker until the user approves.
      const discovered = await discoverApplications(db, userId, {
        source,
        lookbackDays: options.lookbackDays,
      }).catch((error: unknown) => {
        // Migration 002 not run yet: status sync must keep working;
        // discovery simply stays off until the table exists.
        const message = error instanceof Error ? error.message : "";
        if (/suggested_applications|lookback_days/.test(message) &&
            /does not exist|schema cache|Could not find/i.test(message)) {
          console.error(
            "[gmail:discovery] suggested_applications missing; run migration 002",
          );
          return { created: 0, updated: 0, suppressed: 0 };
        }
        throw error;
      });

      return {
        newEvents: insertedByMessageId.size,
        suggestionsCreated,
        autoApplied,
        unmatched,
        discoveredCreated: discovered.created,
        discoveredUpdated: discovered.updated,
      };
    },
  };
}

export async function insertActivity(
  db: ServiceSupabaseClient,
  args: {
    userId: string;
    applicationId: string;
    emailEventId: string | null;
    source: "manual" | "gmail" | "demo" | "system";
    eventType: string;
    fromStatus: string | null;
    toStatus: string | null;
    summary: string;
    gmailMessageId: string | null;
  },
): Promise<void> {
  const { error } = await db.from("application_activity").insert({
    user_id: args.userId,
    application_id: args.applicationId,
    email_event_id: args.emailEventId,
    source: args.source,
    event_type: args.eventType,
    from_status: args.fromStatus,
    to_status: args.toStatus,
    summary: truncate(args.summary, 400),
    gmail_message_id: args.gmailMessageId,
  });
  throwIfError(error, "Failed to record activity");
}

// ------------------------------------------------------------- suggestions

export async function listPendingSuggestions(
  db: ServiceSupabaseClient,
  userId: string,
) {
  const { data, error } = await db
    .from("suggested_updates")
    .select(
      "id, previous_status, proposed_status, confidence, reason, status, created_at, " +
        "application:applications(id, title, organization, status), " +
        "email_event:email_events(id, sender, subject, snippet, received_at, parsed_company, parsed_role, source, gmail_message_id)",
    )
    .eq("user_id", userId)
    .eq("status", "pending")
    .order("created_at", { ascending: false })
    .limit(100);
  throwIfError(error, "Failed to load suggestions");
  return data ?? [];
}

export async function resolveSuggestion(
  db: ServiceSupabaseClient,
  userId: string,
  suggestionId: string,
  action: "approve" | "reject",
): Promise<{ status: string; applicationId: string; proposedStatus: string }> {
  const { data: suggestion, error } = await db
    .from("suggested_updates")
    .select("id, application_id, email_event_id, previous_status, proposed_status, status")
    .eq("id", suggestionId)
    .eq("user_id", userId)
    .maybeSingle();
  throwIfError(error, "Failed to load suggestion");
  if (!suggestion) throw new Error("Suggestion not found.");
  if (suggestion.status !== "pending") {
    throw new Error(`Suggestion has already been ${suggestion.status}.`);
  }

  const { data: application, error: appError } = await db
    .from("applications")
    .select("id, status")
    .eq("id", suggestion.application_id)
    .eq("user_id", userId)
    .maybeSingle();
  throwIfError(appError, "Failed to load application");
  if (!application) throw new Error("Application not found.");

  const { data: emailEvent } = await db
    .from("email_events")
    .select("source, gmail_message_id")
    .eq("id", suggestion.email_event_id)
    .eq("user_id", userId)
    .maybeSingle();
  const source = emailEvent?.source === "demo" ? "demo" : "gmail";

  if (action === "approve") {
    const { error: updateError } = await db
      .from("applications")
      .update({
        status: suggestion.proposed_status,
        updated_at: new Date().toISOString(),
      })
      .eq("id", suggestion.application_id)
      .eq("user_id", userId);
    throwIfError(updateError, "Failed to update application status");
  }

  const resolvedStatus = action === "approve" ? "approved" : "rejected";
  const { error: resolveError } = await db
    .from("suggested_updates")
    .update({ status: resolvedStatus, resolved_at: new Date().toISOString() })
    .eq("id", suggestionId)
    .eq("user_id", userId)
    .eq("status", "pending");
  throwIfError(resolveError, "Failed to resolve suggestion");

  await insertActivity(db, {
    userId,
    applicationId: suggestion.application_id,
    emailEventId: suggestion.email_event_id,
    source,
    eventType: action === "approve" ? "suggestion_approved" : "suggestion_rejected",
    fromStatus: application.status,
    toStatus: action === "approve" ? suggestion.proposed_status : application.status,
    summary:
      action === "approve"
        ? `Approved email-suggested status "${suggestion.proposed_status}"`
        : `Rejected email-suggested status "${suggestion.proposed_status}"`,
    gmailMessageId: emailEvent?.gmail_message_id ?? null,
  });

  return {
    status: resolvedStatus,
    applicationId: suggestion.application_id,
    proposedStatus: suggestion.proposed_status,
  };
}

// -------------------------------------------------------- activity / data

export async function listActivity(
  db: ServiceSupabaseClient,
  userId: string,
  applicationId?: string,
) {
  let query = db
    .from("application_activity")
    .select(
      "id, application_id, source, event_type, from_status, to_status, summary, gmail_message_id, created_at",
    )
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (applicationId) query = query.eq("application_id", applicationId);
  const { data, error } = await query;
  throwIfError(error, "Failed to load activity");
  return data ?? [];
}

/** Delete email-event metadata older than the user's retention window. */
export async function applyRetention(
  db: ServiceSupabaseClient,
  userId: string,
  retentionDays: number,
): Promise<number> {
  const cutoff = new Date(
    Date.now() - retentionDays * 86_400_000,
  ).toISOString();
  const { data, error } = await db
    .from("email_events")
    .delete()
    .eq("user_id", userId)
    .eq("source", "gmail") // demo rows are removed via delete-data instead
    .lt("received_at", cutoff)
    .select("id");
  throwIfError(error, "Failed to apply retention policy");
  return (data ?? []).length;
}

/**
 * Delete ALL Gmail-derived data for the user: connection (encrypted
 * tokens), email events, suggestions, and gmail/demo activity entries.
 * Applications themselves are untouched. Caller should revoke the Google
 * token first (best-effort) — see the delete-data route.
 */
export async function deleteAllGmailData(
  db: ServiceSupabaseClient,
  userId: string,
): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  const deletions: [string, () => PromiseLike<{ data: unknown; error: { message: string } | null }>][] = [
    [
      "activity",
      () =>
        db
          .from("application_activity")
          .delete()
          .eq("user_id", userId)
          .in("source", ["gmail", "demo"])
          .select("id"),
    ],
    [
      "suggestions",
      () =>
        db.from("suggested_updates").delete().eq("user_id", userId).select("id"),
    ],
    [
      "discoveredApplications",
      () =>
        db
          .from("suggested_applications")
          .delete()
          .eq("user_id", userId)
          .select("id"),
    ],
    [
      "emailEvents",
      () => db.from("email_events").delete().eq("user_id", userId).select("id"),
    ],
    [
      "connections",
      () =>
        db.from("gmail_connections").delete().eq("user_id", userId).select("id"),
    ],
  ];
  for (const [name, run] of deletions) {
    const { data, error } = await run();
    throwIfError(error, `Failed to delete ${name}`);
    counts[name] = Array.isArray(data) ? data.length : 0;
  }
  return counts;
}

// ---------------------------------------------------------- auto-discovery

function candidateRow(
  userId: string,
  source: "gmail" | "demo",
  c: DiscoveryCandidate,
) {
  return {
    user_id: userId,
    dedupe_key: c.dedupeKey,
    company: truncate(c.company, 120),
    role: c.role ? truncate(c.role, 160) : null,
    category: c.category,
    inferred_status: c.status,
    confidence: c.confidence,
    source,
    latest_email_event_id: c.sourceEmailEventId,
    source_gmail_message_id: c.sourceGmailMessageId,
    source_sender: truncate(c.sourceSender, 200),
    source_subject: truncate(c.sourceSubject, 300),
    source_snippet: truncate(c.sourceSnippet, 280),
    first_seen_at: c.firstSeenAt,
    last_seen_at: c.lastSeenAt,
    email_count: c.emailCount,
    extracted_date: c.extractedDate,
    status: "pending",
    updated_at: new Date().toISOString(),
  };
}

/**
 * Group stored unmatched recruiting events inside the lookback window
 * into discovered-application suggestions. Running from stored events
 * (not just this sync's new mail) means the feature backfills mail from
 * earlier syncs, and dismissed/accepted decisions stay suppressed.
 */
export async function discoverApplications(
  db: ServiceSupabaseClient,
  userId: string,
  options: { source: "gmail" | "demo"; lookbackDays: 15 | 30 | 90 },
): Promise<{ created: number; updated: number; suppressed: number }> {
  let query = db
    .from("email_events")
    .select(
      "id, gmail_message_id, thread_id, sender, subject, snippet, received_at, parsed_company, parsed_role, proposed_status, parse_confidence, extracted_date",
    )
    .eq("user_id", userId)
    .eq("source", options.source)
    .is("application_id", null)
    .not("parsed_company", "is", null)
    .not("proposed_status", "is", null)
    .order("received_at", { ascending: true })
    .limit(500);
  if (options.source === "gmail") {
    const cutoff = new Date(
      Date.now() - options.lookbackDays * 86_400_000,
    ).toISOString();
    query = query.gte("received_at", cutoff);
  }
  const { data: rows, error } = await query;
  throwIfError(error, "Failed to load unmatched email events");
  if (!rows || rows.length === 0)
    return { created: 0, updated: 0, suppressed: 0 };

  const eventIdByMessageId = new Map<string, string>();
  const events: PlannedEmailEvent[] = rows.map(
    (row: Record<string, unknown>) => {
      eventIdByMessageId.set(String(row.gmail_message_id), String(row.id));
      return {
        email: {
          gmailMessageId: String(row.gmail_message_id),
          threadId: (row.thread_id as string | null) ?? null,
          from: String(row.sender ?? ""),
          subject: String(row.subject ?? ""),
          snippet: String(row.snippet ?? ""),
          receivedAt: String(row.received_at),
        },
        parsed: {
          gmailMessageId: String(row.gmail_message_id),
          isRecruiting: true,
          status: row.proposed_status as EmailDerivedStatus,
          company: String(row.parsed_company),
          role: (row.parsed_role as string | null) ?? null,
          senderDomain: null,
          extractedDate: (row.extracted_date as string | null) ?? null,
          parseConfidence: Number(row.parse_confidence ?? 0),
          signals: [],
        },
        match: null,
        combinedConfidence: Number(row.parse_confidence ?? 0),
        decision: "record_only" as const,
      };
    },
  );

  const candidates = groupDiscoveryCandidates(events).map((c) => ({
    ...c,
    sourceEmailEventId:
      eventIdByMessageId.get(c.sourceGmailMessageId) ?? null,
  }));
  if (candidates.length === 0)
    return { created: 0, updated: 0, suppressed: 0 };

  const [{ data: existingRows, error: existingError }, applications] =
    await Promise.all([
      db
        .from("suggested_applications")
        .select(
          "id, dedupe_key, company, role, status, inferred_status, email_count, last_seen_at",
        )
        .eq("user_id", userId)
        .eq("source", options.source)
        .limit(1000),
      createSyncStore(db).listApplications(userId),
    ]);
  throwIfError(existingError, "Failed to load discovered applications");

  const existing: ExistingDiscovery[] = (existingRows ?? []).map(
    (row: Record<string, unknown>) => ({
      id: String(row.id),
      dedupeKey: String(row.dedupe_key),
      company: String(row.company),
      role: (row.role as string | null) ?? null,
      status: row.status as ExistingDiscovery["status"],
    }),
  );
  const existingById = new Map(
    (existingRows ?? []).map((row: Record<string, unknown>) => [
      String(row.id),
      row,
    ]),
  );

  const plan = planDiscovery({ candidates, existing, applications });

  let created = 0;
  if (plan.create.length > 0) {
    const { data: inserted, error: insertError } = await db
      .from("suggested_applications")
      .upsert(
        plan.create.map((c) => candidateRow(userId, options.source, c)),
        {
          onConflict: "user_id,source,dedupe_key",
          ignoreDuplicates: true,
        },
      )
      .select("id");
    throwIfError(insertError, "Failed to create discovered applications");
    created = (inserted ?? []).length;
  }

  let updated = 0;
  for (const { id, candidate } of plan.update) {
    const prior = existingById.get(id);
    const changed =
      !prior ||
      prior.inferred_status !== candidate.status ||
      Number(prior.email_count) !== candidate.emailCount ||
      String(prior.last_seen_at) !== candidate.lastSeenAt;
    if (!changed) continue;
    const { error: updateError } = await db
      .from("suggested_applications")
      .update(candidateRow(userId, options.source, candidate))
      .eq("id", id)
      .eq("user_id", userId)
      .eq("status", "pending");
    throwIfError(updateError, "Failed to update discovered application");
    updated += 1;
  }

  return { created, updated, suppressed: plan.suppressed };
}

export async function listPendingDiscovered(
  db: ServiceSupabaseClient,
  userId: string,
) {
  const { data, error } = await db
    .from("suggested_applications")
    .select(
      "id, company, role, category, inferred_status, confidence, source, source_sender, source_subject, source_snippet, first_seen_at, last_seen_at, email_count, extracted_date, status, created_at",
    )
    .eq("user_id", userId)
    .eq("status", "pending")
    .order("last_seen_at", { ascending: false })
    .limit(100);
  throwIfError(error, "Failed to load discovered applications");
  return data ?? [];
}

/**
 * Approve: create the tracked application (inferred status/category),
 * mark the suggestion accepted, log activity with the source email.
 * Dismiss: mark dismissed; sync will never re-suggest this company+role.
 * Both claim the row with a conditional pending-only update first, so a
 * double-tap / race cannot create two applications.
 */
export async function resolveDiscovered(
  db: ServiceSupabaseClient,
  userId: string,
  suggestionId: string,
  action: "approve" | "dismiss",
): Promise<{ status: string; applicationId: string | null }> {
  const { data: suggestion, error } = await db
    .from("suggested_applications")
    .select("*")
    .eq("id", suggestionId)
    .eq("user_id", userId)
    .maybeSingle();
  throwIfError(error, "Failed to load discovered application");
  if (!suggestion) throw new Error("Discovered application not found.");
  if (suggestion.status !== "pending") {
    throw new Error(
      `Discovered application has already been ${suggestion.status}.`,
    );
  }

  if (action === "dismiss") {
    const { data: claimed, error: claimError } = await db
      .from("suggested_applications")
      .update({ status: "dismissed", resolved_at: new Date().toISOString() })
      .eq("id", suggestionId)
      .eq("user_id", userId)
      .eq("status", "pending")
      .select("id");
    throwIfError(claimError, "Failed to dismiss discovered application");
    if (!claimed || claimed.length === 0)
      throw new Error("Discovered application has already been resolved.");
    return { status: "dismissed", applicationId: null };
  }

  // Claim first (pending -> accepted) so concurrent approves lose here
  // instead of both inserting an application.
  const { data: claimed, error: claimError } = await db
    .from("suggested_applications")
    .update({ status: "accepted", resolved_at: new Date().toISOString() })
    .eq("id", suggestionId)
    .eq("user_id", userId)
    .eq("status", "pending")
    .select("id");
  throwIfError(claimError, "Failed to accept discovered application");
  if (!claimed || claimed.length === 0)
    throw new Error("Discovered application has already been resolved.");

  const title = discoveredApplicationTitle({
    company: suggestion.company,
    role: suggestion.role,
    category: suggestion.category,
  });
  const { data: application, error: insertError } = await db
    .from("applications")
    .insert({
      user_id: userId,
      title,
      organization: truncate(String(suggestion.company), 120),
      category: suggestion.category,
      status: suggestion.inferred_status,
      deadline: suggestion.extracted_date ?? null,
      next_action: discoveredNextAction(
        suggestion.inferred_status as EmailDerivedStatus,
      ),
    })
    .select("id")
    .single();
  if (insertError || !application) {
    // Roll the claim back so the user can retry.
    await db
      .from("suggested_applications")
      .update({ status: "pending", resolved_at: null })
      .eq("id", suggestionId)
      .eq("user_id", userId);
    throw new Error(
      `Failed to create application: ${insertError?.message ?? "unknown"}`,
    );
  }

  await db
    .from("suggested_applications")
    .update({ accepted_application_id: application.id })
    .eq("id", suggestionId)
    .eq("user_id", userId);

  // Link the source email event to the new application so future syncs
  // match against it instead of re-discovering it.
  if (suggestion.latest_email_event_id) {
    await db
      .from("email_events")
      .update({ application_id: application.id })
      .eq("id", suggestion.latest_email_event_id)
      .eq("user_id", userId);
  }

  await insertActivity(db, {
    userId,
    applicationId: application.id,
    emailEventId: suggestion.latest_email_event_id ?? null,
    source: suggestion.source === "demo" ? "demo" : "gmail",
    eventType: "application_discovered",
    fromStatus: null,
    toStatus: suggestion.inferred_status,
    summary: `Added ${title} at ${suggestion.company} from Gmail (${suggestion.inferred_status})`,
    gmailMessageId: suggestion.source_gmail_message_id ?? null,
  });

  return { status: "accepted", applicationId: application.id };
}
