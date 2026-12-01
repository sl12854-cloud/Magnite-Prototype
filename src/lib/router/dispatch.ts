import { prisma } from "../prisma";
import type { AccountContext, Workload } from "./assign";

/**
 * Database side of routing step two. Loads what pickOwner() and priorityFor()
 * need: the sender's account (by contact email) and how many open cases each
 * person already holds.
 */

export async function accountContextFor(fromEmail: string): Promise<{ accountId: string | null; contactId: string | null; account: AccountContext }> {
  const contact = await prisma.contact.findFirst({
    where: { email: fromEmail },
    select: {
      id: true,
      account: {
        select: {
          id: true, name: true, type: true, ownerName: true, revenueRank: true,
          contracts: { where: { status: "In termination" }, select: { id: true }, take: 1 },
          opportunities: {
            where: { renewalRisk: { in: ["Medium", "High"] }, stage: { notIn: ["Closed Won", "Closed Lost"] } },
            select: { id: true },
            take: 1,
          },
        },
      },
    },
  });
  if (!contact) return { accountId: null, contactId: null, account: null };
  const a = contact.account;
  return {
    accountId: a.id,
    contactId: contact.id,
    account: {
      name: a.name,
      type: a.type,
      ownerName: a.ownerName,
      revenueRank: a.revenueRank,
      contractInTermination: a.contracts.length > 0,
      renewalAtRisk: a.opportunities.length > 0,
    },
  };
}

/** Open (not Closed) cases per owner right now. */
export async function currentWorkload(): Promise<Workload> {
  const rows = await prisma.case.groupBy({
    by: ["ownerName"],
    where: { status: { not: "Closed" }, ownerName: { not: null } },
    _count: { _all: true },
  });
  const out: Workload = {};
  for (const r of rows) if (r.ownerName) out[r.ownerName] = r._count._all;
  return out;
}
