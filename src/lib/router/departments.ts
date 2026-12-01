import type { TeamQueue } from "./assign";

/**
 * What each department behind support@ is for. This file is the routing
 * model's training data (src/lib/router/model.ts learns from `examples`), and
 * the same text is what a person reads to understand why a case went where
 * it did.
 *
 * Magnite sits between the people who sell ad space (publishers, streaming
 * apps, CTV channels: the "billboards") and the people who buy it (agencies,
 * trading desks, brands). So the support inbox gets three kinds of mail:
 *   - platform problems: ads not serving, deals not delivering, tags erroring
 *     (CTV Tech Ops, SpringServe Support, DV+ Support, by platform)
 *   - money and paper: invoices, payouts, contracts, privacy terms
 *     (Billing & Finance, Legal & Contracts)
 *   - the relationship and our own tooling
 *     (Client Services, and Salesforce Ops for internal requests)
 *
 * To fix a wrong route, add the email's wording as an example under the
 * department and responsibility that should have taken it. That retrains the
 * model on the next start; nothing learns silently from corrections.
 */

export type Responsibility = {
  /** Short label, shown on the case as its intent. */
  intent: string;
  /** Requests written the way clients and colleagues actually write them. */
  examples: string[];
};

export type Department = {
  queue: TeamQueue;
  /** One line: what the team is for. */
  mission: string;
  /** Who usually writes in. */
  senders: string;
  /** Platforms or systems the team owns. */
  owns: string[];
  /**
   * Terms that on their own name this team's area. Used for one thing: a
   * subject naming two teams' terms ("contract" and "unpaid invoice") is a
   * split request and goes to Needs review. Deliberately narrow; words every
   * team uses ("tag", "seat", "report") are left out.
   */
  signals: string[];
  responsibilities: Responsibility[];
  /** Look-alike requests that belong to another team, and where they go. */
  handoffs: { looksLike: string; goesTo: TeamQueue | "Needs review" }[];
};

export const DEPARTMENTS: Department[] = [
  {
    queue: "CTV Tech Ops",
    mission: "Keeps ads delivering on connected TV and streaming apps sold through Magnite Streaming.",
    senders: "Ad ops and engineering at streaming publishers and CTV channels; sometimes buyers whose CTV deal is not spending.",
    owns: ["Magnite Streaming (CTV/OTT SSP)", "Private marketplace deals on CTV inventory", "Server-side ad insertion and ad pods"],
    signals: ["connected tv", "ott", "ssai", "ad pod", "ad break", "streaming platform"],
    responsibilities: [
      {
        intent: "Deal activation check",
        examples: [
          "Our CTV deal ID is live but not delivering any impressions",
          "PMP deal on the streaming platform shows zero bids",
          "Deal ID missing from the streaming platform UI",
          "Buyer says the connected TV deal is not spending",
          "Can you check why deal 77120 on CTV inventory has no bid requests",
          "Programmatic guaranteed deal on our OTT app is not pacing",
        ],
      },
      {
        intent: "CTV delivery drop",
        examples: [
          "Fill rate on our CTV app fell sharply this week",
          "Streaming impressions down 40 percent since the platform release",
          "Connected TV fill dropped after we changed our floors",
          "OTT revenue fell off a cliff overnight on Roku and Fire TV",
          "No bids coming in on our streaming inventory",
          "CTV win rate collapsed on the living room devices",
        ],
      },
      {
        intent: "Ad pod and playback",
        examples: [
          "Ad pods coming back empty in our streaming app",
          "Ad break length does not match the pod we requested",
          "SSAI stitching fails and the manifest times out",
          "Bitrate of the CTV creative does not match our player",
          "Duplicate ads in the same ad break on connected TV",
          "Mid-roll pod on our OTT player plays a black slate",
        ],
      },
    ],
    handoffs: [
      { looksLike: "VAST or VPAID tag errors on the ad server", goesTo: "SpringServe Support" },
      { looksLike: "A buyer cannot see or bid on a deal in their seat", goesTo: "DV+ Support" },
      { looksLike: "CTV invoice or payout numbers", goesTo: "Billing & Finance" },
    ],
  },
  {
    queue: "SpringServe Support",
    mission: "Runs the SpringServe ad server: video tags, waterfalls and the routers that decide which demand plays.",
    senders: "Publisher ad ops teams who traffic their own video ads in SpringServe.",
    owns: ["SpringServe ad server", "Supply and demand tags", "Waterfalls, routers and ad server reporting"],
    signals: ["springserve", "vast", "vpaid", "waterfall", "ad server", "router"],
    responsibilities: [
      {
        intent: "Router error",
        examples: [
          "Seeing VAST 303 and 402 errors on our preroll",
          "The router is throwing timeouts on our video supply tag",
          "Waterfall stopped after the last tag update in SpringServe",
          "Supply router latency spiked and we lost requests",
          "VAST error rate climbing on the preroll router",
          "Demand tag in our waterfall keeps returning empty VAST",
        ],
      },
      {
        intent: "Tag and creative setup",
        examples: [
          "VPAID creative will not render through SpringServe",
          "Need help setting up a new supply tag in SpringServe",
          "Macros are not passing through on our demand tag",
          "Tag update in the ad server broke our player integration",
          "How do I add a new demand partner to the SpringServe waterfall",
          "SpringServe seat fee or tag settings look wrong after setup",
        ],
      },
      {
        intent: "Ad server reporting",
        examples: [
          "SpringServe impressions do not match our first party logs",
          "Ad server report shows a discrepancy with the demand partner",
          "Request counts in SpringServe reporting look doubled",
          "Opportunity numbers in the ad server dashboard dropped",
        ],
      },
    ],
    handoffs: [
      { looksLike: "The streaming deal itself is not delivering", goesTo: "CTV Tech Ops" },
      { looksLike: "The invoice for SpringServe fees is wrong", goesTo: "Billing & Finance" },
    ],
  },
  {
    queue: "DV+ Support",
    mission: "Supports buyers and sellers on Magnite DV+ (desktop and mobile) and ClearLine, the buyer-direct path.",
    senders: "Agency trading desks and DSP users, plus publisher ops on display and mobile.",
    owns: ["Magnite DV+ (display, mobile, video outside CTV)", "ClearLine", "Seats, user access and SSO"],
    signals: ["dv+", "clearline", "sso", "trading desk", "password"],
    responsibilities: [
      {
        intent: "Seat creation",
        examples: [
          "We need a new seat for our agency trading desk",
          "Please set up a buyer seat for our holding company team",
          "Create a ClearLine seat for our new agency client",
          "Seat ID request for our DSP on DV+",
        ],
      },
      {
        intent: "Access issue",
        examples: [
          "I can not log in to ClearLine after resetting my password",
          "Add three new traders as users on our DV+ seat",
          "SSO login keeps failing for our team",
          "Locked out of the DV+ console",
          "Please remove a trader who left from our seat access",
          "Password reset email never arrives for the buyer UI",
        ],
      },
      {
        intent: "Buyer deal visibility",
        examples: [
          "Our buyers can not see the ClearLine deal in their DSP",
          "Bid responses for one buyer are dropping on DV+",
          "Deal not showing in the buyer seat on display inventory",
          "Mobile app deal on DV+ gets bids but no wins",
        ],
      },
    ],
    handoffs: [
      { looksLike: "The deal is on CTV or streaming inventory", goesTo: "CTV Tech Ops" },
      { looksLike: "Someone at Magnite needs Salesforce access", goesTo: "Salesforce Ops" },
    ],
  },
  {
    queue: "Salesforce Ops",
    mission: "Internal team that runs Salesforce and Mandala for Magnite's own sales and marketing staff.",
    senders: "Magnite employees (an @magnite.com address); almost never a client.",
    owns: ["Salesforce objects, fields and picklists", "Reports and dashboards", "Mandala", "Account and contact data quality"],
    signals: ["salesforce", "picklist", "mandala", "dashboard"],
    responsibilities: [
      {
        intent: "Salesforce field request",
        examples: [
          "Can we add a new picklist value to the Opportunity stage",
          "Need a checkbox field on the Contact object for marketing consent",
          "Please make the renewal date field required on Opportunity",
          "Add a custom field to Account for revenue tier",
        ],
      },
      {
        intent: "Report request",
        examples: [
          "Build me a Salesforce report of the CTV pipeline by region",
          "Dashboard request for renewals closing this quarter",
          "Can I get a report of leads by campaign source",
          "Export of opportunities owned by the EMEA team",
        ],
      },
      {
        intent: "Data cleanup",
        examples: [
          "Duplicate account records in Salesforce need merging",
          "Mandala is mapping contacts to the wrong account",
          "Lead assignment rule sends everything to one rep",
          "Account owner field is out of date after the reorg",
        ],
      },
    ],
    handoffs: [
      { looksLike: "A client asks who their account manager is", goesTo: "Client Services" },
      { looksLike: "A contract record needs a signature", goesTo: "Legal & Contracts" },
    ],
  },
  {
    queue: "Billing & Finance",
    mission: "Bills buyers, pays publishers, and answers anything about an amount of money owed or paid.",
    senders: "Accounts payable and finance teams at agencies and publishers.",
    owns: ["Invoices and credit notes", "Publisher payouts and revenue share", "Tax and vendor forms", "Collections"],
    signals: ["invoice", "billing", "billed", "payment", "remittance", "payout", "credit note", "w-9", "vat"],
    responsibilities: [
      {
        intent: "Billing discrepancy",
        examples: [
          "Invoice total does not match our delivery report",
          "We were billed for impressions we did not receive",
          "Invoice shows last month's rate instead of the new one",
          "We were billed 15 percent but our rate is 12 percent",
          "Duplicate charge on this month's invoice",
          "Please issue a credit note for the disputed invoice",
        ],
      },
      {
        intent: "Payment and remittance",
        examples: [
          "Sending remittance advice for the October payment",
          "When will the overdue invoice be paid",
          "Payment was sent by wire, please confirm receipt",
          "Unpaid invoice reminder from accounts receivable",
          "Can we change our payment terms to net 60",
        ],
      },
      {
        intent: "Publisher payout",
        examples: [
          "Our payout for last month has not arrived",
          "Revenue share calculation on the publisher statement looks wrong",
          "Publisher earnings statement missing the CTV line",
          "Payout amount is lower than the revenue in the dashboard",
        ],
      },
      {
        intent: "Vendor and tax forms",
        examples: [
          "Please send your W-9 for our vendor onboarding",
          "We need a W-8BEN and bank details form",
          "Vendor setup form for our accounts payable system",
          "VAT number missing from the invoice",
          "Purchase order number needs to be on the invoice",
        ],
      },
    ],
    handoffs: [
      { looksLike: "The fee is configured wrong on a seat or tag (a platform setting)", goesTo: "SpringServe Support" },
      { looksLike: "The client wants to change the rate written in the contract", goesTo: "Legal & Contracts" },
      { looksLike: "An unpaid invoice and a contract question in one email", goesTo: "Needs review" },
    ],
  },
  {
    queue: "Legal & Contracts",
    mission: "Negotiates and signs the paper: MSAs, DPAs, NDAs, amendments, and privacy obligations.",
    senders: "In-house counsel and legal ops at clients, and Magnite sales asking for paperwork.",
    owns: ["Master service agreements and amendments", "Data processing agreements and privacy (GDPR, CCPA)", "NDAs and signatures", "Terminations"],
    signals: ["contract", "msa", "dpa", "nda", "redline", "amendment", "gdpr", "counsel", "termination"],
    responsibilities: [
      {
        intent: "Contract review",
        examples: [
          "Attached are our redlines to the master service agreement",
          "Comments on the indemnity clause in the MSA",
          "Please review the amendment adding a new seat to our agreement",
          "Our counsel has questions on section 9 liability",
          "Contract renewal, who signs on your side",
        ],
      },
      {
        intent: "Privacy and data processing",
        examples: [
          "Need your data processing agreement signed for GDPR",
          "Our DPA needs a signature before the campaign launches",
          "Our DPO is asking about data processing and sub processors",
          "CCPA data deletion obligations under our agreement",
          "Standard contractual clauses for transfers outside the EU",
        ],
      },
      {
        intent: "NDA and signature",
        examples: [
          "Mutual NDA before the publisher partnership call",
          "DocuSign for the NDA has not arrived",
          "Please countersign the agreement and send it back",
          "Who is authorised to sign the amendment",
          "E-signature request for the signed agreement copy",
        ],
      },
      {
        intent: "Termination notice",
        examples: [
          "Formal notice of termination of our agreement",
          "We intend not to renew the MSA at the end of the term",
          "What is the notice period to terminate the contract",
        ],
      },
    ],
    handoffs: [
      { looksLike: "The invoice amount is wrong (not the contract terms)", goesTo: "Billing & Finance" },
      { looksLike: "An unpaid invoice and a contract question in one email", goesTo: "Needs review" },
    ],
  },
  {
    queue: "Client Services",
    mission: "Owns the relationship: who the client talks to, regular check-ins, and anything general about working with Magnite.",
    senders: "Client leadership and day-to-day contacts at agencies and publishers.",
    owns: ["Account manager assignments", "QBRs and check-ins", "Introductions and escalations", "General how-to questions"],
    signals: ["account manager", "qbr", "introduction"],
    responsibilities: [
      {
        intent: "Account contact request",
        examples: [
          "Our account manager left, who is the new contact for us",
          "Who should we talk to at Magnite about our partnership",
          "Please introduce us to the new ad ops lead",
          "Can you connect us with someone on the sales side",
        ],
      },
      {
        intent: "Check-in and QBR",
        examples: [
          "Let us schedule our quarterly business review",
          "Can we set up a check-in call next week",
          "Please send the QBR deck ahead of our meeting",
          "Monthly catch up with our account team",
        ],
      },
      {
        intent: "General question",
        examples: [
          "General question about how our Magnite setup works",
          "Do you offer training for our new team members",
          "Where can I find documentation on getting started",
          "Feedback on our experience working with Magnite this year",
        ],
      },
    ],
    handoffs: [
      { looksLike: "Login or access trouble", goesTo: "DV+ Support" },
      { looksLike: "Anything with an invoice amount in it", goesTo: "Billing & Finance" },
    ],
  },
];

/** Flatten to (text, queue, intent) rows for training. */
export function trainingRows(departments: Department[] = DEPARTMENTS) {
  return departments.flatMap((d) =>
    d.responsibilities.flatMap((r) => r.examples.map((text) => ({ text, queue: d.queue, intent: r.intent }))),
  );
}
