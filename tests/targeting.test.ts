import { test } from "node:test";
import assert from "node:assert/strict";
import * as F from "../prisma/seed/fixtures";
import {
  DATA_AS_OF, EMPTY_FILTERS, chipsFor, contactExclusion, defaultPicks, findClients, parseAudience, summarize,
  type AccountRow, type Risk,
} from "../src/lib/targeting";

/** The wireframe accounts as the server action would load them, without a database. */
function fixtureAccounts(): AccountRow[] {
  const byEmail = new Map(F.CONTACTS.map((c) => [c.email, c]));
  return F.ACCOUNTS.map((a) => {
    const contracts = F.CONTRACTS.filter((c) => c.account === a.name);
    const renewal = F.OPPORTUNITIES.find((o) => o.account === a.name && o.renewalRisk && !o.stage.startsWith("Closed"));
    return {
      id: a.name,
      name: a.name,
      type: a.type,
      region: a.region,
      country: a.country,
      ownerName: a.ownerName,
      revenueRank: a.revenueRank ?? null,
      magniteLinkActive: a.magniteLinkActive,
      streamingLastActiveAt: a.streamingLastActiveAt ?? null,
      liveProducts: contracts.filter((c) => c.status === "Active").map((c) => c.product),
      contractInTermination: contracts.some((c) => c.status === "In termination"),
      openRenewal: renewal ? { stage: renewal.stage, risk: renewal.renewalRisk as Risk } : null,
      contacts: F.CONTACTS.filter((c) => c.account === a.name).map((c) => ({
        id: c.email,
        name: `${c.firstName} ${c.lastName}`,
        email: c.email,
        title: c.title,
        country: c.country ?? null,
        consentOptIn: c.consentOptIn,
        isPrimary: "isPrimary" in c ? Boolean(c.isPrimary) : false,
        lastContactedAt: c.lastContactedAt ?? null,
        duplicateOfId: "duplicateOfEmail" in c && c.duplicateOfEmail ? byEmail.get(c.duplicateOfEmail as string)!.email : null,
      })),
    };
  });
}

test("targeting uses the same 'today' as the seed", () => {
  assert.equal(DATA_AS_OF.getTime(), F.NOW.getTime());
});

test("the wireframe sentence becomes the wireframe's filter chips", () => {
  const f = parseAudience("Publishers not using Magnite Link, active in Streaming in the last 90 days, exclude anyone contacted in the last 14 days");
  assert.deepEqual(f.accountTypes, ["Publisher"]);
  assert.deepEqual(f.notUsingProducts, ["LINK"]);
  assert.equal(f.activeWithinDays, 90);
  assert.equal(f.notContactedWithinDays, 14);
  assert.deepEqual(chipsFor(f).map((c) => c.label), [
    "Account type = Publisher",
    "Magnite Link active = false",
    "Streaming last active ≤ 90 days",
    "Last contacted > 14 days",
    "Consent = opted in (required)",
    "Country present (required)",
  ]);
});

test("consent and country are required even with no filters at all", () => {
  const base = { id: "x", name: "X", email: "x@x.com", title: null, isPrimary: false, lastContactedAt: null, duplicateOfId: null };
  assert.equal(contactExclusion({ ...base, country: "US", consentOptIn: false }, EMPTY_FILTERS), "noConsent");
  assert.equal(contactExclusion({ ...base, country: null, consentOptIn: true }, EMPTY_FILTERS), "noCountry");
  assert.equal(contactExclusion({ ...base, country: "US", consentOptIn: true, duplicateOfId: "y" }, EMPTY_FILTERS), "duplicate");
  assert.equal(contactExclusion({ ...base, country: "US", consentOptIn: true }, EMPTY_FILTERS), null);
});

test("Link upsell audience: only publishers without Link, active in 90 days", () => {
  const clients = findClients(fixtureAccounts(), parseAudience("Publishers not using Magnite Link, active in Streaming in the last 90 days"));
  const names = clients.map((c) => c.name);
  assert.ok(!names.includes("Northwind Media"), "Northwind already has Link");
  assert.ok(!names.includes("Atlas Buyers"), "Atlas is demand, not a publisher");
  assert.ok(!names.includes("Magnite (internal)"), "internal accounts are never targeted");
  assert.ok(names.includes("Orchard TV"));
  for (const c of clients) {
    assert.equal(c.type, "Publisher");
    assert.ok(!c.products.includes("LINK"), `${c.name} uses Link`);
  }
});

test("contacts reached in the last 14 days are skipped and counted", () => {
  const f = parseAudience("Publishers, exclude anyone contacted in the last 14 days");
  const kestrel = findClients(fixtureAccounts(), f).find((c) => c.name === "Kestrel Games")!;
  assert.equal(kestrel.reachable.length, 0, "Lukas Fischer was contacted 9 days ago");
  assert.equal(kestrel.excluded.recentlyContacted, 1);
});

test("clients sales owns start unticked, with the reason", () => {
  const clients = findClients(fixtureAccounts(), EMPTY_FILTERS);
  const picks = defaultPicks(clients);
  const meridian = clients.find((c) => c.name === "Meridian Plus KK")!;
  assert.ok(meridian.holdReason, "Meridian is a top-40 publisher or in a renewal");
  assert.equal(picks[meridian.id], false);
  const cobalt = clients.find((c) => c.name === "Cobalt Agency Group")!;
  assert.equal(cobalt.reachable.length, 0, "Cobalt's only contact has no country");
  assert.equal(picks[cobalt.id], false, "a client nobody can be emailed at is never picked");
});

test("summary only counts the clients that are picked", () => {
  const clients = findClients(fixtureAccounts(), EMPTY_FILTERS);
  const none = summarize(clients, {});
  assert.equal(none.picked, 0);
  assert.equal(none.contacts, 0);
  const all = Object.fromEntries(clients.map((c) => [c.id, true]));
  const s = summarize(clients, all);
  assert.equal(s.picked, clients.length);
  assert.equal(s.contacts, clients.reduce((n, c) => n + c.reachable.length, 0));
  assert.equal(s.byRegion.reduce((n, r) => n + r.contacts, 0), s.contacts);
});
