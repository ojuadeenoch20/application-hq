import { normalize, similarity } from "./matcher";
import type {
  ApplicationRecord,
  EmailDerivedStatus,
  PlannedEmailEvent,
} from "./types";

/**
 * Auto-discovery: turn unmatched recruiting emails into suggested *new*
 * applications, so users do not have to add everything by hand.
 *
 * Pure and deterministic (like the parser/matcher): grouping, dedupe and
 * suppression decisions are unit-tested without a database. Persistence
 * lives in lib/gmail/repository.ts.
 *
 * Privacy: inputs are email metadata + parser output only. Nothing here
 * creates an application — a discovered suggestion only becomes a tracked
 * application when the user explicitly approves it.
 */

export const LOOKBACK_OPTIONS = [15, 30, 90] as const;
export type LookbackDays = (typeof LOOKBACK_OPTIONS)[number];
export const DEFAULT_LOOKBACK_DAYS: LookbackDays = 15;

export function normalizeLookbackDays(value: unknown): LookbackDays {
  return value === 30 || value === 90 ? value : DEFAULT_LOOKBACK_DAYS;
}

export type ApplicationCategory =
  | "Job"
  | "Internship"
  | "Scholarship"
  | "Fellowship"
  | "Grant"
  | "Competition"
  | "Other";

export interface DiscoveryCandidate {
  /** Stable dedupe identity: normalised company + role. */
  dedupeKey: string;
  company: string;
  role: string | null;
  category: ApplicationCategory;
  status: EmailDerivedStatus;
  confidence: number;
  /** Most relevant (most advanced, then latest) source email. */
  sourceSubject: string;
  sourceSnippet: string;
  sourceSender: string;
  sourceGmailMessageId: string;
  /** Repository fills this in when the email event row is known. */
  sourceEmailEventId: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
  emailCount: number;
  extractedDate: string | null;
}

export interface ExistingDiscovery {
  id: string;
  dedupeKey: string;
  company: string;
  role: string | null;
  status: "pending" | "accepted" | "dismissed";
}

export interface DiscoveryPlan {
  /** Brand-new suggestions to insert. */
  create: DiscoveryCandidate[];
  /** Pending suggestions whose details should be refreshed. */
  update: { id: string; candidate: DiscoveryCandidate }[];
  /** Candidates suppressed because the user already decided / tracks it. */
  suppressed: number;
}

const STATUS_RANK: Record<EmailDerivedStatus, number> = {
  Submitted: 1,
  Assessment: 2,
  Interview: 3,
  Offer: 4,
  Rejected: 4,
};

export function discoveryDedupeKey(
  company: string,
  role: string | null,
): string {
  return `${normalize(company)}|${role ? normalize(role) : ""}`.slice(0, 240);
}

export function inferCategory(text: string): ApplicationCategory {
  const t = text.toLowerCase();
  if (/\bscholarship\b/.test(t)) return "Scholarship";
  if (/\bfellowship\b/.test(t)) return "Fellowship";
  if (/\bgrant\b/.test(t)) return "Grant";
  if (/\bcompetition|hackathon|challenge prize\b/.test(t)) return "Competition";
  if (/\bintern(?:ship)?\b/.test(t)) return "Internship";
  if (
    /\b(job|role|position|engineer|developer|analyst|designer|manager|graduate|associate|officer|executive|consultant|specialist)\b/.test(
      t,
    )
  )
    return "Job";
  return "Other";
}

/**
 * Are two roles plausibly the same application? A missing role is
 * compatible with any role (confirmation emails often name the role,
 * follow-ups often don't); two present roles must actually resemble
 * each other, so distinct roles at one company stay separate.
 */
export function rolesCompatible(
  a: string | null,
  b: string | null,
): boolean {
  if (!a || !b) return true;
  return similarity(a, b) >= 0.6;
}

function sameApplication(
  companyA: string,
  roleA: string | null,
  companyB: string,
  roleB: string | null,
): boolean {
  return (
    similarity(companyA, companyB) >= 0.9 &&
    rolesCompatible(roleA, roleB)
  );
}

interface Group {
  events: PlannedEmailEvent[];
  company: string;
  role: string | null;
}

/**
 * Group unmatched recruiting emails into one candidate per application.
 * Emails without a parsed company or status cannot become a suggestion
 * (we never invent an organisation). Within a group the status is the
 * most advanced seen; ties go to the latest email, so a rejection after
 * an interview wins over the interview, but a stale confirmation never
 * drags an interview backwards.
 */
export function groupDiscoveryCandidates(
  events: PlannedEmailEvent[],
): DiscoveryCandidate[] {
  const groups: Group[] = [];
  const ordered = [...events].sort((a, b) =>
    a.email.receivedAt.localeCompare(b.email.receivedAt),
  );

  for (const event of ordered) {
    const { parsed } = event;
    if (!parsed.isRecruiting || !parsed.status || !parsed.company) continue;
    const group = groups.find((g) =>
      sameApplication(g.company, g.role, parsed.company!, parsed.role),
    );
    if (group) {
      group.events.push(event);
      // Prefer the most specific role/company spelling we have seen.
      if (!group.role && parsed.role) group.role = parsed.role;
      if (parsed.company.length > group.company.length)
        group.company = parsed.company;
    } else {
      groups.push({
        events: [event],
        company: parsed.company,
        role: parsed.role,
      });
    }
  }

  return groups.map((group) => {
    const ranked = [...group.events].sort((a, b) => {
      const rank =
        STATUS_RANK[a.parsed.status!] - STATUS_RANK[b.parsed.status!];
      if (rank !== 0) return rank;
      return a.email.receivedAt.localeCompare(b.email.receivedAt);
    });
    const lead = ranked[ranked.length - 1];
    const received = group.events.map((e) => e.email.receivedAt).sort();
    const maxConfidence = Math.max(
      ...group.events.map((e) => e.parsed.parseConfidence),
    );
    // Multiple consistent emails are slightly stronger evidence.
    const confidence = Math.min(
      0.98,
      Math.round(
        (maxConfidence + Math.min(0.03, (group.events.length - 1) * 0.01)) *
          1000,
      ) / 1000,
    );
    const extractedDates = group.events
      .map((e) => e.parsed.extractedDate)
      .filter((d): d is string => Boolean(d))
      .sort();
    return {
      dedupeKey: discoveryDedupeKey(group.company, group.role),
      company: group.company,
      role: group.role,
      category: inferCategory(
        `${group.company} ${group.role ?? ""} ${lead.email.subject}`,
      ),
      status: lead.parsed.status!,
      confidence,
      sourceSubject: lead.email.subject,
      sourceSnippet: lead.email.snippet,
      sourceSender: lead.email.from,
      sourceGmailMessageId: lead.email.gmailMessageId,
      sourceEmailEventId: null,
      firstSeenAt: received[0],
      lastSeenAt: received[received.length - 1],
      emailCount: group.events.length,
      extractedDate: extractedDates[extractedDates.length - 1] ?? null,
    };
  });
}

/**
 * Decide create / update / suppress for grouped candidates.
 *
 * - Already tracked as an application -> suppress (sync's matcher will
 *   handle status updates for it instead).
 * - Previously dismissed or accepted -> suppress forever for that
 *   company+role; the user has already decided.
 * - Existing pending suggestion -> refresh its details (newer status,
 *   count, source email) rather than duplicating it.
 */
export function planDiscovery(args: {
  candidates: DiscoveryCandidate[];
  existing: ExistingDiscovery[];
  applications: ApplicationRecord[];
}): DiscoveryPlan {
  const plan: DiscoveryPlan = { create: [], update: [], suppressed: 0 };
  for (const candidate of args.candidates) {
    const tracked = args.applications.some((app) =>
      sameApplication(
        candidate.company,
        candidate.role,
        app.organization,
        app.title,
      ),
    );
    if (tracked) {
      plan.suppressed += 1;
      continue;
    }
    const prior = args.existing.find(
      (row) =>
        row.dedupeKey === candidate.dedupeKey ||
        sameApplication(row.company, row.role, candidate.company, candidate.role),
    );
    if (!prior) {
      plan.create.push(candidate);
    } else if (prior.status === "pending") {
      plan.update.push({ id: prior.id, candidate });
    } else {
      plan.suppressed += 1;
    }
  }
  return plan;
}

/** Title used when the user approves a discovered suggestion. */
export function discoveredApplicationTitle(candidate: {
  company: string;
  role: string | null;
  category: string;
}): string {
  if (candidate.role) return candidate.role.slice(0, 120);
  return `${candidate.category} application`.slice(0, 120);
}

export function discoveredNextAction(status: EmailDerivedStatus): string {
  switch (status) {
    case "Submitted":
      return "Watch your inbox for the next update";
    case "Assessment":
      return "Complete the assessment before its deadline";
    case "Interview":
      return "Prepare for your interview";
    case "Offer":
      return "Review the offer and reply";
    case "Rejected":
      return "No action needed — outcome recorded";
  }
}
