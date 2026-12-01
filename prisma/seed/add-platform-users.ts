/**
 * Additive loader for the platform-user directory (S1).
 *
 * The database is shared, so `npm run db:reset` would reload every row for
 * everyone. This script only adds what S1 needs and leaves every existing row
 * alone:
 *
 *   - the two competitor accounts Jared named (PubMatic, The Trade Desk)
 *   - ~10,000 platform users, 1,700 of whom are existing Salesforce contacts
 *   - unsubscribe and do-not-send flags on contacts
 *
 * Idempotent: re-running clears only the rows it created and rebuilds them.
 *
 *   npx tsx prisma/seed/add-platform-users.ts
 */
import { PrismaClient } from "@prisma/client";
import { Rng } from "./generator";
import { generatePlatformUsers } from "./platformUsers";

const prisma = new PrismaClient();
const SEED = 20261130;
const BATCH = 500;

const COMPETITORS = [
  { name: "PubMatic", website: "pubmatic.example", revenueRank: 300, annualRevenueUsd: 240_000 },
  { name: "The Trade Desk", website: "thetradedesk.example", revenueRank: 301, annualRevenueUsd: 310_000 },
];

async function inBatches<T>(rows: T[], write: (chunk: T[]) => Promise<unknown>) {
  for (let i = 0; i < rows.length; i += BATCH) await write(rows.slice(i, i + BATCH));
}

async function main() {
  const t0 = Date.now();
  const rng = new Rng(SEED);

  // ---------------------------------------------- competitor accounts (C2)
  for (const c of COMPETITORS) {
    const existing = await prisma.account.findFirst({ where: { name: c.name } });
    if (existing) continue;
    await prisma.account.create({
      data: {
        name: c.name, type: "Demand", region: "NA", country: "US",
        industry: "Ad tech", website: c.website, ownerName: "M. Okafor",
        magniteLinkActive: false, revenueRank: c.revenueRank, annualRevenueUsd: c.annualRevenueUsd,
      },
    });
    // One contact each, so the do-not-send rule has something to exclude.
    const account = await prisma.account.findFirst({ where: { name: c.name } });
    await prisma.contact.create({
      data: {
        accountId: account!.id,
        firstName: "Partnerships", lastName: "Team",
        email: `partnerships@${c.website}`,
        title: "Partnerships", country: "US",
        consentOptIn: true, doNotSend: true, isPrimary: true,
      },
    });
  }

  // ------------------------------------------------------- platform users
  // Rebuild rather than append, so re-running does not double the directory.
  const removed = await prisma.platformUser.deleteMany();

  const accounts = await prisma.account.findMany({
    select: { id: true, name: true, type: true, country: true },
  });
  const accountId = Object.fromEntries(accounts.map((a) => [a.name, a.id]));
  const contacts = await prisma.contact.findMany({
    select: { email: true, firstName: true, lastName: true, account: { select: { name: true } } },
  });

  const users = generatePlatformUsers(
    rng,
    accounts
      .filter((a) => a.type !== "Internal")
      .map((a) => ({
        name: a.name,
        type: a.type,
        country: a.country,
        website: a.name.toLowerCase().replace(/[^a-z]+/g, "") + ".example",
      })),
    10_000,
    contacts.map((c) => ({
      email: c.email,
      firstName: c.firstName,
      lastName: c.lastName,
      accountName: c.account?.name ?? "",
    })),
    1_700,
  );

  await inBatches(users, (chunk) =>
    prisma.platformUser.createMany({
      data: chunk.map((u) => ({ ...u, accountId: accountId[u.accountName] ?? null })),
      skipDuplicates: true,
    }),
  );

  // ------------------------------------------------- consent state on contacts
  // Only set flags that are still at their default, so a flag someone set by
  // hand is never overwritten.
  const competitorIds = new Set(
    (await prisma.account.findMany({
      where: { name: { in: COMPETITORS.map((c) => c.name) } },
      select: { id: true },
    })).map((a) => a.id),
  );

  const candidates = await prisma.contact.findMany({
    where: { unsubscribed: false, doNotSend: false },
    select: { id: true, accountId: true },
  });
  const unsub = candidates.filter((c) => !competitorIds.has(c.accountId ?? "") && rng.chance(0.08)).map((c) => c.id);
  await inBatches(unsub, (chunk) =>
    prisma.contact.updateMany({ where: { id: { in: chunk } }, data: { unsubscribed: true } }),
  );
  await prisma.contact.updateMany({
    where: { accountId: { in: [...competitorIds] } },
    data: { doNotSend: true },
  });

  console.log(`Added in ${((Date.now() - t0) / 1000).toFixed(1)}s:`, {
    platformUsersRemoved: removed.count,
    platformUsers: await prisma.platformUser.count(),
    alsoInSalesforce: 1_700,
    unsubscribed: await prisma.contact.count({ where: { unsubscribed: true } }),
    doNotSend: await prisma.contact.count({ where: { doNotSend: true } }),
    contacts: await prisma.contact.count(),
  });
}

main()
  .catch((e) => { console.error(e); process.exit(1); })
  .finally(() => prisma.$disconnect());
