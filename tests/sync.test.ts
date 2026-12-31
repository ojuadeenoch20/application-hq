import { describe, expect, it } from "vitest";
import { DEMO_EMAILS } from "@/lib/gmail/demo";
import { dedupeEmails, planSync, runSync, type SyncStore } from "@/lib/gmail/sync";
import type {
  ApplicationRecord,
  EmailMetadata,
  SyncPlan,
  UserGmailSettings,
} from "@/lib/gmail/types";
import { DEFAULT_SETTINGS } from "@/lib/gmail/types";

const applications: ApplicationRecord[] = [
  {
    id: "app-northwind",
    userId: "user-1",
    title: "Software Engineer Intern",
    organization: "Northwind Labs",
    status: "Preparing",
  },
  {
    id: "app-helios",
    userId: "user-1",
    title: "Data Analyst",
    organization: "Helios Health",
    status: "Submitted",
  },
  {
    id: "app-brightpath",
    userId: "user-1",
    title: "Product Designer",
    organization: "Brightpath",
    status: "Assessment",
  },
];

describe("dedupeEmails", () => {
  it("keeps the first copy of each gmail message id", () => {
    const { unique, duplicates } = dedupeEmails([
      DEMO_EMAILS[0],
      DEMO_EMAILS[0],
      DEMO_EMAILS[1],
    ]);
    expect(unique.map((e) => e.gmailMessageId)).toEqual([
      "demo-msg-001",
      "demo-msg-002",
    ]);
    expect(duplicates).toBe(1);
  });
});

describe("planSync", () => {
  it("plans suggestions for matched demo emails and ignores the newsletter", () => {
    const plan = planSync({
      emails: DEMO_EMAILS,
      applications,
      existingMessageIds: new Set(),
    });
    expect(plan.ignoredNonRecruiting).toBe(1);
    expect(plan.skippedDuplicates).toBe(0);
    const decisions = plan.events.map((e) => [
      e.email.gmailMessageId,
      e.parsed.status,
      e.decision,
    ]);
    expect(decisions).toContainEqual(["demo-msg-001", "Submitted", "suggest"]);
    expect(decisions).toContainEqual(["demo-msg-002", "Assessment", "suggest"]);
    expect(decisions).toContainEqual(["demo-msg-003", "Interview", "suggest"]);
    // Offer/rejection demo emails have no tracked application: record only.
    expect(decisions).toContainEqual(["demo-msg-004", "Offer", "record_only"]);
    expect(decisions).toContainEqual(["demo-msg-005", "Rejected", "record_only"]);
  });

  it("is idempotent: already-seen message ids produce no new events", () => {
    const first = planSync({
      emails: DEMO_EMAILS,
      applications,
      existingMessageIds: new Set(),
    });
    const seen = new Set(first.events.map((e) => e.email.gmailMessageId));
    const second = planSync({
      emails: DEMO_EMAILS,
      applications,
      existingMessageIds: seen,
    });
    expect(second.events).toHaveLength(0);
    expect(second.skippedDuplicates).toBe(first.events.length);
  });

  it("counts duplicates inside a single batch once", () => {
    const plan = planSync({
      emails: [DEMO_EMAILS[0], DEMO_EMAILS[0], DEMO_EMAILS[0]],
      applications,
      existingMessageIds: new Set(),
    });
    expect(plan.events).toHaveLength(1);
    expect(plan.skippedDuplicates).toBe(2);
  });

  it("auto-applies in-plan so later emails see the updated status", () => {
    const followUp: EmailMetadata = {
      gmailMessageId: "demo-msg-007",
      from: "Northwind Labs Careers <careers@northwindlabs.example>",
      subject: "Interview invitation: Software Engineer Intern at Northwind Labs",
      snippet:
        "We would like to invite you to interview for the Software Engineer Intern role at Northwind Labs.",
      receivedAt: "2026-12-28T09:00:00.000Z",
    };
    const plan = planSync({
      emails: [DEMO_EMAILS[0], followUp],
      applications,
      existingMessageIds: new Set(),
      settings: { autoApplyEnabled: true, autoApplyThreshold: 0.85 },
    });
    expect(plan.events.map((e) => e.decision)).toEqual([
      "auto_apply",
      "auto_apply",
    ]);
    expect(plan.events[1].match?.application.status).toBe("Submitted");
  });
});

/** In-memory SyncStore mirroring the repository's idempotency contract. */
function memoryStore(settings: UserGmailSettings = DEFAULT_SETTINGS) {
  const storedIds = new Set<string>();
  const apps = applications.map((a) => ({ ...a }));
  let suggestions = 0;
  const store: SyncStore = {
    listApplications: async () => apps.map((a) => ({ ...a })),
    listExistingMessageIds: async () => new Set(storedIds),
    getSettings: async () => settings,
    applyPlan: async (_userId: string, plan: SyncPlan) => {
      let newEvents = 0;
      let suggestionsCreated = 0;
      let autoApplied = 0;
      let unmatched = 0;
      for (const event of plan.events) {
        if (storedIds.has(event.email.gmailMessageId)) continue;
        storedIds.add(event.email.gmailMessageId);
        newEvents += 1;
        if (!event.match) unmatched += 1;
        if (event.decision === "suggest") {
          suggestions += 1;
          suggestionsCreated += 1;
        }
        if (event.decision === "auto_apply" && event.match && event.parsed.status) {
          const target = apps.find((a) => a.id === event.match?.application.id);
          if (target && target.status === event.match.application.status) {
            target.status = event.parsed.status;
            autoApplied += 1;
          }
        }
      }
      return { newEvents, suggestionsCreated, autoApplied, unmatched, discoveredCreated: 0, discoveredUpdated: 0 };
    },
  };
  return { store, apps, suggestionCount: () => suggestions };
}

describe("runSync (orchestration)", () => {
  it("second sync over the same mailbox is a no-op", async () => {
    const { store, suggestionCount } = memoryStore();
    const first = await runSync({
      userId: "user-1",
      emails: DEMO_EMAILS,
      store,
      demo: true,
    });
    expect(first.newEvents).toBe(5);
    expect(first.suggestionsCreated).toBe(3);
    expect(first.autoApplied).toBe(0); // default: always ask
    expect(first.ignoredNonRecruiting).toBe(1);
    expect(first.lookbackDays).toBe(15);

    const second = await runSync({
      userId: "user-1",
      emails: DEMO_EMAILS,
      store,
      demo: true,
    });
    expect(second.newEvents).toBe(0);
    expect(second.suggestionsCreated).toBe(0);
    expect(second.skippedDuplicates).toBe(5);
    expect(suggestionCount()).toBe(3);
  });

  it("auto-applies high-confidence matches only when the user opted in", async () => {
    const { store, apps } = memoryStore({
      autoApplyEnabled: true,
      autoApplyThreshold: 0.85,
      retentionDays: 365,
      lookbackDays: 15,
    });
    const summary = await runSync({
      userId: "user-1",
      emails: DEMO_EMAILS,
      store,
      demo: true,
    });
    expect(summary.autoApplied).toBe(3);
    expect(summary.suggestionsCreated).toBe(0);
    expect(apps.find((a) => a.id === "app-northwind")?.status).toBe("Submitted");
    expect(apps.find((a) => a.id === "app-helios")?.status).toBe("Assessment");
    expect(apps.find((a) => a.id === "app-brightpath")?.status).toBe("Interview");
  });
});
