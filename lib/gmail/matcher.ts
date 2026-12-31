import type {
  ApplicationRecord,
  ApplicationStatus,
  MatchResult,
  ParsedEmail,
  SyncDecision,
  UserGmailSettings,
} from "./types";
import { DEFAULT_SETTINGS } from "./types";

/**
 * Matching parsed emails to tracked applications, plus the policy that
 * decides between auto-apply / ask-the-user / record-only / ignore.
 *
 * Confidence model (deliberately conservative):
 *   company similarity  55%
 *   role/title similarity 35%
 *   status plausibility 10%
 * A match needs >= MATCH_THRESHOLD to be suggested at all. Auto-apply
 * additionally requires the user to have opted in AND combined
 * (parse x match) confidence >= their threshold (default 0.9).
 */

export const MATCH_THRESHOLD = 0.55;
export const HIGH_CONFIDENCE_THRESHOLD = 0.85;

const STOPWORDS = new Set([
  "the", "a", "an", "and", "of", "for", "at", "in", "on", "to",
  "ltd", "limited", "inc", "llc", "plc", "gmbh", "corp", "corporation",
  "company", "co", "group", "holdings",
]);

export function normalize(value: string): string {
  return value
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(value: string): Set<string> {
  return new Set(
    normalize(value)
      .split(" ")
      .filter((t) => t.length > 1 && !STOPWORDS.has(t)),
  );
}

/** 0..1 similarity: exact > containment > token Jaccard. */
export function similarity(a: string | null, b: string | null): number {
  if (!a || !b) return 0;
  const na = normalize(a);
  const nb = normalize(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) return 0.9;
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) if (tb.has(t)) intersection += 1;
  const union = ta.size + tb.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const STATUS_ORDER: Record<ApplicationStatus, number> = {
  Interested: 0,
  Preparing: 1,
  Submitted: 2,
  Assessment: 3,
  Interview: 4,
  Offer: 5,
  Rejected: 5,
  Withdrawn: 5,
};

const TERMINAL: ReadonlySet<ApplicationStatus> = new Set([
  "Offer",
  "Rejected",
  "Withdrawn",
]);

/**
 * How plausible is moving `current` -> `proposed` based on an email?
 * Forward moves and terminal outcomes are plausible; going backwards
 * (e.g. Interview -> Submitted from a stale confirmation) is not, and
 * nothing should silently resurrect a terminal application.
 */
export function statusPlausibility(
  current: ApplicationStatus,
  proposed: ApplicationStatus,
): number {
  if (current === proposed) return 1;
  if (TERMINAL.has(current)) return 0.1;
  if (proposed === "Rejected" || proposed === "Offer") return 1;
  const delta = STATUS_ORDER[proposed] - STATUS_ORDER[current];
  if (delta === 1) return 1;
  if (delta > 1) return 0.85; // skipped a stage; happens (direct to interview)
  return 0.25; // backwards
}

export function scoreMatch(
  parsed: ParsedEmail,
  application: ApplicationRecord,
): MatchResult {
  const reasons: string[] = [];
  const companyScore = similarity(parsed.company, application.organization);
  if (companyScore >= 0.9) reasons.push("company matches organisation");
  else if (companyScore >= 0.5) reasons.push("company partially matches organisation");

  const roleScore = parsed.role
    ? similarity(parsed.role, application.title)
    : 0;
  if (roleScore >= 0.9) reasons.push("role matches application title");
  else if (roleScore >= 0.5) reasons.push("role partially matches application title");

  const plausibility = parsed.status
    ? statusPlausibility(application.status, parsed.status)
    : 0.5;
  if (plausibility < 0.5) reasons.push("status change looks implausible");

  // When the parser found no role, don't punish the match for missing
  // evidence: redistribute the role weight onto company + plausibility.
  const confidence = parsed.role
    ? companyScore * 0.55 + roleScore * 0.35 + plausibility * 0.1
    : companyScore * 0.85 + plausibility * 0.15;

  // A company that doesn't match at all can never be a confident match,
  // however well the role lines up (many firms hire the same title).
  const capped = companyScore === 0 ? Math.min(confidence, 0.4) : confidence;

  return {
    // Snapshot: callers mutate working copies during a sync batch, and
    // previous_status must reflect the status at match time.
    application: { ...application },
    matchConfidence: Math.round(capped * 1000) / 1000,
    reasons,
  };
}

/** Best match at or above MATCH_THRESHOLD, or null. */
export function findBestMatch(
  parsed: ParsedEmail,
  applications: ApplicationRecord[],
): MatchResult | null {
  if (!parsed.isRecruiting || !parsed.status) return null;
  let best: MatchResult | null = null;
  for (const application of applications) {
    const result = scoreMatch(parsed, application);
    if (!best || result.matchConfidence > best.matchConfidence) best = result;
  }
  return best && best.matchConfidence >= MATCH_THRESHOLD ? best : null;
}

export function combinedConfidence(
  parsed: ParsedEmail,
  match: MatchResult | null,
): number {
  if (!match) return parsed.parseConfidence;
  // Geometric mean: both parse and match must be strong.
  return Math.min(0.99, Math.round(Math.sqrt(parsed.parseConfidence * match.matchConfidence) * 1000) / 1000);
}

/**
 * Decide what to do with one parsed + matched email.
 *
 * - ignore:      not recruiting / no status signal
 * - record_only: worth a timeline entry but no status change to propose
 *                (already in that status, or no confident application match)
 * - suggest:     ask the user to approve/reject (the default behaviour)
 * - auto_apply:  ONLY when the user enabled it, combined confidence meets
 *                their threshold, the move is forwards/terminal, and the
 *                application is not already in a terminal state
 */
export function decideAction(args: {
  parsed: ParsedEmail;
  match: MatchResult | null;
  settings?: Partial<UserGmailSettings>;
}): SyncDecision {
  const settings: UserGmailSettings = { ...DEFAULT_SETTINGS, ...args.settings };
  const { parsed, match } = args;

  if (!parsed.isRecruiting || !parsed.status) return "ignore";
  if (!match) return "record_only";
  if (match.application.status === parsed.status) return "record_only";

  const combined = combinedConfidence(parsed, match);
  const plausibility = statusPlausibility(match.application.status, parsed.status);
  const threshold = Math.min(1, Math.max(0.5, settings.autoApplyThreshold));

  if (
    settings.autoApplyEnabled &&
    combined >= threshold &&
    plausibility >= 0.85 &&
    !TERMINAL.has(match.application.status)
  ) {
    return "auto_apply";
  }
  return "suggest";
}
