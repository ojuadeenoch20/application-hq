/**
 * Shared types for the Gmail integration.
 *
 * Privacy contract (enforced throughout lib/gmail):
 * - We request only the `gmail.readonly` scope.
 * - We fetch message *metadata* only (From / Subject / Date headers + the
 *   short snippet Gmail returns). Full message bodies are never requested,
 *   stored, or logged.
 * - OAuth tokens are encrypted at rest (AES-256-GCM) and only ever handled
 *   server-side. They must never be logged or returned to the client.
 */

export const APPLICATION_STATUSES = [
  "Interested",
  "Preparing",
  "Submitted",
  "Assessment",
  "Interview",
  "Offer",
  "Rejected",
  "Withdrawn",
] as const;

export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

/** Statuses a recruiting email can move an application to. */
export type EmailDerivedStatus = Extract<
  ApplicationStatus,
  "Submitted" | "Assessment" | "Interview" | "Offer" | "Rejected"
>;

export interface ApplicationRecord {
  id: string;
  userId: string;
  title: string;
  organization: string;
  category?: string;
  status: ApplicationStatus;
  deadline?: string | null;
  nextAction?: string | null;
}

/** Metadata-only view of a Gmail message. Deliberately has no body field. */
export interface EmailMetadata {
  gmailMessageId: string;
  threadId?: string | null;
  from: string;
  subject: string;
  /** Gmail's short preview snippet (truncated before storage). */
  snippet: string;
  /** ISO-8601 timestamp the message was received. */
  receivedAt: string;
  labelIds?: string[];
}

export interface ParsedEmail {
  gmailMessageId: string;
  isRecruiting: boolean;
  /** Proposed new status, or null when no status signal was found. */
  status: EmailDerivedStatus | null;
  company: string | null;
  role: string | null;
  /** Sender domain, e.g. "greenhouse.io" — useful for matching/diagnostics. */
  senderDomain: string | null;
  /** Date mentioned in the email (deadline / interview date), ISO date. */
  extractedDate: string | null;
  /** 0..1 confidence that the parsed status/company/role are correct. */
  parseConfidence: number;
  /** Human-readable rule names that fired, e.g. "status:interview-invite". */
  signals: string[];
}

export interface MatchResult {
  application: ApplicationRecord;
  /** 0..1 confidence this email belongs to this application. */
  matchConfidence: number;
  reasons: string[];
}

export interface UserGmailSettings {
  autoApplyEnabled: boolean;
  /** How many days back sync scans for application email. */
  lookbackDays: 15 | 30 | 90;
  /** Combined confidence required for auto-apply. Default 0.9. */
  autoApplyThreshold: number;
  /** Days to retain email-event metadata. */
  retentionDays: number;
}

export const DEFAULT_SETTINGS: UserGmailSettings = {
  // Safe default: always ask the user before changing an application.
  autoApplyEnabled: false,
  lookbackDays: 15,
  autoApplyThreshold: 0.9,
  retentionDays: 365,
};

export type SyncDecision =
  | "auto_apply"
  | "suggest"
  | "record_only"
  | "ignore";

export interface PlannedEmailEvent {
  email: EmailMetadata;
  parsed: ParsedEmail;
  match: MatchResult | null;
  /** min(parse, match) when matched, otherwise parse confidence. */
  combinedConfidence: number;
  decision: SyncDecision;
}

export interface SyncPlan {
  events: PlannedEmailEvent[];
  skippedDuplicates: number;
  ignoredNonRecruiting: number;
}

export interface SyncSummary {
  scanned: number;
  newEvents: number;
  skippedDuplicates: number;
  ignoredNonRecruiting: number;
  suggestionsCreated: number;
  autoApplied: number;
  unmatched: number;
  /** New "found in your inbox" application suggestions created. */
  discoveredCreated: number;
  /** Pending discovered suggestions refreshed with newer email. */
  discoveredUpdated: number;
  lookbackDays: 15 | 30 | 90;
  demo: boolean;
}
