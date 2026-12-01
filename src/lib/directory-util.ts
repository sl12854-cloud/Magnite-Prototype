/**
 * Directory helpers with no database behind them, so the routing logic that
 * depends on them can be tested without Prisma.
 */
export const normaliseEmail = (e: string) => e.trim().toLowerCase();

export const domainOf = (e: string) => normaliseEmail(e).split("@")[1] ?? "";

/**
 * Shared mailboxes resolve to an account but never to one person, so a match
 * on these is treated as a domain match rather than an identity match.
 */
const GENERIC_LOCAL_PARTS = new Set([
  "info", "support", "help", "hello", "contact", "sales", "billing",
  "accounts", "ap", "ar", "legal", "privacy", "admin", "noreply", "no-reply",
]);

export const isGenericMailbox = (e: string) =>
  GENERIC_LOCAL_PARTS.has(normaliseEmail(e).split("@")[0] ?? "");
