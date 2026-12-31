import { describe, expect, it } from "vitest";
import {
  discoveryDedupeKey,
  groupDiscoveryCandidates,
  inferCategory,
  normalizeLookbackDays,
  planDiscovery,
} from "@/lib/gmail/discovery";
import { buildRecruitingQuery } from "@/lib/gmail/gmail-api";
import { parseEmail } from "@/lib/gmail/parser";
import {
  discoverApplications,
  resolveDiscovered,
} from "@/lib/gmail/repository";
import type { EmailMetadata, PlannedEmailEvent } from "@/lib/gmail/types";

function event(
  id: string,
  from: string,
  subject: string,
  snippet: string,
  receivedAt: string,
): PlannedEmailEvent {
  const email: EmailMetadata = {
    gmailMessageId: id,
    from,
    subject,
    snippet,
    receivedAt,
  };
  const parsed = parseEmail(email);
  return {
    email,
    parsed,
    match: null,
    combinedConfidence: parsed.parseConfidence,
    decision: "record_only",
  };
}

const jpConfirmation = event(
  "m1",
  "Ibrahim Impact Foundation <info@ibrahimimpactfoundation.example>",
  "We received your JP WONDERS SCHOLARSHIP application",
  "Thank you for applying. We have received your application for the JP Wonders Scholarship.",
  "2026-12-30T12:38:00.000Z",
);
const jpInterview = event(
  "m2",
  "Ibrahim Impact Foundation <info@ibrahimimpactfoundation.example>",
  "Interview invitation: JP Wonders Scholarship",
  "We would like to invite you to interview for the JP Wonders Scholarship.",
  "2027-01-03T09:00:00.000Z",
);
const cobaltOffer = event(
  "m3",
  "Cobalt Finance <hiring@cobaltfinance.example>",
  "Your offer letter from Cobalt Finance",
  "Congratulations! We are pleased to offer you the Graduate Analyst position at Cobalt Finance.",
  "2026-12-29T10:05:00.000Z",
);

describe("lookback window", () => {
  it("defaults to 15 days and only accepts 15/30/90", () => {
    expect(normalizeLookbackDays(undefined)).toBe(15);
    expect(normalizeLookbackDays(30)).toBe(30);
    expect(normalizeLookbackDays(90)).toBe(90);
    expect(normalizeLookbackDays(45)).toBe(15);
    expect(buildRecruitingQuery()).toContain("newer_than:15d");
    expect(buildRecruitingQuery(90)).toContain("newer_than:90d");
    expect(buildRecruitingQuery(999)).toContain("newer_than:15d");
  });
});

describe("groupDiscoveryCandidates", () => {
  it("collapses same company+role emails into one, most advanced status", () => {
    const candidates = groupDiscoveryCandidates([
      jpInterview,
      jpConfirmation,
      cobaltOffer,
    ]);
    expect(candidates).toHaveLength(2);
    const jp = candidates.find((c) => c.company.includes("Ibrahim"));
    expect(jp?.status).toBe("Interview");
    expect(jp?.emailCount).toBe(2);
    expect(jp?.category).toBe("Scholarship");
    expect(jp?.sourceGmailMessageId).toBe("m2");
    expect(jp?.firstSeenAt).toBe("2026-12-30T12:38:00.000Z");
  });

  it("a stale confirmation never drags an interview backwards", () => {
    const stale = event(
      "m4",
      "Ibrahim Impact Foundation <info@ibrahimimpactfoundation.example>",
      "Application received: JP Wonders Scholarship",
      "We have received your application for the JP Wonders Scholarship.",
      "2027-01-05T09:00:00.000Z",
    );
    const [jp] = groupDiscoveryCandidates([jpInterview, stale]);
    expect(jp.status).toBe("Interview");
    expect(jp.emailCount).toBe(2);
  });

  it("keeps distinct roles at one company separate", () => {
    const other = event(
      "m5",
      "Cobalt Finance <hiring@cobaltfinance.example>",
      "Application received: Risk Analyst at Cobalt Finance",
      "Thank you for applying to Cobalt Finance. We have received your application for the Risk Analyst role.",
      "2026-12-28T10:05:00.000Z",
    );
    const candidates = groupDiscoveryCandidates([cobaltOffer, other]);
    expect(candidates).toHaveLength(2);
  });

  it("skips non-recruiting mail", () => {
    const promo = event(
      "m6",
      "Deals <deals@shop.example>",
      "Special offer inside",
      "Our biggest offer of the year. Shop now.",
      "2026-12-30T10:05:00.000Z",
    );
    expect(groupDiscoveryCandidates([promo])).toHaveLength(0);
  });

  it("infers categories", () => {
    expect(inferCategory("Future Leaders Scholarship")).toBe("Scholarship");
    expect(inferCategory("ML Research Fellowship")).toBe("Fellowship");
    expect(inferCategory("Software Engineer Intern")).toBe("Internship");
    expect(inferCategory("Graduate Analyst role")).toBe("Job");
  });
});

describe("planDiscovery", () => {
  const candidates = groupDiscoveryCandidates([jpConfirmation, cobaltOffer]);

  it("creates new, updates pending, suppresses dismissed/accepted/tracked", () => {
    const jp = candidates.find((c) => c.company.includes("Ibrahim"))!;
    const cobalt = candidates.find((c) => c.company.includes("Cobalt"))!;
    const plan = planDiscovery({
      candidates,
      existing: [
        {
          id: "sug-jp",
          dedupeKey: jp.dedupeKey,
          company: jp.company,
          role: jp.role,
          status: "dismissed",
        },
      ],
      applications: [
        {
          id: "app-1",
          userId: "user-1",
          title: cobalt.role ?? "Graduate Analyst",
          organization: cobalt.company,
          status: "Interview",
        },
      ],
    });
    expect(plan.create).toHaveLength(0);
    expect(plan.update).toHaveLength(0);
    expect(plan.suppressed).toBe(2);
  });

  it("refreshes a pending suggestion instead of duplicating it", () => {
    const [jp] = groupDiscoveryCandidates([jpConfirmation, jpInterview]);
    const plan = planDiscovery({
      candidates: [jp],
      existing: [
        {
          id: "sug-jp",
          dedupeKey: discoveryDedupeKey(jp.company, null),
          company: jp.company,
          role: null,
          status: "pending",
        },
      ],
      applications: [],
    });
    expect(plan.create).toHaveLength(0);
    expect(plan.update).toHaveLength(1);
    expect(plan.update[0].candidate.status).toBe("Interview");
  });
});

/* -------------------------------------------------- in-memory fake DB */

type Row = Record<string, unknown>;

class FakeQuery {
  private filters: ((row: Row) => boolean)[] = [];
  private op: "select" | "insert" | "update" | "upsert" | "delete" = "select";
  private payload: Row | Row[] | null = null;
  private returning = false;

  constructor(
    private db: FakeDb,
    private table: string,
  ) {}

  select() {
    if (this.op !== "select") this.returning = true;
    return this;
  }
  insert(payload: Row) {
    this.op = "insert";
    this.payload = payload;
    return this;
  }
  upsert(payload: Row | Row[]) {
    this.op = "upsert";
    this.payload = payload;
    return this;
  }
  update(payload: Row) {
    this.op = "update";
    this.payload = payload;
    return this;
  }
  delete() {
    this.op = "delete";
    return this;
  }
  eq(column: string, value: unknown) {
    this.filters.push((row) => row[column] === value);
    return this;
  }
  is(column: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) === value);
    return this;
  }
  not(column: string, _op: string, value: unknown) {
    this.filters.push((row) => (row[column] ?? null) !== value);
    return this;
  }
  gte(column: string, value: string) {
    this.filters.push((row) => String(row[column]) >= value);
    return this;
  }
  order() {
    return this;
  }
  limit() {
    return this;
  }

  private execute(): { data: Row[] | Row | null; error: null } {
    const rows = this.db.tables[this.table] ?? (this.db.tables[this.table] = []);
    const matched = rows.filter((row) =>
      this.filters.every((f) => f(row)),
    );
    if (this.op === "select") return { data: matched, error: null };
    if (this.op === "insert" || this.op === "upsert") {
      const incoming = Array.isArray(this.payload)
        ? this.payload
        : [this.payload as Row];
      const inserted: Row[] = [];
      for (const item of incoming) {
        if (
          this.op === "upsert" &&
          this.table === "suggested_applications" &&
          rows.some(
            (r) =>
              r.user_id === item.user_id &&
              r.source === item.source &&
              r.dedupe_key === item.dedupe_key,
          )
        )
          continue;
        const row = { id: `${this.table}-${rows.length + 1}`, ...item };
        rows.push(row);
        inserted.push(row);
      }
      return { data: this.returning ? inserted : null, error: null };
    }
    if (this.op === "update") {
      for (const row of matched) Object.assign(row, this.payload);
      return { data: this.returning ? matched : null, error: null };
    }
    // delete
    this.db.tables[this.table] = rows.filter((r) => !matched.includes(r));
    return { data: this.returning ? matched : null, error: null };
  }

  async maybeSingle() {
    const { data } = this.execute();
    const list = data as Row[];
    return { data: list[0] ?? null, error: null };
  }
  async single() {
    const { data } = this.execute();
    const list = data as Row[];
    return { data: list[0] ?? null, error: null };
  }
  then<T>(
    onFulfilled: (value: { data: Row[] | Row | null; error: null }) => T,
  ): Promise<T> {
    return Promise.resolve(this.execute()).then(onFulfilled);
  }
}

class FakeDb {
  tables: Record<string, Row[]> = {};
  from(table: string) {
    return new FakeQuery(this, table);
  }
}

function seedSuggestion(db: FakeDb) {
  db.tables.suggested_applications = [
    {
      id: "sug-1",
      user_id: "user-1",
      dedupe_key: "ibrahim impact foundation|jp wonders scholarship",
      company: "Ibrahim Impact Foundation",
      role: "JP Wonders Scholarship",
      category: "Scholarship",
      inferred_status: "Submitted",
      confidence: 0.93,
      source: "gmail",
      latest_email_event_id: "evt-1",
      source_gmail_message_id: "m1",
      status: "pending",
      extracted_date: null,
    },
  ];
  db.tables.email_events = [
    { id: "evt-1", user_id: "user-1", application_id: null },
  ];
  db.tables.applications = [];
  db.tables.application_activity = [];
}

describe("resolveDiscovered", () => {
  it("approve creates the application, accepts, links email, logs activity", async () => {
    const db = new FakeDb();
    seedSuggestion(db);
    const result = await resolveDiscovered(
      db as never,
      "user-1",
      "sug-1",
      "approve",
    );
    expect(result.status).toBe("accepted");
    expect(db.tables.applications).toHaveLength(1);
    expect(db.tables.applications[0]).toMatchObject({
      title: "JP Wonders Scholarship",
      organization: "Ibrahim Impact Foundation",
      category: "Scholarship",
      status: "Submitted",
    });
    expect(db.tables.suggested_applications[0].status).toBe("accepted");
    expect(db.tables.suggested_applications[0].accepted_application_id).toBe(
      result.applicationId,
    );
    expect(db.tables.email_events[0].application_id).toBe(
      result.applicationId,
    );
    expect(db.tables.application_activity).toHaveLength(1);
    expect(db.tables.application_activity[0].event_type).toBe(
      "application_discovered",
    );
    // Second approve is rejected, no duplicate application.
    await expect(
      resolveDiscovered(db as never, "user-1", "sug-1", "approve"),
    ).rejects.toThrow(/already been/);
    expect(db.tables.applications).toHaveLength(1);
  });

  it("dismiss marks dismissed and creates nothing", async () => {
    const db = new FakeDb();
    seedSuggestion(db);
    const result = await resolveDiscovered(
      db as never,
      "user-1",
      "sug-1",
      "dismiss",
    );
    expect(result).toEqual({ status: "dismissed", applicationId: null });
    expect(db.tables.applications).toHaveLength(0);
    expect(db.tables.suggested_applications[0].status).toBe("dismissed");
  });
});

describe("discoverApplications (backfill from stored events)", () => {
  it("creates suggestions from earlier unmatched events, suppresses dismissed", async () => {
    const db = new FakeDb();
    const now = new Date().toISOString();
    db.tables.email_events = [
      {
        id: "evt-1",
        user_id: "user-1",
        gmail_message_id: "m1",
        thread_id: null,
        sender: "info@ibrahimimpactfoundation.example",
        subject: "We received your JP WONDERS SCHOLARSHIP application",
        snippet: "We have received your application.",
        received_at: now,
        parsed_company: "Ibrahim Impact Foundation",
        parsed_role: "JP Wonders Scholarship",
        proposed_status: "Submitted",
        parse_confidence: 0.93,
        extracted_date: null,
        application_id: null,
        source: "gmail",
      },
      {
        id: "evt-2",
        user_id: "user-1",
        gmail_message_id: "m3",
        thread_id: null,
        sender: "hiring@cobaltfinance.example",
        subject: "Your offer letter from Cobalt Finance",
        snippet: "Pleased to offer you the Graduate Analyst position.",
        received_at: now,
        parsed_company: "Cobalt Finance",
        parsed_role: "Graduate Analyst",
        proposed_status: "Offer",
        parse_confidence: 0.95,
        extracted_date: null,
        application_id: null,
        source: "gmail",
      },
    ];
    db.tables.suggested_applications = [
      {
        id: "sug-old",
        user_id: "user-1",
        dedupe_key: "cobalt finance|graduate analyst",
        company: "Cobalt Finance",
        role: "Graduate Analyst",
        status: "dismissed",
        source: "gmail",
        inferred_status: "Offer",
        email_count: 1,
        last_seen_at: now,
      },
    ];
    db.tables.applications = [];

    const result = await discoverApplications(db as never, "user-1", {
      source: "gmail",
      lookbackDays: 15,
    });
    expect(result.created).toBe(1);
    expect(result.suppressed).toBe(1);
    const created = db.tables.suggested_applications.find(
      (r) => r.company === "Ibrahim Impact Foundation",
    );
    expect(created?.status).toBe("pending");
    expect(created?.latest_email_event_id).toBe("evt-1");

    // Re-running creates nothing new.
    const again = await discoverApplications(db as never, "user-1", {
      source: "gmail",
      lookbackDays: 15,
    });
    expect(again.created).toBe(0);
  });
});
