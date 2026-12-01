import { prisma } from "@/lib/prisma";
import { domainOf } from "@/lib/directory";

/**
 * Explicit routing rules (Q3, Q5).
 *
 * A rule is a standing decision: mail from this domain, or containing this
 * phrase, always goes to this queue. It runs before the model and the model is
 * not called at all, so a rule is both faster and auditable — the case shows
 * "rule" rather than a confidence score it did not really earn.
 *
 * Rules are also the destination for Q5: when the same correction keeps
 * happening, the Corrections tab proposes one, and an admin accepting it is
 * what closes the loop the demo describes.
 */
export type RuleMatch = { queue: string; reason: string; ruleId: string };

export async function matchRoutingRule(input: {
  fromEmail: string;
  subject: string;
  body?: string | null;
}): Promise<RuleMatch | null> {
  const rules = await prisma.routingRule.findMany({ where: { active: true } });
  if (rules.length === 0) return null;

  const address = input.fromEmail.trim().toLowerCase();
  const domain = domainOf(address);
  const text = `${input.subject}\n${input.body ?? ""}`.toLowerCase();

  // Most specific first: a rule about one person beats one about their whole
  // company, which beats a rule about a word that could appear anywhere.
  const order = { sender: 0, domain: 1, keyword: 2 } as Record<string, number>;
  for (const rule of [...rules].sort((a, b) => (order[a.kind] ?? 9) - (order[b.kind] ?? 9))) {
    const v = rule.value.toLowerCase();
    const hit =
      rule.kind === "sender" ? address === v
      : rule.kind === "domain" ? domain === v.replace(/^@/, "")
      : rule.kind === "keyword" ? text.includes(v)
      : false;
    if (hit) {
      return {
        queue: rule.queue,
        ruleId: rule.id,
        reason: `Routing rule: ${rule.kind} "${rule.value}" always goes to ${rule.queue}.`,
      };
    }
  }
  return null;
}

/**
 * Look for corrections that keep repeating and propose a rule for each (Q5).
 *
 * The signal is a sender domain that humans have moved to the same queue
 * several times. Three is the threshold: twice can be coincidence, and waiting
 * for more means the team fixes the same mistake all month.
 */
export const SUGGESTION_THRESHOLD = 3;

export type RuleSuggestion = {
  kind: "domain";
  value: string;
  queue: string;
  evidence: number;
  sampleSubjects: string[];
  alreadyExists: boolean;
};

export async function suggestRules(): Promise<RuleSuggestion[]> {
  const corrections = await prisma.caseCorrection.findMany({
    include: { case: { select: { fromEmail: true, subject: true } } },
    orderBy: { createdAt: "desc" },
    take: 500,
  });

  const groups = new Map<string, { queue: string; domain: string; subjects: string[] }>();
  for (const c of corrections) {
    const domain = domainOf(c.case.fromEmail);
    if (!domain) continue;
    const key = `${domain}→${c.toQueue}`;
    const g = groups.get(key) ?? { queue: c.toQueue, domain, subjects: [] };
    g.subjects.push(c.case.subject);
    groups.set(key, g);
  }

  const existing = new Set(
    (await prisma.routingRule.findMany({ where: { kind: "domain" }, select: { value: true, queue: true } }))
      .map((r) => `${r.value}→${r.queue}`),
  );

  return [...groups.values()]
    .filter((g) => g.subjects.length >= SUGGESTION_THRESHOLD)
    .map((g) => ({
      kind: "domain" as const,
      value: g.domain,
      queue: g.queue,
      evidence: g.subjects.length,
      sampleSubjects: g.subjects.slice(0, 3),
      alreadyExists: existing.has(`${g.domain}→${g.queue}`),
    }))
    .sort((a, b) => b.evidence - a.evidence);
}

/** Accept a suggestion, so it applies to new cases from now on. */
export async function acceptSuggestion(s: { kind: string; value: string; queue: string; evidence: number }, by: string) {
  return prisma.routingRule.upsert({
    where: { kind_value: { kind: s.kind, value: s.value } },
    update: { queue: s.queue, active: true, origin: "suggested", evidence: s.evidence, createdBy: by },
    create: { kind: s.kind, value: s.value, queue: s.queue, origin: "suggested", evidence: s.evidence, createdBy: by },
  });
}
