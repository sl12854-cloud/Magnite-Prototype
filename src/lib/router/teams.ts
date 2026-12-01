/**
 * The support groups a case can be routed to (S2 / Q2).
 *
 * Jared was asked for Magnite's real list and said no such list exists — he
 * had already asked HR. His advice in the 24 Nov call was to infer each team's
 * remit rather than wait, and to treat the result as a working draft his teams
 * would validate later. So every entry below carries `validated: false` and
 * the UI labels the list as pending his review. When his spreadsheet arrives,
 * only this file changes.
 *
 * The descriptions are not decoration: they are what the classifier is given
 * as the definition of each queue, so the wording is the routing logic.
 */
export type Team = {
  queue: string;
  /// One line, written for the classifier as much as for the reader.
  description: string;
  /// Typical subjects, used as few-shot anchors and shown in the queue tooltip.
  examples: string[];
  /// Product codes this team supports; a sender on these products is a signal.
  products: string[];
  validated: boolean;
};

export const TEAMS: Team[] = [
  {
    queue: "CTV Tech Ops",
    description:
      "Delivery problems on connected TV and streaming inventory: deals not serving, fill rate drops, ad pods, SSAI and player-side errors.",
    examples: [
      "Deal ID not delivering on connected TV",
      "Fill rate dropped on CTV inventory overnight",
      "Ad pod returning empty on our streaming app",
    ],
    products: ["STREAMING", "LINK"],
    validated: false,
  },
  {
    queue: "SpringServe Support",
    description:
      "The SpringServe ad server itself: VAST and VPAID errors, tag and waterfall configuration, routing rules inside the ad server, seat setup.",
    examples: [
      "VAST 303 errors on the preroll router",
      "SpringServe tag update broke our waterfall",
      "Ad server reporting discrepancy against our logs",
    ],
    products: ["SPRINGSERVE"],
    validated: false,
  },
  {
    queue: "DV+ Support",
    description:
      "The DV+ exchange and ClearLine buyer platform: seat creation, buyer access and log-in problems, bid and deal visibility for demand partners.",
    examples: [
      "New seat for our trading desk in DV+",
      "Cannot log in to ClearLine after a password reset",
      "ClearLine deal not visible to our buyers",
    ],
    products: ["DVPLUS", "CLEARLINE"],
    validated: false,
  },
  {
    queue: "Salesforce Ops",
    description:
      "Internal requests about Salesforce and Mandala themselves: field and picklist changes, reports, record merges and data hygiene. Senders are Magnite staff, not clients.",
    examples: [
      "Can we add a picklist to the Opportunity object",
      "Duplicate account records in Salesforce",
      "Salesforce report request for the CTV pipeline",
    ],
    products: [],
    validated: false,
  },
  {
    queue: "Billing & Finance",
    description:
      "Money: invoices and disputes, remittance, credit notes, payouts, revenue share and fee percentages, tax and vendor onboarding paperwork.",
    examples: [
      "Invoice does not match our monthly report",
      "Revenue share calculation looks wrong",
      "W-9 needed for vendor onboarding",
    ],
    products: [],
    validated: false,
  },
  {
    queue: "Legal & Contracts",
    description:
      "Contractual and privacy matters: MSA and DPA redlines, amendments, NDAs, signature requests, GDPR and data-processing questions.",
    examples: [
      "Redlines on MSA section 7 (data processing)",
      "DPA signature request",
      "NDA for an upcoming publisher conversation",
    ],
    products: [],
    validated: false,
  },
  {
    queue: "Client Services",
    description:
      "Relationship rather than system questions: who owns the account, introductions, check-ins, QBRs, and general how-does-this-work queries with no product fault behind them.",
    examples: [
      "Who is our account manager now",
      "Quarterly check-in scheduling",
      "General question about our Magnite setup",
    ],
    products: [],
    validated: false,
  },
];

export const TEAM_BY_QUEUE = new Map(TEAMS.map((t) => [t.queue, t]));

/** Anything still pending Jared's sign-off, for the banner on A1. */
export const ALL_TEAMS_VALIDATED = TEAMS.every((t) => t.validated);

/**
 * The block of text the classifier is given as its definition of the queues.
 * Keeping it generated from TEAMS means the prompt can never drift from the
 * list on screen.
 */
export function queueDefinitions(): string {
  return TEAMS.map(
    (t) => `- ${t.queue}: ${t.description} Examples: ${t.examples.join("; ")}.`,
  ).join("\n");
}
