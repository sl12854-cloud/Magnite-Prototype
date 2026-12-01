import type { ClassifyInput, RoutingModel } from "./classify";
import { DEPARTMENTS, trainingRows, type Department } from "./departments";

/**
 * The department model: a small text classifier trained on the role
 * profiles in departments.ts. It runs in-process with no API key, and it
 * fills the RoutingModel slot in classify.ts until an LLM adapter (MAG-9) is
 * plugged in.
 *
 * How it works
 *   - Each responsibility ("Billing discrepancy", "Router error", ...) is a
 *     class. Training counts the words and word pairs in its examples
 *     (multinomial naive Bayes with smoothing).
 *   - A department's score is the sum over its responsibilities, so the
 *     model picks a queue and an intent in one pass.
 *   - Confidence is the department's share of the evidence, discounted when
 *     the email has few words the model knows. An email that reads like two
 *     departments, or like none, comes out below 70 and goes to Needs review.
 */

const STOP = new Set(
  ("a an the and or but if of to in on at for from by with about as is are was were be been being it its this that these those " +
    "we our us you your i me my they them their he she his her can could would should will shall do does did done have has had " +
    "please hi hello team thanks thank regards any some there here what when where why how which who whom not no " +
    "since after before still just now get got also new one two take look come back today account someone morning night last next " +
    "sure send email cannot").split(" "),
);
// "who", "not", "no" and "new" carry meaning in pairs ("who is", "not delivering", "no bids", "new seat"),
// so they are dropped as single words but kept inside bigrams.
const KEEP_IN_PAIRS = new Set(["who", "not", "no", "new", "can", "log", "account"]);

function stem(w: string): string {
  if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

export function tokenize(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/\bcan ?not\b|\bcan't\b/g, " can not ")
    .replace(/'s\b/g, "")
    .replace(/dv\+/g, " dvplus ")
    .replace(/\bw-?9\b/g, " wnineform ")
    .replace(/\bw-?8(ben)?\b/g, " weightform ")
    .replace(/\b5\d\ds?\b/g, " servererror ") // "500s"
    .replace(/\b4\d\ds?\b/g, " clienterror ")
    .replace(/\bvast (\d{3})\b/g, " vast vasterror ")
    .replace(/\b(net) (\d+)\b/g, " paymentterm ")
    .replace(/\d+(\.\d+)?\s*(%|percent)/g, " percentvalue ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^a-z+]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((w) => {
      const st = stem(w);
      if (!SURFACE.has(st)) SURFACE.set(st, w);
      return st;
    });

  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!STOP.has(w) && w.length > 1) out.push(w);
    const next = words[i + 1];
    if (!next) continue;
    const a = STOP.has(w) && !KEEP_IN_PAIRS.has(w);
    const b = STOP.has(next) && !KEEP_IN_PAIRS.has(next);
    if (!a && !b) out.push(`${w}_${next}`);
  }
  return out;
}

/** Tuned on tests/data/heldout.ts: one unit of temper per this many known words. */
const TEMPER_WORDS = 5;
/** Highest confidence an email naming two departments can get, so it lands in Needs review. */
const MIXED_CAP = 62;

const PRETTY: Record<string, string> = {
  dvplu: "DV+", dvplus: "DV+", wnineform: "W-9", weightform: "W-8", servererror: "5xx errors", clienterror: "4xx errors",
  percentvalue: "a percentage", paymentterm: "payment terms", ctv: "CTV", ott: "OTT", sso: "SSO", nda: "NDA", msa: "MSA",
  dpa: "DPA", qbr: "QBR", vast: "VAST", vpaid: "VPAID", gdpr: "GDPR", ssai: "SSAI",
};
/** First whole word seen for each stem, so "trad" is shown as "trading". */
const SURFACE = new Map<string, string>();
/** Token back to something a person reads: "dvplu_seat" -> "DV+ seat". */
function pretty(t: string): string {
  return t.split("_").map((w) => PRETTY[w] ?? SURFACE.get(w) ?? w).join(" ");
}

type ClassStats = { queue: string; intent: string; counts: Map<string, number>; total: number };

export type Prediction = {
  queue: string | null;
  intent: string | null;
  confidence: number;
  /** Every department's share, best first. */
  shares: { queue: string; share: number }[];
  /** Words that pushed hardest toward the winner. */
  evidence: string[];
  /** Another department the subject also clearly names, if any. */
  alsoNames: string | null;
};

export class DepartmentModel implements RoutingModel {
  private classes: ClassStats[] = [];
  private vocab = new Set<string>();
  /** Signal term (as a token) -> the department it names. */
  private signals = new Map<string, string>();
  private readonly alpha = 0.3;
  readonly exampleCount: number;

  constructor(private departments: Department[] = DEPARTMENTS) {
    const rows = trainingRows(departments);
    this.exampleCount = rows.length;
    const byKey = new Map<string, ClassStats>();
    for (const r of rows) {
      const key = `${r.queue}::${r.intent}`;
      const c = byKey.get(key) ?? { queue: r.queue, intent: r.intent, counts: new Map(), total: 0 };
      for (const t of tokenize(r.text)) {
        c.counts.set(t, (c.counts.get(t) ?? 0) + 1);
        c.total += 1;
        this.vocab.add(t);
      }
      byKey.set(key, c);
    }
    this.classes = [...byKey.values()];
    for (const d of departments) {
      for (const term of d.signals) {
        // A phrase becomes its word pair, a single word its stem.
        const toks = tokenize(term);
        this.signals.set(toks[toks.length - 1], d.queue);
      }
    }
  }

  private logProb(c: ClassStats, t: string) {
    return Math.log(((c.counts.get(t) ?? 0) + this.alpha) / (c.total + this.alpha * this.vocab.size));
  }

  predict(text: { subject: string; body?: string | null; accountName?: string | null }): Prediction {
    // The sender's company name says nothing about the request ("Orchard TV" is not a CTV signal).
    const scrub = (s: string) => (text.accountName ? s.split(text.accountName).join(" ") : s);
    // The subject is what the sender chose to lead with; count it twice.
    const subject = tokenize(scrub(text.subject));
    const tokens = [...subject, ...subject, ...tokenize(scrub(text.body ?? ""))];
    const known = tokens.filter((t) => this.vocab.has(t));
    if (known.length === 0) {
      return { queue: null, intent: null, confidence: 0, shares: [], evidence: [], alsoNames: null };
    }

    // Each department gets the same prior however many responsibilities it lists.
    const perQueue = new Map<string, number>();
    for (const c of this.classes) perQueue.set(c.queue, (perQueue.get(c.queue) ?? 0) + 1);

    const scored = this.classes.map((c) => ({
      c,
      score: Math.log(1 / (perQueue.size * perQueue.get(c.queue)!)) + known.reduce((s, t) => s + this.logProb(c, t), 0),
    }));
    // Naive Bayes is overconfident on short texts; temper by length so the
    // probabilities mean something as a confidence.
    const temper = Math.max(1, known.length / TEMPER_WORDS);
    const max = Math.max(...scored.map((s) => s.score));
    const weights = scored.map((s) => ({ ...s, w: Math.exp((s.score - max) / temper) }));
    const sum = weights.reduce((s, x) => s + x.w, 0);

    const shares = new Map<string, number>();
    for (const x of weights) shares.set(x.c.queue, (shares.get(x.c.queue) ?? 0) + x.w / sum);
    const ranked = [...shares.entries()].map(([queue, share]) => ({ queue, share })).sort((a, b) => b.share - a.share);
    const best = ranked[0];
    const intent = weights.filter((x) => x.c.queue === best.queue).sort((a, b) => b.w - a.w)[0].c.intent;

    // Fewer than three distinct known words is thin evidence, however lopsided.
    const coverage = Math.min(1, new Set(known).size / 3);
    // Words alone top out at 95: the rest is left for what the sender lookup
    // adds (classify.ts raises confidence when the sender's products match).
    let confidence = Math.min(95, Math.round(100 * best.share * (0.3 + 0.7 * coverage)));

    // Two departments named outright in the subject ("contract" and "unpaid
    // invoice") is a split request, not a close call. The role profiles say a
    // person decides those, so the model caps itself below the threshold.
    const alsoNames = this.anchoredQueues(subject).find((q) => q !== best.queue) ?? null;
    if (alsoNames) confidence = Math.min(confidence, MIXED_CAP);

    const winners = this.classes.filter((c) => c.queue === best.queue);
    const others = this.classes.filter((c) => c.queue !== best.queue);
    const lift = (t: string) =>
      Math.max(...winners.map((c) => this.logProb(c, t))) - Math.max(...others.map((c) => this.logProb(c, t)));
    const evidence: string[] = [];
    for (const { t } of [...new Set(known)].map((t) => ({ t, l: lift(t) })).filter((x) => x.l > 0.5).sort((a, b) => b.l - a.l)) {
      // "dvplu_seat" already says "seat"; do not list the parts again.
      const parts = t.split("_");
      if (evidence.some((e) => e.split("_").some((p) => parts.includes(p)))) continue;
      evidence.push(t);
      if (evidence.length === 3) break;
    }
    const shown = evidence.map(pretty);

    return { queue: best.queue, intent, confidence, shares: ranked, evidence: shown, alsoNames };
  }

  /** Departments whose signal terms (departments.ts) appear in these tokens. */
  private anchoredQueues(tokens: string[]): string[] {
    return [...new Set(tokens.map((t) => this.signals.get(t)).filter((q): q is string => Boolean(q)))];
  }

  async route(input: ClassifyInput) {
    const p = this.predict(input);
    if (!p.queue) {
      return { queue: "Needs review", confidence: 0, intent: null, reason: "No department's role covers the words in this email." };
    }
    const dept = this.departments.find((d) => d.queue === p.queue)!;
    const runnerUp = p.shares[1];
    const because = p.evidence.length ? ` Words that point there: ${p.evidence.map((e) => `"${e}"`).join(", ")}.` : "";
    const close = p.alsoNames
      ? ` It also asks for ${p.alsoNames}, so a person should split or pick.`
      : runnerUp && runnerUp.share >= 0.2 ? ` Also reads like ${runnerUp.queue} (${Math.round(runnerUp.share * 100)}%).` : "";
    // A guess under 50% is not an intent worth showing on the row.
    const short = (q: string) => q.split(/ [&+]| /)[0];
    const intent = p.alsoNames ? `Mixed: ${short(p.queue)} + ${short(p.alsoNames)}` : p.confidence >= 50 ? p.intent : null;
    return {
      queue: p.queue,
      confidence: p.confidence,
      intent,
      reason: `Department model: ${p.confidence < 50 ? "weak match only; best guess is " : ""}"${p.intent}" belongs to ${p.queue}. ${dept.mission}${because}${close}`,
    };
  }
}

let shared: DepartmentModel | null = null;
/** Trained once per process from departments.ts. */
export function departmentModel(): DepartmentModel {
  return (shared ??= new DepartmentModel());
}
