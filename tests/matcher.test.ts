import { describe, expect, it } from "vitest";
import {
  combinedConfidence,
  decideAction,
  findBestMatch,
  scoreMatch,
  similarity,
  statusPlausibility,
} from "@/lib/gmail/matcher";
import { parseEmail } from "@/lib/gmail/parser";
import type { ApplicationRecord, EmailMetadata } from "@/lib/gmail/types";

const app = (partial: Partial<ApplicationRecord>): ApplicationRecord => ({
  id: "app-1",
  userId: "user-1",
  title: "Software Engineer Intern",
  organization: "Northwind Labs",
  status: "Preparing",
  ...partial,
});

const confirmation: EmailMetadata = {
  gmailMessageId: "m1",
  from: "Northwind Labs Careers <careers@northwindlabs.example>",
  subject: "Application received: Software Engineer Intern at Northwind Labs",
  snippet:
    "Thank you for applying to Northwind Labs. We have received your application for the Software Engineer Intern role.",
  receivedAt: "2026-12-20T09:00:00.000Z",
};

describe("similarity", () => {
  it("scores exact, containment, partial and unrelated names", () => {
    expect(similarity("Northwind Labs", "northwind labs")).toBe(1);
    expect(similarity("Northwind", "Northwind Labs")).toBe(0.9);
    expect(similarity("Northwind Labs", "Northwind Health")).toBeCloseTo(1 / 3);
    expect(similarity("Acme", "Globex")).toBe(0);
    expect(similarity(null, "Acme")).toBe(0);
  });
});

describe("findBestMatch / scoreMatch", () => {
  it("matches on company + role with high confidence", () => {
    const parsed = parseEmail(confirmation);
    const match = findBestMatch(parsed, [
      app({ id: "other", organization: "Globex", title: "Designer" }),
      app({}),
    ]);
    expect(match?.application.id).toBe("app-1");
    expect(match?.matchConfidence).toBeGreaterThan(0.9);
    expect(combinedConfidence(parsed, match)).toBeGreaterThan(0.9);
  });

  it("does not match a same-title role at a different company", () => {
    const parsed = parseEmail(confirmation);
    const match = findBestMatch(parsed, [
      app({ organization: "Globex Corporation" }),
    ]);
    expect(match).toBeNull();
    expect(scoreMatch(parsed, app({ organization: "Globex" })).matchConfidence)
      .toBeLessThanOrEqual(0.4);
  });

  it("still matches on company alone when no role was parsed", () => {
    const parsed = parseEmail({
      ...confirmation,
      subject: "Update on your application to Northwind Labs",
      snippet: "We will not be moving forward with your application.",
    });
    expect(parsed.role).toBeNull();
    const match = findBestMatch(parsed, [app({ status: "Interview" })]);
    expect(match?.application.id).toBe("app-1");
    expect(match?.matchConfidence).toBeGreaterThan(0.85);
  });
});

describe("statusPlausibility", () => {
  it("allows forward and terminal moves, penalises backwards/terminal", () => {
    expect(statusPlausibility("Preparing", "Submitted")).toBe(1);
    expect(statusPlausibility("Submitted", "Interview")).toBe(0.85);
    expect(statusPlausibility("Interview", "Rejected")).toBe(1);
    expect(statusPlausibility("Interview", "Submitted")).toBe(0.25);
    expect(statusPlausibility("Rejected", "Interview")).toBe(0.1);
    expect(statusPlausibility("Offer", "Offer")).toBe(1);
  });
});

describe("decideAction / auto-apply policy", () => {
  const parsed = parseEmail(confirmation);
  const match = findBestMatch(parsed, [app({})]);

  it("defaults to asking the user (suggest), even at high confidence", () => {
    expect(decideAction({ parsed, match })).toBe("suggest");
    expect(
      decideAction({ parsed, match, settings: { autoApplyEnabled: false } }),
    ).toBe("suggest");
  });

  it("auto-applies only when enabled AND combined confidence meets threshold", () => {
    expect(
      decideAction({
        parsed,
        match,
        settings: { autoApplyEnabled: true, autoApplyThreshold: 0.9 },
      }),
    ).toBe("auto_apply");
    expect(
      decideAction({
        parsed,
        match,
        settings: { autoApplyEnabled: true, autoApplyThreshold: 0.995 },
      }),
    ).toBe("suggest");
  });

  it("never auto-applies a backwards or post-terminal move", () => {
    const backwards = findBestMatch(parsed, [app({ status: "Interview" })]);
    expect(
      decideAction({
        parsed,
        match: backwards,
        settings: { autoApplyEnabled: true, autoApplyThreshold: 0.5 },
      }),
    ).toBe("suggest");

    const terminal = findBestMatch(parsed, [app({ status: "Rejected" })]);
    expect(
      decideAction({
        parsed,
        match: terminal,
        settings: { autoApplyEnabled: true, autoApplyThreshold: 0.5 },
      }),
    ).not.toBe("auto_apply");
  });

  it("records only when already in the proposed status or unmatched", () => {
    const sameStatus = findBestMatch(parsed, [app({ status: "Submitted" })]);
    expect(decideAction({ parsed, match: sameStatus })).toBe("record_only");
    expect(decideAction({ parsed, match: null })).toBe("record_only");
  });

  it("ignores non-recruiting email", () => {
    const junk = parseEmail({
      ...confirmation,
      subject: "Sale ends tonight",
      snippet: "Biggest offer of the year.",
      from: "Deals <deals@shop.example>",
    });
    expect(decideAction({ parsed: junk, match: null })).toBe("ignore");
  });
});
