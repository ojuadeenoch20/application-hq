import { describe, expect, it } from "vitest";
import { DEMO_EMAILS } from "@/lib/gmail/demo";
import { extractDate, parseEmail, parseSender } from "@/lib/gmail/parser";
import type { EmailMetadata } from "@/lib/gmail/types";

function email(partial: Partial<EmailMetadata>): EmailMetadata {
  return {
    gmailMessageId: "msg-1",
    from: "Acme Careers <careers@acme.example>",
    subject: "",
    snippet: "",
    receivedAt: "2026-12-20T09:00:00.000Z",
    ...partial,
  };
}

describe("parseEmail status rules", () => {
  it("maps application confirmation to Submitted with company and role", () => {
    const parsed = parseEmail(
      email({
        subject: "Application received: Software Engineer Intern at Northwind Labs",
        from: "Northwind Labs Careers <careers@northwindlabs.example>",
        snippet:
          "Thank you for applying to Northwind Labs. We have received your application for the Software Engineer Intern role.",
      }),
    );
    expect(parsed.isRecruiting).toBe(true);
    expect(parsed.status).toBe("Submitted");
    expect(parsed.company).toBe("Northwind Labs");
    expect(parsed.role).toBe("Software Engineer Intern");
    expect(parsed.parseConfidence).toBeGreaterThan(0.9);
  });

  it("maps online assessment / OA invites to Assessment and extracts deadline", () => {
    const parsed = parseEmail(
      email({
        from: "Helios Health via Greenhouse <no-reply@greenhouse.io>",
        subject: "Your online assessment for the Data Analyst role at Helios Health",
        snippet:
          "Complete the online assessment for the Data Analyst position. Please complete by 5 January 2027.",
      }),
    );
    expect(parsed.status).toBe("Assessment");
    expect(parsed.company).toBe("Helios Health");
    expect(parsed.role).toBe("Data Analyst");
    expect(parsed.extractedDate).toBe("2027-01-05");
    expect(parsed.signals).toContain("sender:ats");
  });

  it("recognises coding-challenge platforms as Assessment", () => {
    const parsed = parseEmail(
      email({
        from: "HackerRank <noreply@hackerrank.com>",
        subject: "Coding challenge invitation",
        snippet: "You have been invited to a coding challenge for the Backend Engineer position.",
      }),
    );
    expect(parsed.status).toBe("Assessment");
  });

  it("maps interview invitations to Interview", () => {
    const parsed = parseEmail(
      email({
        from: "Brightpath Recruiting <talent@brightpath.example>",
        subject: "Interview invitation: Product Designer at Brightpath",
        snippet:
          "We would like to invite you to interview for the Product Designer role at Brightpath.",
      }),
    );
    expect(parsed.status).toBe("Interview");
    expect(parsed.company).toBe("Brightpath");
    expect(parsed.role).toBe("Product Designer");
  });

  it("maps offer letters to Offer", () => {
    const parsed = parseEmail(
      email({
        from: "Cobalt Finance <hiring@cobaltfinance.example>",
        subject: "Your offer letter from Cobalt Finance",
        snippet:
          "Congratulations! We are pleased to offer you the Graduate Analyst position at Cobalt Finance.",
      }),
    );
    expect(parsed.status).toBe("Offer");
    expect(parsed.company).toBe("Cobalt Finance");
  });

  it("maps rejections to Rejected even when an interview is mentioned", () => {
    const parsed = parseEmail(
      email({
        subject: "Update on your application to Marlin Retail Group",
        from: "Marlin Retail Group <careers@marlinretail.example>",
        snippet:
          "Thank you for interviewing with us. We have decided to move forward with other candidates and will not be moving forward with your application.",
      }),
    );
    expect(parsed.status).toBe("Rejected");
    expect(parsed.company).toBe("Marlin Retail Group");
  });

  it("does not treat a shopping 'offer' newsletter as a job offer", () => {
    const parsed = parseEmail(
      email({
        from: "Weekly Deals <deals@shop.example>",
        subject: "50% off ends tonight — special offer inside",
        snippet: "Our biggest offer of the year. Shop now and save.",
      }),
    );
    expect(parsed.isRecruiting).toBe(false);
    expect(parsed.status).toBeNull();
  });

  it("ignores unrelated email", () => {
    const parsed = parseEmail(
      email({
        from: "News <news@example.com>",
        subject: "Your weekly digest",
        snippet: "Top stories this week.",
      }),
    );
    expect(parsed.isRecruiting).toBe(false);
    expect(parsed.parseConfidence).toBe(0);
  });

  it("parses every bundled demo email to its expected status", () => {
    const statuses = DEMO_EMAILS.map((e) => parseEmail(e).status);
    expect(statuses).toEqual([
      "Submitted",
      "Assessment",
      "Interview",
      "Offer",
      "Rejected",
      null,
    ]);
  });
});

describe("parseSender / extractDate", () => {
  it("extracts display name and domain", () => {
    expect(parseSender('"Acme Careers" <Careers@Acme.example>')).toEqual({
      displayName: "Acme Careers",
      email: "careers@acme.example",
      domain: "acme.example",
    });
  });

  it("extracts US-style dates and rolls the year forward when needed", () => {
    expect(
      extractDate("Please respond by January 10", "2026-12-20T09:00:00.000Z"),
    ).toBe("2027-01-10");
    expect(
      extractDate("Interview on 3 February 2027", "2026-12-20T09:00:00.000Z"),
    ).toBe("2027-02-03");
    expect(extractDate("No date here", "2026-12-20T09:00:00.000Z")).toBeNull();
  });
});
