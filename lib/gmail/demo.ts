import type { EmailMetadata } from "./types";

/**
 * Bundled sample emails for demo mode (no Google credentials configured).
 * Fictional companies/people; ids are prefixed `demo-` so demo rows are
 * easy to identify and delete. These exercise every parser status.
 */
export const DEMO_EMAILS: EmailMetadata[] = [
  {
    gmailMessageId: "demo-msg-001",
    threadId: "demo-thread-001",
    from: "Northwind Labs Careers <careers@northwindlabs.example>",
    subject: "Application received: Software Engineer Intern at Northwind Labs",
    snippet:
      "Thank you for applying to Northwind Labs. We have received your application for the Software Engineer Intern role and will review it shortly.",
    receivedAt: "2026-12-20T09:15:00.000Z",
    labelIds: ["INBOX"],
  },
  {
    gmailMessageId: "demo-msg-002",
    threadId: "demo-thread-002",
    from: "Helios Health via Greenhouse <no-reply@greenhouse.io>",
    subject: "Your online assessment for the Data Analyst role at Helios Health",
    snippet:
      "You are invited to complete the online assessment for the Data Analyst position. Please complete by 5 January 2027.",
    receivedAt: "2026-12-22T11:02:00.000Z",
    labelIds: ["INBOX"],
  },
  {
    gmailMessageId: "demo-msg-003",
    threadId: "demo-thread-003",
    from: "Brightpath Recruiting <talent@brightpath.example>",
    subject: "Interview invitation: Product Designer at Brightpath",
    snippet:
      "We would like to invite you to interview for the Product Designer role at Brightpath. Please schedule your interview this week.",
    receivedAt: "2026-12-27T14:40:00.000Z",
    labelIds: ["INBOX"],
  },
  {
    gmailMessageId: "demo-msg-004",
    threadId: "demo-thread-004",
    from: "Cobalt Finance <hiring@cobaltfinance.example>",
    subject: "Your offer letter from Cobalt Finance",
    snippet:
      "Congratulations! We are pleased to offer you the Graduate Analyst position at Cobalt Finance. Your offer letter is attached.",
    receivedAt: "2026-12-29T10:05:00.000Z",
    labelIds: ["INBOX"],
  },
  {
    gmailMessageId: "demo-msg-005",
    threadId: "demo-thread-005",
    from: "Marlin Retail Group <careers@marlinretail.example>",
    subject: "Update on your application to Marlin Retail Group",
    snippet:
      "Thank you for your interest in the Operations Associate role. We have decided to move forward with other candidates and will not be moving forward with your application.",
    receivedAt: "2026-12-30T08:30:00.000Z",
    labelIds: ["INBOX"],
  },
  {
    gmailMessageId: "demo-msg-006",
    threadId: "demo-thread-006",
    from: "Weekly Deals <deals@shop.example>",
    subject: "50% off ends tonight — special offer inside",
    snippet: "Our biggest offer of the year. Shop now and save on winter essentials.",
    receivedAt: "2026-12-30T18:12:00.000Z",
    labelIds: ["INBOX", "CATEGORY_PROMOTIONS"],
  },
];
