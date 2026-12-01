import { test } from "node:test";
import assert from "node:assert/strict";
import { classifyCase, setRoutingModel } from "../src/lib/router/classify";
import { NEEDS_REVIEW } from "../src/lib/router/queues";
import { TEAMS, queueDefinitions, TEAM_BY_QUEUE } from "../src/lib/router/teams";
import { domainOf, isGenericMailbox } from "../src/lib/directory-util";

// ---------------------------------------------------------------- directory
test("domains are extracted and lower-cased", () => {
  assert.equal(domainOf("Team@RidgeNetwork.Example"), "ridgenetwork.example");
  assert.equal(domainOf("nonsense"), "");
});

test("shared mailboxes are not treated as a person", () => {
  assert.ok(isGenericMailbox("support@acme.example"));
  assert.ok(isGenericMailbox("ap@acme.example"));
  assert.ok(!isGenericMailbox("hana.sato@acme.example"));
});

// -------------------------------------------------------------- team list
test("every queue the router can pick has a description for the classifier", () => {
  for (const t of TEAMS) {
    assert.ok(t.description.length > 40, `${t.queue} needs a real description`);
    assert.ok(t.examples.length >= 2, `${t.queue} needs examples`);
  }
  const defs = queueDefinitions();
  for (const t of TEAMS) assert.ok(defs.includes(t.queue), `${t.queue} missing from prompt`);
});

test("the team list is still marked unvalidated, so the UI keeps saying so", () => {
  // Jared said no such list exists at Magnite and to infer it. If someone
  // flips these to true, it must be because his sheet actually arrived.
  assert.ok(TEAMS.every((t) => !t.validated));
});

// ------------------------------------------------------- sender-aware routing
const SPRINGSERVE_USER = {
  matched: true,
  description: "Marcus Hale at Northwind Media (in Salesforce and the platform), uses SPRINGSERVE.",
  products: ["SPRINGSERVE"],
  accountName: "Northwind Media",
};

test("a known SpringServe user's vague error mail is routed with more confidence", async () => {
  const vague = { subject: "Errors on our preroll router", fromEmail: "ops@northwind.example" };
  const anonymous = await classifyCase({ ...vague, sender: { matched: true, description: "", products: [], accountName: null } });
  const known = await classifyCase({ ...vague, sender: SPRINGSERVE_USER });

  assert.equal(known.predictedQueue, "SpringServe Support");
  assert.ok(
    known.confidence > anonymous.confidence,
    `expected the product match to raise confidence, got ${known.confidence} vs ${anonymous.confidence}`,
  );
  assert.match(known.reason, /SPRINGSERVE/);
});

test("an unidentified sender is never auto-routed, however well the words score", async () => {
  // This subject scores high on keywords alone.
  const strong = { subject: "VAST 303 errors on the preroll router in SpringServe", fromEmail: "nobody@unknown.example" };

  const identified = await classifyCase({ ...strong, sender: SPRINGSERVE_USER });
  assert.notEqual(identified.queue, NEEDS_REVIEW, "a known sender should route");

  const unknown = await classifyCase({
    ...strong,
    sender: { matched: false, description: "Sender not found.", products: [], accountName: null },
  });
  assert.equal(unknown.queue, NEEDS_REVIEW);
  assert.ok(unknown.confidence <= 55, `expected confidence capped, got ${unknown.confidence}`);
  assert.match(unknown.reason, /could not be identified/);
  // The prediction is still recorded, so the reviewer sees the suggestion.
  assert.equal(unknown.predictedQueue, "SpringServe Support");
});

test("a product match only helps the queue that actually supports that product", async () => {
  const billing = {
    subject: "Invoice does not match our monthly report",
    fromEmail: "ap@northwind.example",
    sender: SPRINGSERVE_USER,
  };
  const r = await classifyCase(billing);
  assert.equal(r.predictedQueue, "Billing & Finance");
  // SpringServe is not a Billing & Finance product, so no boost was applied.
  assert.ok(!/which matches Billing/.test(r.reason));
  assert.ok(!TEAM_BY_QUEUE.get("Billing & Finance")!.products.includes("SPRINGSERVE"));
});

test("the model is handed the team definitions, not bare queue names", async () => {
  let sawDefinitions = "";
  setRoutingModel({
    route: async (input: any) => {
      sawDefinitions = input.queueDefinitions ?? "";
      return { queue: "CTV Tech Ops", confidence: 92 };
    },
  });
  await classifyCase({ subject: "anything", fromEmail: "a@b.c" });
  setRoutingModel(null);
  assert.ok(sawDefinitions.includes("CTV Tech Ops:"), "team descriptions were not passed to the model");
  assert.ok(sawDefinitions.includes("SpringServe Support:"));
});
