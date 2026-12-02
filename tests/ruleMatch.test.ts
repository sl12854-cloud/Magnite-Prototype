import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BOOST, conflictsWithHistory, decide, describeRule, firstMatchingRule, normaliseRuleValue, previewRules, ruleHistory, ruleHits,
} from "../src/lib/router/ruleMatch";

// The rules canvas and the real routing pass share this matcher, so these are
// the guarantees the dry run makes about what "Route with rules only" will do.

const billingDomain = { id: "r1", kind: "domain", value: "harborlightnews.com", queue: "Billing & Finance" };
const legalSender = { id: "r2", kind: "sender", value: "legal@kestrelgames.io", queue: "Legal & Contracts" };
const w9 = { id: "r3", kind: "keyword", value: "w-9", queue: "Billing & Finance" };
const apMailbox = { id: "r5", kind: "mailbox", value: "ap", queue: "Billing & Finance", mode: "boost" };

test("values are stored lower-cased and trimmed; a domain loses its @, a mailbox keeps only the name", () => {
  assert.equal(normaliseRuleValue("domain", " @HarborLightNews.com "), "harborlightnews.com");
  assert.equal(normaliseRuleValue("sender", "AP@HarborLightNews.com"), "ap@harborlightnews.com");
  assert.equal(normaliseRuleValue("keyword", "  Fill   Rate "), "fill rate");
  assert.equal(normaliseRuleValue("mailbox", "AP@"), "ap");
  assert.equal(normaliseRuleValue("mailbox", "legal@kestrelgames.io"), "legal");
});

test("a domain rule matches any address at that domain, case-insensitively", () => {
  assert.ok(ruleHits(billingDomain, { fromEmail: "AP@HarborLightNews.com", subject: "x" }));
  assert.ok(!ruleHits(billingDomain, { fromEmail: "ap@harborlightnews.co", subject: "x" }));
});

test("a mailbox rule matches that mailbox name at any company", () => {
  assert.ok(ruleHits(apMailbox, { fromEmail: "ap@harborlightnews.com", subject: "x" }));
  assert.ok(ruleHits(apMailbox, { fromEmail: "AP@orchardtv.com", subject: "x" }));
  assert.ok(!ruleHits(apMailbox, { fromEmail: "legal@harborlightnews.com", subject: "x" }));
});

test("a keyword rule looks in the subject and the body", () => {
  assert.ok(ruleHits(w9, { fromEmail: "a@b.c", subject: "Need W-9 for vendor onboarding" }));
  assert.ok(ruleHits(w9, { fromEmail: "a@b.c", subject: "Paperwork", body: "please send your W-9" }));
  assert.ok(!ruleHits(w9, { fromEmail: "a@b.c", subject: "Paperwork", body: null }));
});

test("one person beats a mailbox role, which beats the company, which beats a keyword", () => {
  const person = { id: "r4", kind: "sender", value: "ap@harborlightnews.com", queue: "Client Services" };
  const mailbox = { id: "r6", kind: "mailbox", value: "ap", queue: "Legal & Contracts" };
  const input = { fromEmail: "ap@harborlightnews.com", subject: "W-9 request" };
  assert.equal(firstMatchingRule([w9, billingDomain, mailbox, person], input)?.id, "r4", "sender rule wins regardless of array order");
  assert.equal(firstMatchingRule([w9, billingDomain, mailbox], input)?.id, "r6", "mailbox beats domain");
  assert.equal(firstMatchingRule([w9, billingDomain], { fromEmail: "news@harborlightnews.com", subject: "W-9 request" })?.id, "r1", "domain beats keyword");
});

test("an inactive rule never matches", () => {
  assert.equal(firstMatchingRule([{ ...billingDomain, active: false }], { fromEmail: "ap@harborlightnews.com", subject: "x" }), null);
});

test("an always rule decides alone; the scorer is not even asked", () => {
  const d = decide([billingDomain], { fromEmail: "ap@harborlightnews.com", subject: "x" }, null);
  assert.equal(d.via, "rule");
  assert.equal(d.queue, "Billing & Finance");
  assert.equal(d.confidence, null, "a rule earns no confidence score");
});

test("a boost rule lifts the scorer over the bar when they agree, and steps aside when they do not", () => {
  const input = { fromEmail: "ap@orchardtv.com", subject: "Invoice looks off" };
  const agree = decide([apMailbox], input, { predictedQueue: "Billing & Finance", confidence: 61, bar: 70 });
  assert.equal(agree.via, "boost");
  assert.equal(agree.confidence, 61 + BOOST);
  assert.equal(agree.queue, "Billing & Finance");

  const stillShort = decide([apMailbox], input, { predictedQueue: "Billing & Finance", confidence: 40, bar: 70 });
  assert.equal(stillShort.queue, "Needs review", "a boost is not a free pass");

  const disagree = decide([apMailbox], input, { predictedQueue: "Legal & Contracts", confidence: 80, bar: 70 });
  assert.equal(disagree.via, "model");
  assert.equal(disagree.queue, "Legal & Contracts");
  assert.equal(disagree.confidence, 80, "the scorer's answer is left alone");
  assert.equal(disagree.rule?.id, "r5", "but the rule is still recorded as having matched");
});

test("confidence never goes above 99, however many points a boost adds", () => {
  const d = decide([apMailbox], { fromEmail: "ap@x.com", subject: "x" }, { predictedQueue: "Billing & Finance", confidence: 95, bar: 70 });
  assert.equal(d.confidence, 99);
});

test("the dry run credits each email to the one rule that would take it and counts who reaches a team", () => {
  const inbox = [
    { id: "c1", fromEmail: "ap@harborlightnews.com", subject: "Invoice 10431 shows last month's rate", guess: { predictedQueue: "Billing & Finance", confidence: 95, bar: 70 } },
    { id: "c2", fromEmail: "a.roux@cobaltagency.fr", subject: "Need W-9 for vendor onboarding", guess: { predictedQueue: "Billing & Finance", confidence: 95, bar: 70 } },
    { id: "c3", fromEmail: "legal@kestrelgames.io", subject: "NDA for the Q1 publisher conversation", guess: { predictedQueue: "Legal & Contracts", confidence: 72, bar: 70 } },
    { id: "c4", fromEmail: "o.chen@pacificreach.com.au", subject: "Reporting API returning 500s", guess: { predictedQueue: "Legal & Contracts", confidence: 30, bar: 70 } },
    { id: "c5", fromEmail: "ap@orchardtv.com", subject: "Statement question", guess: { predictedQueue: "Billing & Finance", confidence: 58, bar: 70 } },
  ];
  const p = previewRules([billingDomain, legalSender, w9, apMailbox], inbox);
  assert.equal(p.caught, 2, "two taken outright by always rules (the ap@ mailbox rule gets c1 before the domain rule can)");
  assert.deepEqual(p.byRule, { r2: 1, r3: 1, r5: 2 });
  assert.deepEqual(p.liftedByRule, { r5: 1 }, "the ap@ boost lifted c5 over the bar; c1 was already over it");
  assert.equal(p.byCase.c4.rule, null, "nothing matches, so the scorer decides");
  assert.equal(p.byCase.c4.queue, "Needs review");
  assert.equal(p.byCase.c1.via, "boost");
  assert.equal(p.byCase.c1.queue, "Billing & Finance");
  assert.equal(p.toTeam, 4);
  assert.equal(p.toReview, 1);
});

test("the reason written on the case names the rule and what it did", () => {
  assert.equal(describeRule(w9), 'Routing rule: keyword "w-9" always goes to Billing & Finance.');
  assert.equal(describeRule(apMailbox), `Routing rule: mailbox "ap" vouches for Billing & Finance (+${BOOST} confidence when the scorer agrees).`);
});

test("history says where mail a rule matches actually went, and flags a rule that fights it", () => {
  const past = [
    { fromEmail: "legal@kestrelgames.io", subject: "MSA redlines", queue: "Legal & Contracts" },
    { fromEmail: "legal@kestrelgames.io", subject: "DPA signature", queue: "Legal & Contracts" },
    { fromEmail: "legal@kestrelgames.io", subject: "NDA", queue: "Legal & Contracts" },
    { fromEmail: "ops@kestrelgames.io", subject: "VAST errors", queue: "SpringServe Support" },
    { fromEmail: "ap@harborlightnews.com", subject: "Invoice", queue: "Billing & Finance" },
  ];
  const h = ruleHistory({ kind: "domain", value: "kestrelgames.io" }, past);
  assert.equal(h.total, 4);
  assert.deepEqual(h.top, { queue: "Legal & Contracts", n: 3 });
  assert.ok(conflictsWithHistory(h, "SpringServe Support"), "most past mail went elsewhere");
  assert.ok(!conflictsWithHistory(h, "Legal & Contracts"));
  assert.ok(!conflictsWithHistory(ruleHistory({ kind: "domain", value: "nobody.example" }, past), "Billing & Finance"), "no history, no complaint");
  assert.ok(!conflictsWithHistory(ruleHistory({ kind: "mailbox", value: "ap" }, past), "Legal & Contracts"), "one case is not enough to argue with");
});
