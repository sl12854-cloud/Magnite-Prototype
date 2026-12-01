import { test } from "node:test";
import assert from "node:assert/strict";
import { DEPARTMENTS, trainingRows } from "../src/lib/router/departments";
import { DepartmentModel, departmentModel, tokenize } from "../src/lib/router/model";
import { classifyCase, setRoutingModel } from "../src/lib/router/classify";
import { classifyWithRules } from "../src/lib/router/rules";
import { DEFAULT_THRESHOLD, NEEDS_REVIEW, ROUTABLE_QUEUES, isQueue } from "../src/lib/router/queues";
import { HELDOUT } from "./data/heldout";

// classify.ts on main does not plug a model in by default yet, so these
// tests plug the department model in themselves.
setRoutingModel(departmentModel());

const BODY = (s: string) => `Hi team,\n\n${s}. This is on the Orchard TV account. Can someone take a look and come back to us today?\n\nThanks`;

test("every routable queue has a role profile with examples, signals and valid handoffs", () => {
  assert.deepEqual(DEPARTMENTS.map((d) => d.queue).sort(), [...ROUTABLE_QUEUES].sort());
  for (const d of DEPARTMENTS) {
    assert.ok(d.signals.length >= 3, `${d.queue} signals`);
    for (const r of d.responsibilities) assert.ok(r.examples.length >= 3, `${d.queue} / ${r.intent} needs 3+ examples`);
    for (const h of d.handoffs) assert.ok(isQueue(h.goesTo) && h.goesTo !== d.queue, `${d.queue} handoff ${h.goesTo}`);
  }
});

test("no held-out email is copied into the training examples", () => {
  const train = new Set(trainingRows().map((r) => tokenize(r.text).join(" ")));
  for (const [s] of HELDOUT) assert.ok(!train.has(tokenize(s).join(" ")), `leak: ${s}`);
});

test("the department model routes held-out emails better than the keyword rules", () => {
  const m = new DepartmentModel();
  let model = 0;
  let rules = 0;
  const misses: string[] = [];
  for (const [subject, want] of HELDOUT) {
    const p = m.predict({ subject, body: BODY(subject), accountName: "Orchard TV" });
    const got = !p.queue || p.confidence < DEFAULT_THRESHOLD ? NEEDS_REVIEW : p.queue;
    if (got === want) model++;
    else misses.push(`${subject} -> ${got} (${p.confidence})`);
    const r = classifyWithRules({ subject, body: BODY(subject) });
    if ((r.confidence < DEFAULT_THRESHOLD ? NEEDS_REVIEW : r.queue) === want) rules++;
  }
  const acc = model / HELDOUT.length;
  assert.ok(acc >= 0.9, `accuracy ${Math.round(acc * 100)}%; misses:\n${misses.join("\n")}`);
  assert.ok(model > rules, `model ${model} vs rules ${rules}`);
});

test("an email that asks two departments for something goes to review, not to a guess", async () => {
  for (const subject of ["Question about our contract and an unpaid invoice", "Invoice fee does not match the MSA rate"]) {
    const r = await classifyCase({ subject, fromEmail: "ap@client.example" });
    assert.equal(r.queue, NEEDS_REVIEW, subject);
    assert.equal(r.mode, "ai");
    assert.match(r.reason, /also asks for/);
  }
});

test("the sender's company name is not read as a signal", () => {
  const m = departmentModel();
  const p = m.predict({ subject: "Invoice 10431 shows last month's rate", body: BODY("Invoice 10431"), accountName: "Orchard TV" });
  assert.equal(p.queue, "Billing & Finance");
  assert.ok(!p.evidence.includes("tv"));
});

test("a routed case carries the responsibility as its intent and the role as its reason", async () => {
  const r = await classifyCase({ subject: "Add two traders to our DV+ seat", fromEmail: "partnerships@atlasbuyers.co" });
  assert.equal(r.queue, "DV+ Support");
  assert.equal(r.intent, "Access issue");
  assert.ok(r.confidence >= 85);
  assert.match(r.reason, /Department model: "Access issue" belongs to DV\+ Support/);
});

test("an email with nothing any department recognises falls back to rules and lands in review", async () => {
  const r = await classifyCase({ subject: "Hello", fromEmail: "a@b.c" });
  assert.equal(r.queue, NEEDS_REVIEW);
});
