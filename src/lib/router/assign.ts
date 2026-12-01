import { NEEDS_REVIEW, UNROUTED, type Queue } from "./queues";

/**
 * Step two of routing: once a case has a queue, decide how urgent it is and
 * which person on that team owns it. Pure functions; src/lib/router/dispatch.ts
 * loads the account and workload from the database and calls these.
 *
 *   1. queue      classify.ts (model, else keyword rules, then the threshold)
 *   2. priority   priorityFor() below: what the email says + who the client is
 *   3. owner      pickOwner() below: account owner on the team, else least busy
 *   4. reason     every step writes one line, stored in Case.routingReason
 */

/** Who works each queue. First name listed is the team lead. */
/** Queues a person works; the inbox and Needs review are not team queues. */
export type TeamQueue = Exclude<Queue, "support@ inbox (unrouted)" | "Needs review">;

export const TEAMS: Record<TeamQueue, string[]> = {
  "CTV Tech Ops": ["A. Nguyen", "K. Tanaka"],
  "SpringServe Support": ["D. Park", "K. Tanaka"],
  "DV+ Support": ["T. Lee", "A. Nguyen"],
  "Salesforce Ops": ["J. Belson"],
  "Billing & Finance": ["M. Okafor"],
  "Legal & Contracts": ["S. Ruiz"],
  "Client Services": ["T. Lee", "M. Okafor"],
};

export const PREMIUM_RANK = 40;

export type Priority = "Urgent" | "High" | "Normal";

/** What routing knows about the sender's account. Null when the sender is not a known contact. */
export type AccountContext = {
  name: string;
  type: string;
  ownerName: string;
  revenueRank: number | null;
  contractInTermination: boolean;
  renewalAtRisk: boolean; // open renewal opportunity at Medium or High risk
} | null;

/** Words that mean money or delivery has stopped for the client right now. */
const OUTAGE = [
  /\b(down|outage|offline)\b/i,
  /\bnot (serving|delivering|filling|showing)\b/i,
  /\bno (ads|fill|impressions|revenue)\b/i,
  /\bzero (fill|impressions|revenue)\b/i,
  /\bdropped to \d+%/i,
  /\bstopped (serving|delivering|working)\b/i,
  /\b(deal|campaign|line item)s? [\w ]{0,20}\b(paused|stopped)\b/i,
  /\b(401|403|5\d\d)s?\b/, // "401", "500s"
  /\burgent\b|\basap\b/i,
];

export function priorityFor(text: { subject: string; body?: string | null }, account: AccountContext): { priority: Priority; why: string } {
  const all = `${text.subject}\n${text.body ?? ""}`;
  const outage = OUTAGE.find((re) => re.test(all));
  const premium = account?.revenueRank != null && account.revenueRank <= PREMIUM_RANK;
  const atRisk = Boolean(account?.renewalAtRisk || account?.contractInTermination);

  if (outage && (premium || atRisk)) {
    return { priority: "Urgent", why: `Urgent: the email reports a live delivery or access problem and ${account!.name} is ${premium ? `a top-${PREMIUM_RANK} account (#${account!.revenueRank})` : "at renewal risk"}.` };
  }
  if (outage) return { priority: "High", why: "High: the email reports a live delivery or access problem." };
  if (premium) return { priority: "High", why: `High: ${account!.name} is a top-${PREMIUM_RANK} account by revenue (#${account!.revenueRank}).` };
  if (atRisk) return { priority: "High", why: `High: ${account!.name} ${account!.contractInTermination ? "has a contract in termination" : "has a renewal at risk"}.` };
  return { priority: "Normal", why: "Normal: no outage words and no revenue or renewal flags on the account." };
}

/** Open cases per person, used to spread work. */
export type Workload = Record<string, number>;

/**
 * Pick the owner inside the routed team.
 *  - Needs review and the inbox have no owner: a human triages them first.
 *  - The client's account owner gets it when they work this queue (they know the client).
 *  - Otherwise the team member with the fewest open cases; ties go to roster order.
 */
export function pickOwner(queue: Queue, account: AccountContext, workload: Workload): { owner: string | null; why: string } {
  if (queue === NEEDS_REVIEW || queue === UNROUTED) {
    return { owner: null, why: "Owner: none yet. Needs review is triaged by a person, who assigns it when they move it." };
  }
  const team = TEAMS[queue as TeamQueue];
  if (account && team.includes(account.ownerName)) {
    return { owner: account.ownerName, why: `Owner: ${account.ownerName}, the account owner for ${account.name}, works ${queue}.` };
  }
  let best = team[0];
  for (const person of team) if ((workload[person] ?? 0) < (workload[best] ?? 0)) best = person;
  const load = team.map((p) => `${p} ${workload[p] ?? 0}`).join(", ");
  const lead = account ? `${account.name}'s account owner (${account.ownerName}) is not on ${queue}, so ` : "";
  return { owner: best, why: `Owner: ${best}. ${lead}${team.length > 1 ? `least open cases on the team (${load}).` : `only person on ${queue}.`}` };
}

export type Dispatch = { queue: Queue; owner: string | null; priority: Priority; reason: string };

/**
 * Combine the queue decision with priority and owner. `queueReason` is the line
 * classify.ts wrote; the result reason has one line per step for the A1 row.
 */
export function dispatch(
  routed: { queue: Queue; reason: string },
  text: { subject: string; body?: string | null },
  account: AccountContext,
  workload: Workload,
): Dispatch {
  const p = priorityFor(text, account);
  const o = pickOwner(routed.queue, account, workload);
  const who = account ? `Sender: ${account.name} (${account.type}${account.revenueRank != null ? `, revenue #${account.revenueRank}` : ""}).` : "Sender: not a known contact, so no account context.";
  return {
    queue: routed.queue,
    owner: o.owner,
    priority: p.priority,
    reason: [`Queue: ${routed.reason}`, who, p.why, o.why].join("\n"),
  };
}
