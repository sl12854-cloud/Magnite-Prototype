/**
 * Loads the mock database: wireframe fixtures first, then deterministic bulk
 * rows. Safe to re-run: it wipes and reloads every table.
 *
 *   npm run db:seed        reload rows
 *   npm run db:reset       push schema, then reload rows
 *
 * Accounts, contacts, leads, opportunities and contracts come from
 * ./seed/generator. Case volume comes from ./volume, which is built backwards
 * from wireframe A2 so the routing metrics reproduce its numbers exactly.
 */
import { PrismaClient } from "@prisma/client";
import * as F from "./seed/fixtures";
import * as G from "./seed/generator";
import { generatePlatformUsers } from "./seed/platformUsers";
import { seedVolume } from "./volume";

const prisma = new PrismaClient();
const SEED = 20261123;
const BATCH = 500;

async function inBatches<T>(rows: T[], write: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += BATCH) await write(rows.slice(i, i + BATCH));
}

async function main() {
  const t0 = Date.now();
  const rng = new G.Rng(SEED);

  // Wipe in dependency order.
  await prisma.caseCorrection.deleteMany();
  await prisma.case.deleteMany();
  await prisma.platformUser.deleteMany();
  await prisma.lead.deleteMany();
  await prisma.opportunity.deleteMany();
  await prisma.magniteContract.deleteMany();
  await prisma.contact.updateMany({ data: { duplicateOfId: null } });
  await prisma.contact.deleteMany();
  await prisma.account.deleteMany();
  await prisma.magniteProduct.deleteMany();

  // ---------------------------------------------------------------- Products
  await prisma.magniteProduct.createMany({ data: F.PRODUCTS });
  const productId = Object.fromEntries((await prisma.magniteProduct.findMany()).map((p) => [p.code, p.id]));
  const productCodes = Object.keys(productId);

  // ---------------------------------------------------------------- Accounts
  const takenRanks = new Set(F.ACCOUNTS.map((a) => a.revenueRank).filter((r): r is number => r != null));
  const genAccounts = G.generateAccounts(rng, 40, takenRanks);
  // Competitors who are also clients. Jared called these out by name: they are
  // integrated with Magnite products and must never receive product mail.
  const competitors = [
    { name: "PubMatic", type: "Demand", region: "NA", country: "US", industry: "Ad tech", website: "pubmatic.example", ownerName: "M. Okafor", magniteLinkActive: false, revenueRank: 300, annualRevenueUsd: 240_000 },
    { name: "The Trade Desk", type: "Demand", region: "NA", country: "US", industry: "Ad tech", website: "thetradedesk.example", ownerName: "M. Okafor", magniteLinkActive: false, revenueRank: 301, annualRevenueUsd: 310_000 },
  ];
  await prisma.account.createMany({ data: [...F.ACCOUNTS, ...genAccounts, ...competitors] });
  const accounts = await prisma.account.findMany({ select: { id: true, name: true, type: true, country: true, ownerName: true } });
  const accountId = Object.fromEntries(accounts.map((a) => [a.name, a.id]));

  // ---------------------------------------------------------------- Contacts
  const genContacts = G.generateContacts(rng, accounts, 2400, 0.05);
  const fixtureContacts: G.GenContact[] = F.CONTACTS.map(({ account, ...c }) => ({ ...c, accountName: account, isPrimary: c.isPrimary ?? false, title: c.title }));
  const allContacts = [...fixtureContacts, ...genContacts];
  const primaries = allContacts.filter((c) => !c.duplicateOfEmail);
  const dupes = allContacts.filter((c) => c.duplicateOfEmail);
  await inBatches(primaries, (chunk) =>
    prisma.contact.createMany({ data: chunk.map(({ accountName, duplicateOfEmail: _d, ...c }) => ({ ...c, accountId: accountId[accountName] })) }),
  );
  const contactId: Record<string, string> = Object.fromEntries((await prisma.contact.findMany({ select: { id: true, email: true } })).map((c) => [c.email, c.id]));
  await inBatches(dupes, (chunk) =>
    prisma.contact.createMany({ data: chunk.map(({ accountName, duplicateOfEmail, ...c }) => ({ ...c, accountId: accountId[accountName], duplicateOfId: contactId[duplicateOfEmail!] })) }),
  );

  // ------------------------------------------------- Platform users (S1)
  // Roughly 10,000 hands-on-keyboard users against ~2,400 Salesforce
  // contacts, with 1,700 of those contacts also appearing as platform users.
  // That reproduces Jared's ratio: Salesforce knows a minority of the people
  // who actually use the platform.
  const storedContacts = await prisma.contact.findMany({
    select: { email: true, firstName: true, lastName: true, account: { select: { name: true } } },
  });
  const platformUsers = generatePlatformUsers(
    rng,
    accounts.filter((a) => a.type !== "Internal").map((a) => ({
      name: a.name,
      type: a.type,
      country: a.country,
      website: a.name.toLowerCase().replace(/[^a-z]+/g, "") + ".example",
    })),
    10_000,
    storedContacts.map((c) => ({ email: c.email, firstName: c.firstName, lastName: c.lastName, accountName: c.account?.name ?? "" })),
    1_700,
  );
  await inBatches(platformUsers, (chunk) =>
    prisma.platformUser.createMany({
      data: chunk.map((u) => ({ ...u, accountId: accountId[u.accountName] })),
    }),
  );

  // ----------------------------------------- Consent state on contacts (C2)
  // Unsubscribes are permanent and scattered; do-not-send is deliberate and
  // applies to every contact at a competitor account.
  const allStored = await prisma.contact.findMany({ select: { id: true, accountId: true } });
  const competitorIds = new Set(
    (await prisma.account.findMany({ where: { name: { in: competitors.map((c) => c.name) } }, select: { id: true } })).map((a) => a.id),
  );
  const unsubIds = allStored.filter((c) => !competitorIds.has(c.accountId ?? "") && rng.chance(0.08)).map((c) => c.id);
  await inBatches(unsubIds, (chunk) =>
    prisma.contact.updateMany({ where: { id: { in: chunk } }, data: { unsubscribed: true } }),
  );
  const dnsIds = allStored.filter((c) => competitorIds.has(c.accountId ?? "")).map((c) => c.id);
  if (dnsIds.length) {
    await prisma.contact.updateMany({ where: { id: { in: dnsIds } }, data: { doNotSend: true } });
  }

  // ---------------------------------------------------------------- Leads
  const fixtureLeads = F.LEADS.map(({ convertedAccount, convertedContactEmail, ...l }) => ({
    ...l,
    convertedAccountId: convertedAccount ? accountId[convertedAccount] : undefined,
    convertedContactId: convertedContactEmail ? contactId[convertedContactEmail] : undefined,
  }));
  await prisma.lead.createMany({ data: [...fixtureLeads, ...G.generateLeads(rng, 54)] });

  // ---------------------------------------------------------------- Opportunities
  const fixtureOpps = F.OPPORTUNITIES.map(({ account, product, ...o }) => ({ ...o, accountId: accountId[account], productId: productId[product] }));
  const genOpps = G.generateOpportunities(rng, accounts, productCodes, 52).map(({ accountName, productCode, ...o }) => ({ ...o, accountId: accountId[accountName], productId: productId[productCode] }));
  await prisma.opportunity.createMany({ data: [...fixtureOpps, ...genOpps] });

  // ---------------------------------------------------------------- Contracts
  const fixtureContracts = F.CONTRACTS.map(({ account, product, ...c }) => ({ ...c, accountId: accountId[account], productId: productId[product] }));
  const genContracts = G.generateContracts(rng, accounts, productCodes, 45, 500).map(({ accountName, productCode, ...c }) => ({ ...c, accountId: accountId[accountName], productId: productId[productCode] }));
  await prisma.magniteContract.createMany({ data: [...fixtureContracts, ...genContracts] });

  // ---------------------------------------------------------------- Cases on wireframe A1
  const fixtureCases = F.CASES.map(({ account, ...c }) => {
    const routed = c.confidence != null;
    return {
      ...c,
      accountId: accountId[account],
      contactId: contactId[c.fromEmail],
      routingMode: routed ? "ai" : undefined,
      // Provenance for the A2 metrics: a case below the 70% threshold was
      // never auto-routed, so its first queue was Needs review.
      initialQueue: routed ? (c.confidence! >= 70 ? c.queue : "Needs review") : undefined,
      attachmentBytes: 1_400_000 + ((c.caseNumber.charCodeAt(4) * 7919) % 2_600_000),
      routedAt: routed ? new Date(c.receivedAt.getTime() + 4 * 60_000) : undefined,
      assignedAt: routed && c.ownerName ? new Date(c.receivedAt.getTime() + 11 * 60_000) : undefined,
    };
  });
  await prisma.case.createMany({ data: fixtureCases });

  // ---------------------------------------------------------------- Case volume behind wireframe A2
  const volume = await seedVolume(prisma);

  const counts = {
    accounts: await prisma.account.count(),
    contacts: await prisma.contact.count(),
    platformUsers: await prisma.platformUser.count(),
    unsubscribed: await prisma.contact.count({ where: { unsubscribed: true } }),
    doNotSend: await prisma.contact.count({ where: { doNotSend: true } }),
    leads: await prisma.lead.count(),
    products: await prisma.magniteProduct.count(),
    opportunities: await prisma.opportunity.count(),
    contracts: await prisma.magniteContract.count(),
    cases: await prisma.case.count(),
    corrections: await prisma.caseCorrection.count(),
  };
  console.log(`Seeded in ${((Date.now() - t0) / 1000).toFixed(1)}s:`, counts, "(volume:", volume, ")");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
