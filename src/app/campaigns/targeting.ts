'use server';

import { prisma } from '@/lib/prisma';
import { DATA_AS_OF, findClients, type AccountRow, type Risk, type TargetFilters, type TargetResult } from '@/lib/targeting';

/**
 * Loads every client with what targeting needs (live products, contract and
 * renewal state, contacts) and applies the filters. About 50 accounts and 2,500
 * contacts in the mock data, so one query and in-memory filtering is plenty.
 */
async function loadAccounts(): Promise<AccountRow[]> {
  const rows = await prisma.account.findMany({
    where: { type: { not: 'Internal' } },
    select: {
      id: true, name: true, type: true, region: true, country: true, ownerName: true, revenueRank: true,
      magniteLinkActive: true, streamingLastActiveAt: true,
      contracts: { select: { status: true, product: { select: { code: true } } } },
      opportunities: {
        where: { renewalRisk: { not: null }, stage: { notIn: ['Closed Won', 'Closed Lost'] } },
        select: { stage: true, renewalRisk: true },
        orderBy: { closeDate: 'asc' },
        take: 1,
      },
      contacts: {
        select: {
          id: true, firstName: true, lastName: true, email: true, title: true, country: true,
          consentOptIn: true, isPrimary: true, lastContactedAt: true, duplicateOfId: true,
        },
      },
    },
  });

  return rows.map((a) => ({
    id: a.id,
    name: a.name,
    type: a.type,
    region: a.region,
    country: a.country,
    ownerName: a.ownerName,
    revenueRank: a.revenueRank,
    magniteLinkActive: a.magniteLinkActive,
    streamingLastActiveAt: a.streamingLastActiveAt,
    liveProducts: a.contracts.filter((c) => c.status === 'Active').map((c) => c.product.code),
    contractInTermination: a.contracts.some((c) => c.status === 'In termination'),
    openRenewal: a.opportunities[0] ? { stage: a.opportunities[0].stage, risk: a.opportunities[0].renewalRisk as Risk } : null,
    contacts: a.contacts.map((c) => ({
      id: c.id,
      name: `${c.firstName} ${c.lastName}`,
      email: c.email,
      title: c.title,
      country: c.country,
      consentOptIn: c.consentOptIn,
      isPrimary: c.isPrimary,
      lastContactedAt: c.lastContactedAt,
      duplicateOfId: c.duplicateOfId,
    })),
  }));
}

export async function findTargets(filters: TargetFilters): Promise<TargetResult> {
  const accounts = await loadAccounts();
  return { clients: findClients(accounts, filters), asOf: DATA_AS_OF.toISOString() };
}
