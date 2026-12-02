import { domainOf, normaliseEmail } from "@/lib/directory-util";
import { NEEDS_REVIEW } from "./queues";

/**
 * Explicit routing rules, the database-free half (Q3, rules canvas).
 *
 * `routeWithRules` in routingRules.ts loads the active rules and calls
 * `decide` here; the rules canvas calls the same function against the emails
 * on screen, so the dry run and the real routing pass can never disagree.
 *
 * Two kinds of rule, because the case history says they do different jobs:
 *
 *   - "always": the rule decides on its own and the scorer is not consulted.
 *     Right for mail whose sender settles the question (an internal Magnite
 *     address goes to Salesforce Ops whatever it says).
 *   - "boost": the rule vouches for a queue. If the scorer picks the same
 *     queue, its confidence rises by BOOST points, which is what lifts a
 *     borderline case over the threshold and out of Needs review. If the
 *     scorer disagrees, the rule does nothing and says so in the reason.
 *     Right for mail where the sender is a hint but not the answer (ap@ at a
 *     publisher is usually billing, not always).
 */
export const RULE_KINDS = ["sender", "mailbox", "domain", "keyword"] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const isRuleKind = (v: string): v is RuleKind => (RULE_KINDS as readonly string[]).includes(v);

export const RULE_MODES = ["always", "boost"] as const;
export type RuleMode = (typeof RULE_MODES)[number];
export const isRuleMode = (v: string): v is RuleMode => (RULE_MODES as readonly string[]).includes(v);

/** Confidence points a boost rule adds when the scorer agrees with it. */
export const BOOST = 20;
const MAX_CONFIDENCE = 99;

export type RuleLike = { id: string; kind: string; value: string; queue: string; active?: boolean; mode?: string };
export type RuleInput = { fromEmail: string; subject: string; body?: string | null };

/** Most specific first: one person, then a mailbox role, then their whole company, then a word that could appear anywhere. */
const ORDER: Record<string, number> = { sender: 0, mailbox: 1, domain: 2, keyword: 3 };

export const localPartOf = (e: string) => normaliseEmail(e).split("@")[0] ?? "";

/** The stored form of a rule value: lower-cased, trimmed, no leading "@" on a domain, no "@…" on a mailbox. */
export function normaliseRuleValue(kind: string, value: string): string {
  const v = value.trim().toLowerCase();
  if (kind === "domain") return v.replace(/^@/, "");
  if (kind === "mailbox") return v.replace(/@.*$/, "").replace(/^@/, "");
  if (kind === "keyword") return v.replace(/\s+/g, " ");
  return v;
}

export const isBoost = (rule: Pick<RuleLike, "mode">) => rule.mode === "boost";

export function ruleHits(rule: RuleLike, input: RuleInput): boolean {
  if (rule.active === false) return false;
  const v = rule.value.toLowerCase();
  if (!v) return false;
  switch (rule.kind) {
    case "sender":
      return normaliseEmail(input.fromEmail) === v;
    case "mailbox":
      return localPartOf(input.fromEmail) === v;
    case "domain":
      return domainOf(input.fromEmail) === v.replace(/^@/, "");
    case "keyword":
      return `${input.subject}\n${input.body ?? ""}`.toLowerCase().includes(v);
    default:
      return false;
  }
}

export function firstMatchingRule<R extends RuleLike>(rules: readonly R[], input: RuleInput): R | null {
  const ordered = [...rules].sort((a, b) => (ORDER[a.kind] ?? 9) - (ORDER[b.kind] ?? 9));
  for (const rule of ordered) if (ruleHits(rule, input)) return rule;
  return null;
}

export function describeRule(rule: RuleLike): string {
  return isBoost(rule)
    ? `Routing rule: ${rule.kind} "${rule.value}" vouches for ${rule.queue} (+${BOOST} confidence when the scorer agrees).`
    : `Routing rule: ${rule.kind} "${rule.value}" always goes to ${rule.queue}.`;
}

/** What the scorer thinks of an email, before the threshold. */
export type Guess = { predictedQueue: string; confidence: number; bar: number };

export type Decision<R extends RuleLike> = {
  /** The first rule that matched, whatever it then did. */
  rule: R | null;
  /** "rule": a rule decided alone. "boost": a rule lifted the scorer. "model": the scorer alone. */
  via: "rule" | "boost" | "model";
  /** Final queue; null only when no rule decided and no scorer guess was given. */
  queue: string | null;
  /** Confidence after any boost; null for a rule-routed case, which earned none. */
  confidence: number | null;
};

export const boosted = (confidence: number) => Math.min(MAX_CONFIDENCE, confidence + BOOST);

/**
 * One email, the rules, and the scorer's guess (if the caller has one) in,
 * the queue out. The server and the canvas both go through here.
 */
export function decide<R extends RuleLike>(rules: readonly R[], input: RuleInput, guess: Guess | null): Decision<R> {
  const rule = firstMatchingRule(rules, input);
  if (rule && !isBoost(rule)) return { rule, via: "rule", queue: rule.queue, confidence: null };
  if (!guess) return { rule, via: "model", queue: null, confidence: null };
  const agrees = !!rule && rule.queue === guess.predictedQueue;
  const confidence = agrees ? boosted(guess.confidence) : guess.confidence;
  return {
    rule,
    via: agrees ? "boost" : "model",
    queue: confidence >= guess.bar ? guess.predictedQueue : NEEDS_REVIEW,
    confidence,
  };
}

export type Preview<R extends RuleLike> = {
  /** Emails each rule touched, by rule id: took outright, or matched as a boost. */
  byRule: Record<string, number>;
  /** Emails each boost rule actually lifted over the bar, by rule id. */
  liftedByRule: Record<string, number>;
  byCase: Record<string, Decision<R>>;
  /** Taken outright by an "always" rule. */
  caught: number;
  /** Final queue is a team: no person had to look at it. */
  toTeam: number;
  /** Final queue is Needs review. */
  toReview: number;
  /** No rule and no guess: cannot say. */
  undecided: number;
};

/** Dry run: what the rules would do to a set of emails, without touching anything. */
export function previewRules<R extends RuleLike>(
  rules: readonly R[],
  cases: readonly (RuleInput & { id: string; guess?: Guess | null })[],
): Preview<R> {
  const out: Preview<R> = { byRule: {}, liftedByRule: {}, byCase: {}, caught: 0, toTeam: 0, toReview: 0, undecided: 0 };
  for (const c of cases) {
    const d = decide(rules, c, c.guess ?? null);
    out.byCase[c.id] = d;
    if (d.rule) out.byRule[d.rule.id] = (out.byRule[d.rule.id] ?? 0) + 1;
    if (d.via === "rule") out.caught++;
    if (d.via === "boost" && d.rule && d.queue !== NEEDS_REVIEW && c.guess && c.guess.confidence < c.guess.bar) {
      out.liftedByRule[d.rule.id] = (out.liftedByRule[d.rule.id] ?? 0) + 1;
    }
    if (d.queue === null) out.undecided++;
    else if (d.queue === NEEDS_REVIEW) out.toReview++;
    else out.toTeam++;
  }
  return out;
}

/** Where mail this rule matches actually went in the past, so a new rule can be checked against history. */
export type History = { total: number; byQueue: Record<string, number>; top: { queue: string; n: number } | null };

export function ruleHistory(rule: Pick<RuleLike, "kind" | "value">, past: readonly (RuleInput & { queue: string })[]): History {
  const probe: RuleLike = { id: "probe", kind: rule.kind, value: rule.value, queue: "" };
  const byQueue: Record<string, number> = {};
  let total = 0;
  for (const c of past) {
    if (!ruleHits(probe, c)) continue;
    byQueue[c.queue] = (byQueue[c.queue] ?? 0) + 1;
    total++;
  }
  const top = Object.entries(byQueue).sort((a, b) => b[1] - a[1])[0];
  return { total, byQueue, top: top ? { queue: top[0], n: top[1] } : null };
}

/**
 * Enough history, and most of it went somewhere other than where this rule
 * sends it. Two cases is a low bar on purpose: the card states the numbers,
 * and a rule that fights even two past decisions deserves a second look.
 */
export const HISTORY_MIN = 2;
export const HISTORY_SHARE = 0.6;
export function conflictsWithHistory(h: History | undefined, queue: string): boolean {
  if (!h || !h.top || h.total < HISTORY_MIN || !queue) return false;
  return h.top.queue !== queue && h.top.n / h.total >= HISTORY_SHARE;
}
