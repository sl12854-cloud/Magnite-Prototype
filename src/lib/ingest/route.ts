import { prisma } from "@/lib/prisma";
import { findSender, describeSender } from "@/lib/directory";
import { matchRoutingRule } from "@/lib/router/routingRules";
import { classifyCase } from "@/lib/router/classify";
import { NEEDS_REVIEW } from "@/lib/router/queues";
import { normaliseSubject, stripQuotedReply, parseAddress, nextCaseNumber, type InboundEmail } from "./email";

/**
 * The full routing pass for one inbound email (Q1 + Q3).
 *
 * Order matters and is the whole design:
 *   1. Identify the sender against the merged directory, not Salesforce alone.
 *   2. Check explicit routing rules. A match skips the model entirely.
 *   3. Otherwise classify, with the sender's account and products as context.
 *   4. Apply the confidence gate.
 *
 * `prepareCase` in ./email stays database-free so the classifier can be tested
 * without a database; this is the layer that knows about Prisma.
 */
export type RoutedCase = {
  caseNumber: string;
  subject: string;
  description: string | null;
  fromEmail: string;
  accountId: string | null;
  contactId: string | null;
  queue: string;
  initialQueue: string;
  confidence: number | null;
  intent: string | null;
  routingMode: "ai" | "rule" | "keyword";
  routingReason: string;
  senderMatch: string;
  senderProducts: string | null;
  senderOwner: string | null;
  attachmentBytes: number;
  status: string;
  receivedAt: Date;
  routedAt: Date;
};

export async function routeInboundEmail(
  email: InboundEmail,
  opts: { threshold?: number } = {},
): Promise<RoutedCase> {
  const receivedAt = email.receivedAt ?? new Date();
  const subject = normaliseSubject(email.subject);
  const body = email.body ? stripQuotedReply(email.body) : null;
  const fromEmail = parseAddress(email.from);

  // 1 ----------------------------------------------------------- the sender
  const match = await findSender(fromEmail);
  const matched = match.kind !== "unknown";
  const products =
    match.kind === "domain" ? match.products : match.person?.products ?? [];
  const accountId =
    match.kind === "domain" ? match.accountId : match.person?.accountId ?? null;
  const accountName =
    match.kind === "domain" ? match.accountName : match.person?.accountName ?? null;
  const accountOwner =
    match.kind === "domain" ? match.accountOwner : match.person?.accountOwner ?? null;

  const contact = await prisma.contact.findFirst({
    where: { email: fromEmail },
    select: { id: true },
  });

  const base = {
    caseNumber: nextCaseNumber(),
    subject,
    description: body,
    fromEmail,
    accountId,
    contactId: contact?.id ?? null,
    senderMatch: match.kind,
    senderProducts: products.length ? products.join(", ") : null,
    senderOwner: accountOwner,
    attachmentBytes: email.sizeBytes ?? Buffer.byteLength(email.body ?? "", "utf8"),
    receivedAt,
    routedAt: new Date(receivedAt.getTime() + 1000),
  };

  // 2 ------------------------------------------------------------- the rules
  const rule = await matchRoutingRule({ fromEmail, subject, body });
  if (rule) {
    return {
      ...base,
      queue: rule.queue,
      initialQueue: rule.queue,
      // A rule-routed case has no model confidence, and showing one would be
      // a lie. The UI renders this as a "rule" pill instead of a percentage.
      confidence: null,
      intent: null,
      routingMode: "rule",
      routingReason: `${rule.reason} ${describeSender(match)}`,
      status: "New",
    };
  }

  // 3 ----------------------------------------------------------- the model
  const result = await classifyCase(
    {
      subject,
      body,
      fromEmail,
      accountName,
      sender: { matched, description: describeSender(match), products, accountName },
    },
    { threshold: opts.threshold },
  );

  // 4 --------------------------------------------------------- the gate
  return {
    ...base,
    queue: result.queue,
    initialQueue: result.queue,
    confidence: result.confidence,
    intent: result.intent,
    routingMode: result.mode === "ai" ? "ai" : "keyword",
    routingReason: `${result.reason} ${describeSender(match)}`,
    status: result.queue === NEEDS_REVIEW ? "Needs review" : "New",
  };
}

/** Counters for the A1 header: how the inbox was actually decided (Q3). */
export async function routingCounters(since?: Date) {
  const where = since ? { receivedAt: { gte: since } } : {};
  const [auto, ruleRouted, review, unrouted] = await Promise.all([
    prisma.case.count({ where: { ...where, routingMode: { in: ["ai", "keyword"] }, initialQueue: { not: NEEDS_REVIEW } } }),
    prisma.case.count({ where: { ...where, routingMode: "rule" } }),
    prisma.case.count({ where: { ...where, initialQueue: NEEDS_REVIEW } }),
    prisma.case.count({ where: { ...where, queue: "support@ inbox (unrouted)" } }),
  ]);
  const decided = auto + ruleRouted + review;
  return {
    autoRouted: auto,
    ruleRouted,
    sentToReview: review,
    waitingInInbox: unrouted,
    autoRoutedPct: decided ? Math.round((auto / decided) * 100) : 0,
    ruleRoutedPct: decided ? Math.round((ruleRouted / decided) * 100) : 0,
    reviewPct: decided ? Math.round((review / decided) * 100) : 0,
  };
}
