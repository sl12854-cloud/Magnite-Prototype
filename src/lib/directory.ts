import { prisma } from "@/lib/prisma";
import { normaliseEmail, domainOf, isGenericMailbox } from "./directory-util";

/**
 * The merged contact directory (S1).
 *
 * Jared's central point on 24 Nov: Salesforce holds only the people someone
 * typed in — roughly 12,000 of about 50,000 platform users — so a prototype
 * that looks people up in Salesforce alone is blind to most of the client
 * base. Both prototypes read from here instead: one person, one row, keyed by
 * email, with the source recorded so the UI can show where the match came
 * from.
 *
 * This is a read-time merge rather than a materialised table on purpose. The
 * two sides are owned by different systems and a nightly rebuild would be one
 * more thing to be stale; at prototype scale the join is cheap, and in
 * production this is the seam where Nick Gerard's aggregation plugs in.
 */

export type DirectorySource = "salesforce" | "platform" | "both";

export type DirectoryPerson = {
  email: string;
  firstName: string;
  lastName: string;
  accountId: string | null;
  accountName: string | null;
  accountOwner: string | null;
  title: string | null;
  role: string | null;
  country: string | null;
  language: string;
  /** Product codes the person's account uses, from platform logins. */
  products: string[];
  source: DirectorySource;
  consentOptIn: boolean;
  unsubscribed: boolean;
  doNotSend: boolean;
  lastLoginAt: Date | null;
  lastContactedAt: Date | null;
};

const norm = normaliseEmail;
export { domainOf, isGenericMailbox, normaliseEmail } from "./directory-util";

// ---------------------------------------------------------------- the merge

/**
 * Build the whole directory. Used by the campaign candidate pool (C1) and by
 * the counts on screen; a single lookup should use `findPerson` instead.
 */
export async function loadDirectory(): Promise<DirectoryPerson[]> {
  const [contacts, platformUsers] = await Promise.all([
    prisma.contact.findMany({
      include: { account: { select: { id: true, name: true, ownerName: true } } },
    }),
    prisma.platformUser.findMany({
      include: { account: { select: { id: true, name: true, ownerName: true } } },
    }),
  ]);

  const byEmail = new Map<string, DirectoryPerson>();

  for (const c of contacts) {
    byEmail.set(norm(c.email), {
      email: norm(c.email),
      firstName: c.firstName,
      lastName: c.lastName,
      accountId: c.account?.id ?? null,
      accountName: c.account?.name ?? null,
      accountOwner: c.account?.ownerName ?? null,
      title: c.title ?? null,
      role: null,
      country: c.country ?? null,
      language: "en",
      products: [],
      source: "salesforce",
      consentOptIn: c.consentOptIn,
      unsubscribed: c.unsubscribed,
      doNotSend: c.doNotSend,
      lastLoginAt: null,
      lastContactedAt: c.lastContactedAt ?? null,
    });
  }

  for (const u of platformUsers) {
    const key = norm(u.email);
    const existing = byEmail.get(key);
    if (existing) {
      // In both systems. Salesforce wins on the fields a human curated;
      // the platform wins on the fields only it observes.
      existing.source = "both";
      existing.role = u.role ?? existing.role;
      existing.country = existing.country ?? u.country ?? null;
      existing.language = u.language || existing.language;
      existing.lastLoginAt = u.lastLoginAt ?? null;
      if (!existing.products.includes(u.productCode)) existing.products.push(u.productCode);
      existing.accountId = existing.accountId ?? u.accountId ?? null;
      existing.accountName = existing.accountName ?? u.accountName;
      existing.accountOwner = existing.accountOwner ?? u.account?.ownerName ?? null;
      continue;
    }
    byEmail.set(key, {
      email: key,
      firstName: u.firstName,
      lastName: u.lastName,
      accountId: u.accountId ?? null,
      accountName: u.account?.name ?? u.accountName,
      accountOwner: u.account?.ownerName ?? null,
      title: null,
      role: u.role ?? null,
      country: u.country ?? null,
      language: u.language,
      products: [u.productCode],
      // Platform-only people have never been through a consent capture, which
      // is exactly why they cannot simply be dropped into a campaign.
      source: "platform",
      consentOptIn: false,
      unsubscribed: false,
      doNotSend: false,
      lastLoginAt: u.lastLoginAt ?? null,
      lastContactedAt: null,
    });
  }

  return [...byEmail.values()];
}

// --------------------------------------------------------------- the lookup

export type SenderMatch =
  | { kind: "salesforce" | "platform" | "both"; person: DirectoryPerson }
  | { kind: "domain"; person: null; accountId: string | null; accountName: string; accountOwner: string | null; products: string[] }
  | { kind: "unknown"; person: null };

/**
 * Identify the sender of an email (Q1).
 *
 * Three passes, in the order Jared described: the exact address, then the
 * domain (so team@ridgenetwork.example still resolves to Ridge Network), then
 * give up and say so. Giving up is a real answer here — an unidentified sender
 * is the case the router should not be confident about.
 */
export async function findSender(email: string): Promise<SenderMatch> {
  const address = norm(email);
  const domain = domainOf(address);

  if (!isGenericMailbox(address)) {
    const [contact, platformUser] = await Promise.all([
      prisma.contact.findFirst({
        where: { email: { equals: address } },
        include: { account: { select: { id: true, name: true, ownerName: true } } },
      }),
      prisma.platformUser.findFirst({
        where: { email: { equals: address } },
        include: { account: { select: { id: true, name: true, ownerName: true } } },
      }),
    ]);

    if (contact || platformUser) {
      const kind = contact && platformUser ? "both" : contact ? "salesforce" : "platform";
      const accountId = contact?.account?.id ?? platformUser?.accountId ?? null;
      const products = accountId ? await productsForAccount(accountId) : [];
      return {
        kind,
        person: {
          email: address,
          firstName: contact?.firstName ?? platformUser!.firstName,
          lastName: contact?.lastName ?? platformUser!.lastName,
          accountId,
          accountName: contact?.account?.name ?? platformUser?.account?.name ?? platformUser?.accountName ?? null,
          accountOwner: contact?.account?.ownerName ?? platformUser?.account?.ownerName ?? null,
          title: contact?.title ?? null,
          role: platformUser?.role ?? null,
          country: contact?.country ?? platformUser?.country ?? null,
          language: platformUser?.language ?? "en",
          products,
          source: kind,
          consentOptIn: contact?.consentOptIn ?? false,
          unsubscribed: contact?.unsubscribed ?? false,
          doNotSend: contact?.doNotSend ?? false,
          lastLoginAt: platformUser?.lastLoginAt ?? null,
          lastContactedAt: contact?.lastContactedAt ?? null,
        },
      };
    }
  }

  // Domain pass: who else writes from this domain?
  if (domain) {
    const sibling = await prisma.platformUser.findFirst({
      where: { email: { endsWith: `@${domain}` } },
      include: { account: { select: { id: true, name: true, ownerName: true } } },
    });
    const siblingContact = sibling
      ? null
      : await prisma.contact.findFirst({
          where: { email: { endsWith: `@${domain}` } },
          include: { account: { select: { id: true, name: true, ownerName: true } } },
        });
    const acct = sibling?.account ?? siblingContact?.account ?? null;
    const accountName = acct?.name ?? sibling?.accountName ?? null;
    if (accountName) {
      return {
        kind: "domain",
        person: null,
        accountId: acct?.id ?? null,
        accountName,
        accountOwner: acct?.ownerName ?? null,
        products: acct?.id ? await productsForAccount(acct.id) : [],
      };
    }
  }

  return { kind: "unknown", person: null };
}

/** Product codes an account actually uses, from platform logins and contracts. */
async function productsForAccount(accountId: string): Promise<string[]> {
  const [logins, contracts] = await Promise.all([
    prisma.platformUser.findMany({
      where: { accountId },
      select: { productCode: true },
      distinct: ["productCode"],
    }),
    prisma.magniteContract.findMany({
      where: { accountId, status: { in: ["Active", "Pending signature"] } },
      select: { product: { select: { code: true } } },
    }),
  ]);
  return [...new Set([...logins.map((l) => l.productCode), ...contracts.map((c) => c.product.code)])];
}

/** One-line summary for the sender card and the classifier prompt. */
export function describeSender(match: SenderMatch): string {
  switch (match.kind) {
    case "unknown":
      return "Sender not found in Salesforce or the platform directory.";
    case "domain":
      return `No record for this address, but the domain belongs to ${match.accountName}${
        match.products.length ? ` (uses ${match.products.join(", ")})` : ""
      }.`;
    default: {
      const p = match.person;
      const where =
        match.kind === "both"
          ? "in Salesforce and the platform"
          : match.kind === "salesforce"
            ? "in Salesforce only"
            : "a platform user, not in Salesforce";
      return `${p.firstName} ${p.lastName} at ${p.accountName ?? "an unknown account"} (${where})${
        p.products.length ? `, uses ${p.products.join(", ")}` : ""
      }.`;
    }
  }
}
