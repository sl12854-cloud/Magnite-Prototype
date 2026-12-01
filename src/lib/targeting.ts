// B2 step 1 · picking the clients a campaign goes to.
//
// Marketing describes the audience (in plain language or with the filter panel),
// this module turns that into filters, applies them to accounts and their
// contacts, and explains every client or contact it leaves out. Pure functions
// only: the server action in src/app/campaigns/targeting.ts loads the rows from
// Prisma, and tests/targeting.test.ts runs the same code without a database.

export type AccountType = 'Publisher' | 'Demand' | 'Agency';
export type Risk = 'Low' | 'Medium' | 'High';

export const ACCOUNT_TYPES: AccountType[] = ['Publisher', 'Demand', 'Agency'];
export const REGIONS = ['NA', 'EMEA', 'APAC', 'JP'] as const;
export const REGION_NAMES: Record<string, string> = { NA: 'North America', EMEA: 'EMEA', APAC: 'APAC', JP: 'Japan' };
export const PRODUCTS: { code: string; name: string }[] = [
  { code: 'STREAMING', name: 'Streaming' },
  { code: 'SPRINGSERVE', name: 'SpringServe' },
  { code: 'DVPLUS', name: 'DV+' },
  { code: 'CLEARLINE', name: 'ClearLine' },
  { code: 'LINK', name: 'Magnite Link' },
  { code: 'CURATION', name: 'Curation' },
];
export const productName = (code: string) => PRODUCTS.find((p) => p.code === code)?.name ?? code;

/** Top publishers by revenue are handed to their account owner for 1:1 outreach instead of a campaign. */
export const PREMIUM_RANK = 40;

/**
 * "Today" for the day-based filters. The seed writes every date relative to
 * fixtures.NOW, so filtering against the same instant keeps results identical
 * on every run (prisma/seed/fixtures.ts).
 */
export const DATA_AS_OF = new Date('2026-11-23T17:00:00Z');

export type TargetFilters = {
  accountTypes: AccountType[]; // empty = any
  regions: string[]; // empty = any
  usesProducts: string[]; // must have every one of these live
  notUsingProducts: string[]; // must have none of these live
  activeWithinDays: number | null; // Streaming activity on the account
  notContactedWithinDays: number | null; // contact-level
  topRevenueRank: number | null; // e.g. 100 = top 100 accounts by revenue
  renewalRisk: Risk[]; // has an open renewal at one of these risk levels
  primaryOnly: boolean; // only each client's primary contact
};

export const EMPTY_FILTERS: TargetFilters = {
  accountTypes: [], regions: [], usesProducts: [], notUsingProducts: [],
  activeWithinDays: null, notContactedWithinDays: null, topRevenueRank: null, renewalRisk: [], primaryOnly: false,
};

// ---------------------------------------------------------------- input rows

export type ContactRow = {
  id: string;
  name: string;
  email: string;
  title: string | null;
  country: string | null;
  consentOptIn: boolean;
  isPrimary: boolean;
  lastContactedAt: Date | null;
  duplicateOfId: string | null;
};

export type AccountRow = {
  id: string;
  name: string;
  type: string;
  region: string;
  country: string;
  ownerName: string;
  revenueRank: number | null;
  magniteLinkActive: boolean;
  streamingLastActiveAt: Date | null;
  liveProducts: string[]; // product codes on Active contracts
  contractInTermination: boolean;
  openRenewal: { stage: string; risk: Risk } | null;
  contacts: ContactRow[];
};

// ---------------------------------------------------------------- output rows

export type ContactExclusion = 'duplicate' | 'noConsent' | 'noCountry' | 'recentlyContacted' | 'notPrimary';

export const EXCLUSION_LABEL: Record<ContactExclusion, string> = {
  duplicate: 'possible duplicate',
  noConsent: 'no consent',
  noCountry: 'no country',
  recentlyContacted: 'contacted recently',
  notPrimary: 'not the primary contact',
};

export type Client = {
  id: string;
  name: string;
  type: string;
  region: string;
  country: string;
  ownerName: string;
  revenueRank: number | null;
  products: string[];
  reachable: ContactRow[]; // contacts the campaign can email
  totalContacts: number;
  excluded: Record<ContactExclusion, number>;
  /** Why marketing should leave this client out by default (sales owns the relationship), or null. */
  holdReason: string | null;
};

export type TargetResult = { clients: Client[]; asOf: string };

const DAY = 86_400_000;
const daysSince = (d: Date | null, now: Date) => (d ? (now.getTime() - d.getTime()) / DAY : Infinity);

/** Products the account is live on. Magnite Link also counts when the account flag says so. */
export function productsOf(a: AccountRow): string[] {
  const set = new Set(a.liveProducts);
  if (a.magniteLinkActive) set.add('LINK');
  return PRODUCTS.map((p) => p.code).filter((c) => set.has(c));
}

export function accountMatches(a: AccountRow, f: TargetFilters, now = DATA_AS_OF): boolean {
  if (a.type === 'Internal') return false;
  if (f.accountTypes.length && !f.accountTypes.includes(a.type as AccountType)) return false;
  if (f.regions.length && !f.regions.includes(a.region)) return false;
  const live = productsOf(a);
  if (f.usesProducts.some((p) => !live.includes(p))) return false;
  if (f.notUsingProducts.some((p) => live.includes(p))) return false;
  if (f.activeWithinDays !== null && daysSince(a.streamingLastActiveAt, now) > f.activeWithinDays) return false;
  if (f.topRevenueRank !== null && (a.revenueRank == null || a.revenueRank > f.topRevenueRank)) return false;
  if (f.renewalRisk.length && !(a.openRenewal && f.renewalRisk.includes(a.openRenewal.risk))) return false;
  return true;
}

/** First reason a contact cannot be emailed, in the order the wireframe counts them. */
export function contactExclusion(c: ContactRow, f: TargetFilters, now = DATA_AS_OF): ContactExclusion | null {
  if (c.duplicateOfId) return 'duplicate';
  if (!c.consentOptIn) return 'noConsent';
  if (!c.country) return 'noCountry';
  if (f.notContactedWithinDays !== null && daysSince(c.lastContactedAt, now) <= f.notContactedWithinDays) return 'recentlyContacted';
  if (f.primaryOnly && !c.isPrimary) return 'notPrimary';
  return null;
}

/** Clients sales would not want in a mass email. They show up unticked, with the reason. */
export function holdReason(a: AccountRow): string | null {
  if (a.contractInTermination) return 'Contract in termination';
  if (a.openRenewal) return `In a renewal conversation (${a.openRenewal.stage}, ${a.openRenewal.risk.toLowerCase()} risk)`;
  if (a.type === 'Publisher' && a.revenueRank != null && a.revenueRank <= PREMIUM_RANK) return `Premium publisher (#${a.revenueRank}): account owner does 1:1 outreach`;
  return null;
}

export function findClients(accounts: AccountRow[], f: TargetFilters, now = DATA_AS_OF): Client[] {
  const out: Client[] = [];
  for (const a of accounts) {
    if (!accountMatches(a, f, now)) continue;
    const excluded: Record<ContactExclusion, number> = { duplicate: 0, noConsent: 0, noCountry: 0, recentlyContacted: 0, notPrimary: 0 };
    const reachable: ContactRow[] = [];
    for (const c of a.contacts) {
      const why = contactExclusion(c, f, now);
      if (why) excluded[why]++;
      else reachable.push(c);
    }
    out.push({
      id: a.id, name: a.name, type: a.type, region: a.region, country: a.country, ownerName: a.ownerName,
      revenueRank: a.revenueRank, products: productsOf(a), reachable, totalContacts: a.contacts.length, excluded,
      holdReason: holdReason(a),
    });
  }
  // Biggest clients first, then by name.
  return out.sort((x, y) => (x.revenueRank ?? 9999) - (y.revenueRank ?? 9999) || x.name.localeCompare(y.name));
}

/** Default picks: every matching client except the ones on hold. */
export function defaultPicks(clients: Client[]): Record<string, boolean> {
  return Object.fromEntries(clients.map((c) => [c.id, c.holdReason === null && c.reachable.length > 0]));
}

export type Summary = {
  matched: number;
  picked: number;
  onHold: number;
  contacts: number;
  excluded: Record<ContactExclusion, number>;
  byRegion: { region: string; clients: number; contacts: number }[];
};

export function summarize(clients: Client[], picks: Record<string, boolean>): Summary {
  const chosen = clients.filter((c) => picks[c.id]);
  const excluded: Record<ContactExclusion, number> = { duplicate: 0, noConsent: 0, noCountry: 0, recentlyContacted: 0, notPrimary: 0 };
  for (const c of chosen) for (const k of Object.keys(excluded) as ContactExclusion[]) excluded[k] += c.excluded[k];
  const byRegion = REGIONS.map((r) => {
    const inR = chosen.filter((c) => c.region === r);
    return { region: r, clients: inR.length, contacts: inR.reduce((s, c) => s + c.reachable.length, 0) };
  }).filter((r) => r.clients > 0);
  return {
    matched: clients.length,
    picked: chosen.length,
    onHold: clients.filter((c) => c.holdReason).length,
    contacts: chosen.reduce((s, c) => s + c.reachable.length, 0),
    excluded,
    byRegion,
  };
}

// ---------------------------------------------------------------- plain language

/**
 * Plain-language audience -> filters. Keyword rules for the prototype; the real
 * build swaps this for the model call and keeps the same TargetFilters shape,
 * so the panel and chips do not change.
 */
export function parseAudience(text: string): TargetFilters {
  const t = text.toLowerCase();
  const f: TargetFilters = { ...EMPTY_FILTERS, accountTypes: [], regions: [], usesProducts: [], notUsingProducts: [], renewalRisk: [] };

  if (/publisher|media owner|billboard/.test(t)) f.accountTypes.push('Publisher');
  if (/\bdemand\b|\bdsp|buyer|trading desk/.test(t)) f.accountTypes.push('Demand');
  if (/agenc/.test(t)) f.accountTypes.push('Agency');

  for (const p of PRODUCTS) {
    const name = p.name.toLowerCase().replace('+', '\\+');
    const neg = new RegExp(`(not using|without|no|not on)\\s+(magnite\\s+)?${name}`);
    const pos = new RegExp(`(using|on|with|live on)\\s+(magnite\\s+)?${name}`);
    if (neg.test(t)) f.notUsingProducts.push(p.code);
    else if (pos.test(t)) f.usesProducts.push(p.code);
  }

  const active = t.match(/active[^,.;]*?(?:last|past) (\d+) days/);
  if (active) f.activeWithinDays = Number(active[1]);

  const contacted = t.match(/(?:exclude|not|except|skip)[^,.;]*contacted[^,.;]*(?:last|past) (\d+) days/);
  if (contacted) f.notContactedWithinDays = Number(contacted[1]);

  const top = t.match(/top (\d+)/);
  if (top) f.topRevenueRank = Number(top[1]);

  for (const r of ['low', 'medium', 'high'] as const) if (new RegExp(`${r}[- ]risk`).test(t)) f.renewalRisk.push((r[0].toUpperCase() + r.slice(1)) as Risk);
  if (!f.renewalRisk.length && /renewal/.test(t)) f.renewalRisk.push('Low', 'Medium', 'High');

  if (/japan|\bjp\b/.test(t)) f.regions.push('JP');
  if (/north america|\bna\b|\bus\b|canada/.test(t)) f.regions.push('NA');
  if (/emea|europe|\buk\b/.test(t)) f.regions.push('EMEA');
  if (/apac|australia|asia/.test(t)) f.regions.push('APAC');

  if (/primary contact/.test(t)) f.primaryOnly = true;
  return f;
}

/** Filter chips, in the wireframe's wording. The two required ones always come last. */
export function chipsFor(f: TargetFilters): { label: string; required?: boolean }[] {
  const chips: { label: string; required?: boolean }[] = [];
  if (f.accountTypes.length) chips.push({ label: `Account type ${f.accountTypes.length > 1 ? 'in' : '='} ${f.accountTypes.join(', ')}` });
  if (f.regions.length) chips.push({ label: `Region ${f.regions.length > 1 ? 'in' : '='} ${f.regions.join(', ')}` });
  for (const p of f.usesProducts) chips.push({ label: `${productName(p)} active = true` });
  for (const p of f.notUsingProducts) chips.push({ label: `${productName(p)} active = false` });
  if (f.activeWithinDays !== null) chips.push({ label: `Streaming last active ≤ ${f.activeWithinDays} days` });
  if (f.notContactedWithinDays !== null) chips.push({ label: `Last contacted > ${f.notContactedWithinDays} days` });
  if (f.topRevenueRank !== null) chips.push({ label: `Revenue rank ≤ ${f.topRevenueRank}` });
  if (f.renewalRisk.length) chips.push({ label: `Open renewal, risk ${f.renewalRisk.join(' / ')}` });
  if (f.primaryOnly) chips.push({ label: 'Primary contact = true' });
  chips.push({ label: 'Consent = opted in (required)', required: true });
  chips.push({ label: 'Country present (required)', required: true });
  return chips;
}
