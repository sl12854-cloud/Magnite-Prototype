import { test } from "node:test";
import assert from "node:assert/strict";
import { TEAMS, dispatch, pickOwner, priorityFor, type AccountContext } from "../src/lib/router/assign";
import { NEEDS_REVIEW, ROUTABLE_QUEUES } from "../src/lib/router/queues";

const acct = (o: Partial<NonNullable<AccountContext>> = {}): AccountContext => ({
  name: "Orchard TV", type: "Publisher", ownerName: "A. Nguyen", revenueRank: 57,
  contractInTermination: false, renewalAtRisk: false, ...o,
});

test("every routable queue has at least one person", () => {
  for (const q of ROUTABLE_QUEUES) assert.ok(TEAMS[q]?.length, q);
});

test("Needs review never gets an owner; a human triages it first", () => {
  assert.equal(pickOwner(NEEDS_REVIEW, acct(), {}).owner, null);
});

test("the client's account owner gets the case when they work that queue", () => {
  const r = pickOwner("CTV Tech Ops", acct({ ownerName: "K. Tanaka" }), { "K. Tanaka": 30, "A. Nguyen": 0 });
  assert.equal(r.owner, "K. Tanaka", "relationship beats workload");
  assert.match(r.why, /account owner/);
});

test("otherwise the least busy person on the team gets it", () => {
  const r = pickOwner("CTV Tech Ops", acct({ ownerName: "S. Ruiz" }), { "A. Nguyen": 12, "K. Tanaka": 4 });
  assert.equal(r.owner, "K. Tanaka");
  assert.match(r.why, /least open cases/);
});

test("a tie goes to the team lead (first on the roster)", () => {
  assert.equal(pickOwner("SpringServe Support", null, {}).owner, "D. Park");
});

test("routing a batch spreads work across the team", () => {
  const workload: Record<string, number> = {};
  const owners: string[] = [];
  for (let i = 0; i < 4; i++) {
    const d = dispatch({ queue: "SpringServe Support", reason: "rules" }, { subject: "VAST error" }, null, workload);
    owners.push(d.owner!);
    workload[d.owner!] = (workload[d.owner!] ?? 0) + 1;
  }
  assert.deepEqual(owners.sort(), ["D. Park", "D. Park", "K. Tanaka", "K. Tanaka"]);
});

test("a live outage at a top-40 client is Urgent", () => {
  const p = priorityFor({ subject: "Fill rate dropped to 12% on CTV after tag update" }, acct({ revenueRank: 12 }));
  assert.equal(p.priority, "Urgent");
});

test("error codes and paused deals count as live problems", () => {
  const top = acct({ revenueRank: 21 });
  assert.equal(priorityFor({ subject: "Reporting API returning 500s for yesterday's data" }, top).priority, "Urgent");
  assert.equal(priorityFor({ subject: "Fwd: deal 88213 paused on the streaming platform?" }, top).priority, "Urgent");
  assert.equal(priorityFor({ subject: "We paused for the holidays, any tips?" }, acct()).priority, "Normal");
});

test("an outage at a smaller client is High, a top-40 question is High, a routine question is Normal", () => {
  assert.equal(priorityFor({ subject: "Ads not serving since last night" }, acct()).priority, "High");
  assert.equal(priorityFor({ subject: "Who is our account manager now?" }, acct({ revenueRank: 8 })).priority, "High");
  assert.equal(priorityFor({ subject: "Who is our account manager now?" }, acct()).priority, "Normal");
  assert.equal(priorityFor({ subject: "Question about our contract" }, acct({ renewalAtRisk: true })).priority, "High");
});

test("the stored reason explains every step on its own line", () => {
  const d = dispatch({ queue: "Billing & Finance", reason: "Invoice terms matched Billing & Finance." }, { subject: "Invoice 10422" }, acct(), {});
  const lines = d.reason.split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[0], /^Queue:/);
  assert.match(lines[1], /^Sender: Orchard TV/);
  assert.match(lines[2], /^Normal:/);
  assert.match(lines[3], /^Owner: M\. Okafor/);
});
