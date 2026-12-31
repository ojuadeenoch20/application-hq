import { combinedConfidence, decideAction, findBestMatch } from "./matcher";
import { parseEmail } from "./parser";
import type {
  ApplicationRecord,
  EmailMetadata,
  PlannedEmailEvent,
  SyncPlan,
  UserGmailSettings,
} from "./types";
import { DEFAULT_SETTINGS } from "./types";

/**
 * Sync orchestration.
 *
 * The pure planning step (`planSync`) is separated from persistence
 * (`SyncStore`) so the whole decision pipeline — parse, match, dedupe,
 * auto-apply policy — is unit-testable without a database or Google.
 *
 * Idempotency rests on two layers:
 *  1. `planSync` drops message ids already seen (and duplicates within
 *     the batch itself), so re-running sync over the same mailbox
 *     produces no new events/suggestions.
 *  2. The database enforces unique(user_id, gmail_message_id) and the
 *     repository inserts with ignore-duplicates, so even a race between
 *     two syncs cannot create duplicate events or suggestions.
 */

export function dedupeEmails(emails: EmailMetadata[]): {
  unique: EmailMetadata[];
  duplicates: number;
} {
  const seen = new Set<string>();
  const unique: EmailMetadata[] = [];
  let duplicates = 0;
  for (const email of emails) {
    if (seen.has(email.gmailMessageId)) {
      duplicates += 1;
      continue;
    }
    seen.add(email.gmailMessageId);
    unique.push(email);
  }
  return { unique, duplicates };
}

export function planSync(args: {
  emails: EmailMetadata[];
  applications: ApplicationRecord[];
  /** Gmail message ids already stored for this user. */
  existingMessageIds: ReadonlySet<string>;
  settings?: Partial<UserGmailSettings>;
}): SyncPlan {
  const settings: UserGmailSettings = { ...DEFAULT_SETTINGS, ...args.settings };
  const { unique, duplicates: batchDuplicates } = dedupeEmails(args.emails);

  const events: PlannedEmailEvent[] = [];
  let skippedDuplicates = batchDuplicates;
  let ignoredNonRecruiting = 0;

  // Oldest first, so multiple emails about one application are applied in
  // the order they arrived (confirmation before interview, etc.).
  const ordered = [...unique].sort((a, b) =>
    a.receivedAt.localeCompare(b.receivedAt),
  );

  // Track in-plan status changes so later emails in the same batch are
  // judged against the newest status, not the stale database value.
  const workingApplications = args.applications.map((a) => ({ ...a }));

  for (const email of ordered) {
    if (args.existingMessageIds.has(email.gmailMessageId)) {
      skippedDuplicates += 1;
      continue;
    }
    const parsed = parseEmail(email);
    if (!parsed.isRecruiting || !parsed.status) {
      ignoredNonRecruiting += 1;
      continue;
    }
    const match = findBestMatch(parsed, workingApplications);
    const decision = decideAction({ parsed, match, settings });
    events.push({
      email,
      parsed,
      match,
      combinedConfidence: combinedConfidence(parsed, match),
      decision,
    });
    if (decision === "auto_apply" && match && parsed.status) {
      const target = workingApplications.find((a) => a.id === match.application.id);
      if (target) target.status = parsed.status;
    }
  }

  return { events, skippedDuplicates, ignoredNonRecruiting };
}

/**
 * Persistence boundary for sync. Implemented by the Supabase repository
 * (lib/gmail/repository.ts); tests can supply an in-memory fake.
 */
export interface SyncStore {
  listApplications(userId: string): Promise<ApplicationRecord[]>;
  listExistingMessageIds(userId: string): Promise<Set<string>>;
  getSettings(userId: string): Promise<UserGmailSettings>;
  /**
   * Persist a plan atomically enough for idempotency: insert events
   * ignoring (user_id, gmail_message_id) conflicts, create suggestions /
   * activity only for events that were actually inserted, and apply
   * auto-apply status changes guarded by the expected previous status.
   */
  applyPlan(
    userId: string,
    plan: SyncPlan,
    options: { demo: boolean; lookbackDays: 15 | 30 | 90 },
  ): Promise<{
    newEvents: number;
    suggestionsCreated: number;
    autoApplied: number;
    unmatched: number;
    discoveredCreated: number;
    discoveredUpdated: number;
  }>;
}

export async function runSync(args: {
  userId: string;
  emails: EmailMetadata[];
  store: SyncStore;
  demo: boolean;
}) {
  const [applications, existingMessageIds, settings] = await Promise.all([
    args.store.listApplications(args.userId),
    args.store.listExistingMessageIds(args.userId),
    args.store.getSettings(args.userId),
  ]);
  const plan = planSync({
    emails: args.emails,
    applications,
    existingMessageIds,
    settings,
  });
  const applied = await args.store.applyPlan(args.userId, plan, {
    demo: args.demo,
    lookbackDays: settings.lookbackDays,
  });
  return {
    scanned: args.emails.length,
    newEvents: applied.newEvents,
    skippedDuplicates: plan.skippedDuplicates,
    ignoredNonRecruiting: plan.ignoredNonRecruiting,
    suggestionsCreated: applied.suggestionsCreated,
    autoApplied: applied.autoApplied,
    unmatched: applied.unmatched,
    discoveredCreated: applied.discoveredCreated,
    discoveredUpdated: applied.discoveredUpdated,
    lookbackDays: settings.lookbackDays,
    demo: args.demo,
  };
}
