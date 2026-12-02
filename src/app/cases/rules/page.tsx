import { prisma } from "@/lib/prisma";
import { UNROUTED, thresholdFor } from "@/lib/router/queues";
import { classifyCase } from "@/lib/router/classify";
import { pastCases, suggestRules } from "@/lib/router/routingRules";
import { ruleHistory, type History } from "@/lib/router/ruleMatch";
import { findSender, describeSender } from "@/lib/directory";
import { domainOf, isGenericMailbox } from "@/lib/directory-util";
import { Rail } from "../shell";
import { RuleFlow, type Candidate, type SampleCase, type Suggestion } from "./RuleFlow";

export const dynamic = "force-dynamic";

/**
 * Routing rules flow: the "rules only" workflow as a node canvas.
 *
 *   support@ inbox → rule, rule, … (sender, mailbox, domain, keyword) → scorer
 *   each rule's "match" port is wired to a queue card.
 *
 * Every email on the canvas is scored here, on the server, the same way the
 * Run button will score it, so the canvas can show the whole path: which rule
 * touches it, what the scorer thinks, and where it ends up. That is what lets
 * the toolbar say how many emails reach a team without a person.
 */
const SAMPLE_SIZE = 12;
const PALETTE_DOMAINS = 24;
const PALETTE_SENDERS = 12;

export const metadata = { title: "Routing rules · Mandala" };

export default async function RulesFlowPage() {
  const [rules, waiting, recentCases, suggestions, past] = await Promise.all([
    prisma.routingRule.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.case.findMany({
      where: { queue: UNROUTED },
      orderBy: { receivedAt: "asc" },
      select: { id: true, caseNumber: true, fromEmail: true, subject: true, description: true, queue: true, account: { select: { name: true } } },
    }),
    prisma.case.findMany({
      where: { queue: { not: UNROUTED } },
      orderBy: { receivedAt: "desc" },
      take: 1500,
      select: { id: true, caseNumber: true, fromEmail: true, subject: true, description: true, queue: true, account: { select: { name: true } } },
    }),
    suggestRules(),
    pastCases(),
  ]);

  // Who actually writes to support@, most often first (for the add-rule menu).
  const domains = new Map<string, { cases: number; waiting: number; account: string | null }>();
  const senders = new Map<string, { cases: number; waiting: number; account: string | null }>();
  for (const c of [...recentCases, ...waiting]) {
    const isWaiting = c.queue === UNROUTED;
    const d = domainOf(c.fromEmail);
    if (d) {
      const e = domains.get(d) ?? { cases: 0, waiting: 0, account: null };
      e.cases += isWaiting ? 0 : 1;
      e.waiting += isWaiting ? 1 : 0;
      e.account ??= c.account?.name ?? null;
      domains.set(d, e);
    }
    const a = c.fromEmail.toLowerCase();
    const s = senders.get(a) ?? { cases: 0, waiting: 0, account: null };
    s.cases += isWaiting ? 0 : 1;
    s.waiting += isWaiting ? 1 : 0;
    s.account ??= c.account?.name ?? null;
    senders.set(a, s);
  }
  const rank = (a: { cases: number; waiting: number }, b: { cases: number; waiting: number }) => b.waiting - a.waiting || b.cases - a.cases;
  const candidates: Candidate[] = [
    ...[...domains.entries()].sort((a, b) => rank(a[1], b[1])).slice(0, PALETTE_DOMAINS)
      .map(([value, v]) => ({ kind: "domain" as const, value, label: v.account, cases: v.cases, waiting: v.waiting })),
    ...[...senders.entries()].filter(([a]) => isGenericMailbox(a)).sort((a, b) => rank(a[1], b[1])).slice(0, PALETTE_SENDERS)
      .map(([value, v]) => ({ kind: "sender" as const, value, label: v.account, cases: v.cases, waiting: v.waiting })),
  ];

  // The inbox card lists the waiting emails; when there are none, the most
  // recent routed cases stand in so rules can still be checked. Each one is
  // scored now, exactly as Run would score it.
  const sampleIsInbox = waiting.length > 0;
  const rows = sampleIsInbox ? waiting : recentCases.slice(0, SAMPLE_SIZE);
  const sample: SampleCase[] = await Promise.all(rows.map(async (c) => {
    const match = await findSender(c.fromEmail);
    const products = match.kind === "domain" ? match.products : match.person?.products ?? [];
    const accountName = match.kind === "domain" ? match.accountName : match.person?.accountName ?? c.account?.name ?? null;
    const r = await classifyCase({
      subject: c.subject,
      body: c.description,
      fromEmail: c.fromEmail,
      accountName,
      sender: { matched: match.kind !== "unknown", description: describeSender(match), products, accountName },
    });
    return {
      id: c.id,
      caseNumber: c.caseNumber,
      fromEmail: c.fromEmail,
      subject: c.subject,
      body: c.description,
      account: c.account?.name ?? null,
      actualQueue: c.queue === UNROUTED ? null : c.queue,
      guess: { predictedQueue: r.predictedQueue, confidence: r.confidence, bar: thresholdFor(r.predictedQueue) },
      intent: r.intent,
    };
  }));

  const suggested: Suggestion[] = suggestions
    .filter((s) => !s.alreadyExists)
    .map((s) => ({ kind: s.kind, value: s.value, queue: s.queue, evidence: s.evidence, sampleSubjects: s.sampleSubjects }));

  // Where mail matching each saved rule actually went, for the history check on its card.
  const pastRows = past.map((c) => ({ fromEmail: c.fromEmail, subject: c.subject, body: c.description, queue: c.queue }));
  const history: Record<string, History> = {};
  for (const r of rules) history[`${r.kind}:${r.value}`] = ruleHistory(r, pastRows);

  return (
    <div className="shell">
      <Rail active="cases" />
      <div className="main fl-main">
        <RuleFlow
          initialRules={rules.map((r) => ({ id: r.id, kind: r.kind, value: r.value, queue: r.queue, mode: r.mode, origin: r.origin, evidence: r.evidence, active: r.active }))}
          initialHistory={history}
          suggestions={suggested}
          candidates={candidates}
          sample={sample}
          sampleIsInbox={sampleIsInbox}
          waiting={waiting.length}
        />
      </div>
    </div>
  );
}
