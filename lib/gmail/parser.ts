import type {
  EmailDerivedStatus,
  EmailMetadata,
  ParsedEmail,
} from "./types";

/**
 * Deterministic, rules-based recruiting-email parser. No external AI APIs:
 * the same input always produces the same output, which keeps behaviour
 * auditable and testable, and no email content leaves our server.
 *
 * Status rules (checked in priority order so that, e.g., an email saying
 * "we won't be moving forward after your interview" is a rejection, not
 * an interview invite):
 *   rejection -> offer -> interview -> assessment -> confirmation
 *
 * Company/role extraction is heuristic: explicit phrases first
 * ("your application to X", "for the Y role at X"), then sender display
 * name, then subject segments. Unknown values stay null rather than guessed.
 */

interface StatusRule {
  status: EmailDerivedStatus;
  name: string;
  /** Base confidence when this rule fires on subject+snippet. */
  confidence: number;
  patterns: RegExp[];
}

const STATUS_RULES: StatusRule[] = [
  {
    status: "Rejected",
    name: "rejection",
    confidence: 0.92,
    patterns: [
      /\bnot (?:be )?moving forward\b/i,
      /\bdecided (?:not )?to (?:move forward|proceed) with (?:other|another)\b/i,
      /\bwill not be (?:moving forward|proceeding|progressing)\b/i,
      /\bnot (?:been )?selected\b/i,
      /\bunsuccessful (?:in|with) your application\b/i,
      /\bapplication (?:was|has been) (?:unsuccessful|declined|rejected)\b/i,
      /\bwe (?:regret|are sorry) to (?:inform|tell) you\b/i,
      /\bno longer (?:being )?considered\b/i,
      /\bposition has been filled\b/i,
      /\bmove forward with (?:other|another) candidates?\b/i,
      /\bnot a (?:match|fit) (?:at this time|for this)\b/i,
    ],
  },
  {
    status: "Offer",
    name: "offer",
    confidence: 0.93,
    patterns: [
      /\bpleased to offer you\b/i,
      /\bdelighted to offer you\b/i,
      /\boffer of employment\b/i,
      /\bformal offer\b/i,
      /\byour offer (?:letter|package|details)\b/i,
      /\bextend(?:ing)? (?:you )?an offer\b/i,
      /\bcongratulations[^.!]{0,80}\boffer\b/i,
      /\boffer letter\b/i,
    ],
  },
  {
    status: "Interview",
    name: "interview",
    confidence: 0.9,
    patterns: [
      /\binvit(?:e|ed|ing) you to (?:an? )?(?:interview|phone screen|video call)\b/i,
      /\binterview (?:invitation|invite|scheduled|confirmed|request)\b/i,
      /\bschedule (?:a|your|an) (?:interview|call|phone screen)\b/i,
      /\bnext step[^.!]{0,60}\binterview\b/i,
      /\bmove (?:you )?forward to (?:the )?(?:interview|next stage|final round)\b/i,
      /\bphone screen\b/i,
      /\bfinal[- ]round interview\b/i,
      /\bbook (?:a|your) (?:interview|slot)\b/i,
    ],
  },
  {
    status: "Assessment",
    name: "assessment",
    confidence: 0.9,
    patterns: [
      /\bonline assessment\b/i,
      /\bcoding (?:challenge|assessment|test)\b/i,
      /\btechnical assessment\b/i,
      /\bassessment (?:invitation|invite|link|deadline)\b/i,
      /\bcomplete (?:the|your) (?:assessment|test|challenge)\b/i,
      /\b(?:hackerrank|codility|codesignal|hirevue|pymetrics|shl|wonderlic)\b/i,
      /\btake[- ]home (?:assignment|exercise|challenge|test)\b/i,
      /\baptitude test\b/i,
      /\bassessment centre\b/i,
      /\bassessment center\b/i,
    ],
  },
  {
    status: "Submitted",
    name: "confirmation",
    confidence: 0.9,
    patterns: [
      /\bapplication (?:has been |was )?(?:received|submitted|confirmed)\b/i,
      /\bthank you for applying\b/i,
      /\bthanks for applying\b/i,
      /\bwe(?:'ve| have) received your application\b/i,
      /\byour application (?:to|for)\b[^.!]{0,80}\b(?:received|submitted)\b/i,
      /\bapplication confirmation\b/i,
      /\bsuccessfully (?:submitted|applied)\b/i,
      /\bwe appreciate your (?:interest|application)\b[^.!]{0,80}\breview\b/i,
    ],
  },
];

/** Words that suggest an email is about an application at all. */
const RECRUITING_CONTEXT =
  /\b(application|applied|applying|candidate|position|role|job|intern(?:ship)?|recruit(?:er|ing|ment)?|hiring|interview|assessment|offer|vacancy|scholarship|fellowship|grant)\b/i;

/** Known applicant-tracking / assessment senders. */
const ATS_DOMAINS = [
  "greenhouse.io",
  "greenhouse-mail.io",
  "lever.co",
  "hire.lever.co",
  "workable.com",
  "smartrecruiters.com",
  "myworkday.com",
  "workday.com",
  "ashbyhq.com",
  "breezy.hr",
  "bamboohr.com",
  "jobvite.com",
  "icims.com",
  "taleo.net",
  "successfactors.com",
  "hackerrank.com",
  "codility.com",
  "codesignal.com",
  "hirevue.com",
  "linkedin.com",
  "indeed.com",
  "otta.com",
  "wellfound.com",
];

const ROLE_KEYWORDS =
  /\b(engineer|developer|intern|analyst|designer|manager|scientist|associate|consultant|specialist|coordinator|assistant|executive|officer|lead|architect|administrator|technician|representative|trainee|graduate|scholar|fellow|researcher|writer|marketer|accountant|nurse|teacher)\b/i;

function clean(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/^[\s"'“”‘’([{]+|[\s"'“”‘’)\]}.,;:!?]+$/g, "")
    .trim();
}

function plausibleName(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = clean(value);
  if (cleaned.length < 2 || cleaned.length > 80) return null;
  if (/^(the|a|an|our|your|this|that|team|hiring team|recruiting team)$/i.test(cleaned))
    return null;
  if (/@|https?:|www\./i.test(cleaned)) return null;
  return cleaned;
}

export function parseSender(from: string): {
  displayName: string | null;
  email: string | null;
  domain: string | null;
} {
  const match = from.match(/^\s*"?([^"<]*?)"?\s*<\s*([^<>\s]+@[^<>\s]+)\s*>\s*$/);
  const email = match ? match[2].toLowerCase() : (from.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/)?.[0].toLowerCase() ?? null);
  const displayName = match ? plausibleName(match[1]) : null;
  const domain = email ? email.split("@")[1] : null;
  return { displayName, email, domain };
}

function isAtsDomain(domain: string | null): boolean {
  if (!domain) return false;
  return ATS_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

const COMPANY_PATTERNS: RegExp[] = [
  /\byour application (?:to|at|with) ([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,4})/,
  /\bthank(?:s| you) for applying (?:to|at|with) ([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,4})/,
  /\bapplication (?:to|at) ([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,4})/,
  /\bfor the .{2,60}? (?:role|position|internship|job) at ([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,4})/,
  /\bjoin(?:ing)? (?:the team at )?([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,4})/,
  /\[([A-Z][\w&.'’ -]{1,40})\]/,
];

function extractCompany(
  subject: string,
  snippet: string,
  displayName: string | null,
  domain: string | null,
): string | null {
  for (const text of [subject, snippet]) {
    for (const pattern of COMPANY_PATTERNS) {
      const company = plausibleName(text.match(pattern)?.[1]);
      if (company && !ROLE_KEYWORDS.test(company)) return stripCompanySuffix(company);
    }
  }
  // "Acme — your application" / "Acme: interview invitation"
  const prefix = subject.match(/^([A-Z][\w&.'’-]*(?: [A-Z][\w&.'’-]*){0,3})\s*(?:[-–—|:])\s+/);
  const prefixCompany = plausibleName(prefix?.[1]);
  if (prefixCompany && !ROLE_KEYWORDS.test(prefixCompany) && !RECRUITING_CONTEXT.test(prefixCompany)) {
    return stripCompanySuffix(prefixCompany);
  }
  if (displayName) {
    const stripped = stripCompanySuffix(
      displayName
        .replace(/\b(careers?|recruiting|recruitment|talent acquisition|hiring|jobs?|hr|people team|notifications?|no[- ]?reply)\b/gi, " ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    const company = plausibleName(stripped);
    if (company) return company;
  }
  // Last resort: non-ATS sender domain root, title-cased ("acme.com" -> "Acme").
  if (domain && !isAtsDomain(domain)) {
    const root = domain.split(".").slice(-2, -1)[0];
    if (root && root.length >= 3 && !/^(mail|email|notify|notifications|noreply|no-reply)$/.test(root)) {
      return root.charAt(0).toUpperCase() + root.slice(1);
    }
  }
  return null;
}

function stripCompanySuffix(company: string): string {
  return clean(
    company.replace(
      /\s+(careers?|recruiting|recruitment|talent acquisition|hiring team|team)$/i,
      "",
    ),
  );
}

const ROLE_PATTERNS: RegExp[] = [
  /\bfor the ([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6}?) (?:role|position|internship|job|programme|program)\b/,
  /\bposition of ([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6})/,
  /\brole of ([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6})/,
  /\bapplied for (?:the )?([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6})/,
  /\byour application for (?:the )?([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6})/,
  /\boffer (?:for|of) (?:the )?([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6}?)(?: role| position| at\b|$)/,
  /\boffer you (?:the )?([A-Z][\w&/.'’-]*(?: [A-Z][\w&/.'’-]*){0,6}?) (?:role|position|internship|job)\b/,
];

function extractRole(subject: string, snippet: string): string | null {
  for (const text of [subject, snippet]) {
    for (const pattern of ROLE_PATTERNS) {
      const role = plausibleName(text.match(pattern)?.[1]);
      if (role && ROLE_KEYWORDS.test(role)) return role;
    }
  }
  // Subject segment that looks like a job title: "Interview: Software Engineer Intern"
  for (const segment of subject.split(/\s*(?:[-–—|:])\s*/)) {
    const candidate = plausibleName(segment);
    if (
      candidate &&
      ROLE_KEYWORDS.test(candidate) &&
      candidate.split(" ").length <= 7 &&
      !/\b(interview|assessment|application|offer|update|invitation)\b/i.test(candidate)
    ) {
      return candidate;
    }
  }
  return null;
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3,
  april: 3, may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7,
  sep: 8, sept: 8, september: 8, oct: 9, october: 9, nov: 10, november: 10,
  dec: 11, december: 11,
};

/** Extract a deadline/interview date mentioned near a cue word. */
export function extractDate(text: string, receivedAt: string): string | null {
  const cue =
    /\b(?:deadline|due|complete by|submit by|respond by|expires?|scheduled for|interview on|on)\b[^.!]{0,40}?(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?/i;
  const cueUs =
    /\b(?:deadline|due|complete by|submit by|respond by|expires?|scheduled for|interview on|on)\b[^.!]{0,40}?(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/i;

  let day: number, month: number, year: number | undefined;
  const uk = text.match(cue);
  const us = uk ? null : text.match(cueUs);
  if (uk) {
    day = Number(uk[1]); month = MONTHS[uk[2].toLowerCase()]; year = uk[3] ? Number(uk[3]) : undefined;
  } else if (us) {
    month = MONTHS[us[1].toLowerCase()]; day = Number(us[2]); year = us[3] ? Number(us[3]) : undefined;
  } else {
    return null;
  }
  const received = new Date(receivedAt);
  if (year === undefined) {
    year = received.getUTCFullYear();
    // A mentioned date well before receipt probably means next year.
    if (Date.UTC(year, month, day) < received.getTime() - 30 * 86_400_000) year += 1;
  }
  const date = new Date(Date.UTC(year, month, day));
  if (date.getUTCDate() !== day || date.getUTCMonth() !== month) return null;
  return date.toISOString().slice(0, 10);
}

export function parseEmail(email: EmailMetadata): ParsedEmail {
  const subject = email.subject ?? "";
  const snippet = email.snippet ?? "";
  const text = `${subject}\n${snippet}`;
  const sender = parseSender(email.from ?? "");
  const signals: string[] = [];

  let status: EmailDerivedStatus | null = null;
  let confidence = 0;
  for (const rule of STATUS_RULES) {
    const hit = rule.patterns.find((p) => p.test(text));
    if (hit) {
      status = rule.status;
      confidence = rule.confidence;
      signals.push(`status:${rule.name}`);
      // A hit in the subject line is stronger evidence than snippet-only.
      if (hit.test(subject)) confidence = Math.min(0.97, confidence + 0.04);
      break;
    }
  }

  const hasContext = RECRUITING_CONTEXT.test(text);
  const fromAts = isAtsDomain(sender.domain);
  if (fromAts) signals.push("sender:ats");
  if (hasContext) signals.push("context:recruiting");

  // An "offer" in a shopping newsletter etc. must not become a job offer:
  // require recruiting context or an ATS sender for any status to count.
  const isRecruiting = status !== null && (hasContext || fromAts);
  if (!isRecruiting) {
    return {
      gmailMessageId: email.gmailMessageId,
      isRecruiting: false,
      status: null,
      company: null,
      role: null,
      senderDomain: sender.domain,
      extractedDate: null,
      parseConfidence: status ? 0.3 : 0,
      signals,
    };
  }

  const company = extractCompany(subject, snippet, sender.displayName, sender.domain);
  const role = extractRole(subject, snippet);
  if (company) { signals.push("company:extracted"); confidence += 0.03; }
  if (role) { signals.push("role:extracted"); confidence += 0.02; }
  if (fromAts) confidence += 0.01;

  return {
    gmailMessageId: email.gmailMessageId,
    isRecruiting: true,
    status,
    company,
    role,
    senderDomain: sender.domain,
    extractedDate: extractDate(text, email.receivedAt),
    parseConfidence: Math.min(0.98, Math.round(confidence * 100) / 100),
    signals,
  };
}
