/**
 * Hands-on-keyboard platform users (S1).
 *
 * The ratio is the point of this file. Magnite has roughly 50,000 platform
 * users and about 12,000 of them have ever been entered into Salesforce, so
 * the demo has to show a directory where Salesforce is the minority view.
 * Scaled to the prototype's ~2,400 contacts that means ~10,000 platform users
 * with a deliberate partial overlap, giving three populations the UI can show
 * apart: Salesforce only, Platform only, and Both.
 */
import { Rng } from "./generator";

export type GenPlatformUser = {
  email: string;
  firstName: string;
  lastName: string;
  accountName: string;
  productCode: string;
  role?: string;
  country?: string;
  language: string;
  lastLoginAt?: Date;
};

const FIRST = [
  "Aiko", "Marcus", "Priya", "Tomas", "Lena", "Hiro", "Sofia", "Daniel", "Yuki", "Omar",
  "Clara", "Mateo", "Ingrid", "Noah", "Ravi", "Elena", "Jonas", "Mei", "Felipe", "Anna",
  "Kenji", "Zara", "Pablo", "Nina", "Oliver", "Rina", "Victor", "Amara", "Luca", "Hana",
];
const LAST = [
  "Sato", "Hale", "Desai", "Novak", "Berg", "Tanaka", "Ramos", "Fisher", "Mori", "Haddad",
  "Jensen", "Silva", "Lindqvist", "Bennett", "Nair", "Voss", "Weber", "Chen", "Costa", "Olsen",
  "Yamada", "Okafor", "Reyes", "Petrov", "Walsh", "Ito", "Marino", "Diallo", "Rossi", "Kim",
];

/** Platform roles, not Salesforce job titles: what they do in the product. */
const ROLES = [
  "Ad Ops", "Trafficker", "Yield Manager", "Platform Admin", "Analyst",
  "Engineer", "Finance", "Account Manager", "Campaign Manager",
];

const LANG_BY_COUNTRY: Record<string, string> = { JP: "ja", FR: "fr", DE: "de", BR: "pt", ES: "es" };

/**
 * Which products an account's users log in to. Publishers skew to the supply
 * side, demand partners to the buy side; a few accounts use both.
 */
function productsFor(rng: Rng, type: string): string[] {
  if (type === "Demand" || type === "Agency") {
    return rng.chance(0.3) ? ["DVPLUS", "CLEARLINE"] : [rng.pick(["DVPLUS", "CLEARLINE"])];
  }
  const pool = ["SPRINGSERVE", "STREAMING", "LINK", "CURATION"];
  const n = rng.chance(0.45) ? 2 : 1;
  return rng.shuffle([...pool]).slice(0, n);
}

export function generatePlatformUsers(
  rng: Rng,
  accounts: { name: string; type: string; country: string; website: string }[],
  total: number,
  /** Existing Salesforce contacts, so a share of users can be the same people. */
  contacts: { email: string; firstName: string; lastName: string; accountName: string }[],
  overlap: number,
): GenPlatformUser[] {
  const out: GenPlatformUser[] = [];
  const used = new Set<string>();
  const clients = accounts.filter((a) => a.type !== "Internal");

  // --- the overlap: people who are in both systems -------------------------
  const shared = rng.shuffle([...contacts]).slice(0, Math.min(overlap, contacts.length));
  for (const c of shared) {
    const account = clients.find((a) => a.name === c.accountName) ?? rng.pick(clients);
    const country = account.country;
    out.push({
      email: c.email.toLowerCase(),
      firstName: c.firstName,
      lastName: c.lastName,
      accountName: account.name,
      productCode: rng.pick(productsFor(rng, account.type)),
      role: rng.pick(ROLES),
      country,
      language: LANG_BY_COUNTRY[country] ?? "en",
      lastLoginAt: daysBefore(rng, rng.int(0, 60)),
    });
    used.add(c.email.toLowerCase());
  }

  // --- the rest: people Salesforce has never heard of ----------------------
  let guard = 0;
  while (out.length < total && guard++ < total * 12) {
    const account = rng.pick(clients);
    const first = rng.pick(FIRST);
    const last = rng.pick(LAST);
    const domain = account.website;
    // Platform logins are usually role-shaped or initial-shaped, not the
    // tidy first.last Salesforce tends to hold.
    const localPart = rng.chance(0.35)
      ? `${first[0].toLowerCase()}${last.toLowerCase()}`
      : rng.chance(0.5)
        ? `${first.toLowerCase()}.${last.toLowerCase()}`
        : `${first.toLowerCase()}${rng.int(2, 99)}`;
    const email = `${localPart}@${domain}`.toLowerCase();
    if (used.has(email)) continue;
    used.add(email);

    const country = rng.chance(0.85) ? account.country : rng.pick(["US", "GB", "JP", "DE", "AU"]);
    out.push({
      email,
      firstName: first,
      lastName: last,
      accountName: account.name,
      productCode: rng.pick(productsFor(rng, account.type)),
      role: rng.pick(ROLES),
      country,
      language: LANG_BY_COUNTRY[country] ?? "en",
      // Most have logged in recently; a tail have not been seen in months,
      // which is what makes "active platform user" a real filter.
      lastLoginAt: rng.chance(0.8)
        ? daysBefore(rng, rng.int(0, 45))
        : daysBefore(rng, rng.int(120, 400)),
    });
  }

  return out;
}

function daysBefore(rng: Rng, days: number): Date {
  const base = new Date("2026-11-24T12:00:00Z").getTime();
  return new Date(base - days * 86400000 - rng.int(0, 86399) * 1000);
}
