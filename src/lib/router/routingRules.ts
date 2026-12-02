import { prisma } from "@/lib/prisma";
import { domainOf } from "@/lib/directory-util";
import type { ClassifyResult } from "./classify";
import { NEEDS_REVIEW, UNROUTED, thresholdFor, isQueue } from "./queues";
import { decide, describeRule, type RuleInput } from "./ruleMatch";

/**
 * Explicit routing rules (Q3, Q5).
 *
 * A rule is a standing decision. An "always" rule runs before the model and
 * the model is not called at all, so it is both faster and auditable: the
 * case shows "rule" rather than a confidence score it did not really earn.
 * A "boost" rule vouches for a queue and lifts the model's confidence when
 * the two agree (see ruleMatch.ts), which is how a borderline case gets to a
 * team instead of waiting for a person.
 *
 * Rules are also the destination for Q5: when the same correction keeps
 * happening, the Corrections tab proposes one, and an admin accepting it is
 * what closes the loop the demo describes.
 */
export type RuleRouting = {
  queue: string;
  confidence: number | null;
  intent: string | null;
  reason: string;
  /** "rule": a rule decided alone; otherwise the classifier's own mode. */
  mode: "rule" | "ai" | "rules";
  ruleId: string | null;
};

/** The sentence classify.ts adds when a case fell under the bar; a boost can make it untrue. */
const THRESHOLD_NOTE = / Confidence \d+ is below the \d+% threshold for .+?, so this went to Needs review\.$/;

/**
 * Rules first, then the classifier only if they leave room for it. `classify`
 * is a thunk so an "always" rule never pays for a model call.
 */
export async function routeWithRules(input: RuleInput, classify: () => Promise<ClassifyResult>): Promise<RuleRouting> {
  const rules = await prisma.routingRule.findMany({ where: { active: true } });
  const first = decide(rules, input, null);
  if (first.via === "rule" && first.rule) {
    const queue = isQueue(first.rule.queue) ? first.rule.queue : NEEDS_REVIEW;
    return { queue, confidence: null, intent: null, reason: describeRule(first.rule), mode: "rule", ruleId: first.rule.id };
  }

  const r = await classify();
  const d = decide(rules, input, { predictedQueue: r.predictedQueue, confidence: r.confidence, bar: thresholdFor(r.predictedQueue) });
  const mode = r.mode === "ai" ? "ai" : "rules";
  if (!d.rule) return { queue: r.queue, confidence: r.confidence, intent: r.intent, reason: r.reason, mode, ruleId: null };

  const ruleText = describeRule(d.rule);
  if (d.via !== "boost" || d.confidence == null) {
    // A boost rule matched but the scorer read the email differently: the rule steps aside and says so.
    return {
      queue: r.queue, confidence: r.confidence, intent: r.intent, mode, ruleId: d.rule.id,
      reason: `${r.reason} ${ruleText} The scorer read it as ${r.predictedQueue} instead, so the rule did not apply.`,
    };
  }
  const bar = thresholdFor(r.predictedQueue);
  const lifted = d.queue !== NEEDS_REVIEW;
  const base = lifted ? r.reason.replace(THRESHOLD_NOTE, "") : r.reason;
  const note = lifted
    ? `Scorer agreed, so confidence rose from ${r.confidence} to ${d.confidence}.`
    : `Scorer agreed and confidence rose from ${r.confidence} to ${d.confidence}, still below the ${bar}% bar, so this stays in Needs review.`;
  return { queue: d.queue ?? r.queue, confidence: d.confidence, intent: r.intent, mode, ruleId: d.rule.id, reason: `${base} ${ruleText} ${note}` };
}

/**
 * Recent cases that reached a team, for checking a rule against history: how
 * many past emails it would have matched, and where people actually put them.
 */
export const HISTORY_WINDOW = 1500;

export function pastCases() {
  return prisma.case.findMany({
    where: { queue: { notIn: [UNROUTED, NEEDS_REVIEW] } },
    orderBy: { receivedAt: "desc" },
    take: HISTORY_WINDOW,
    select: { fromEmail: true, subject: true, description: true, queue: true },
  });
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
