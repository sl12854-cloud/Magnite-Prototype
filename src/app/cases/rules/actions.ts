"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { NEEDS_REVIEW, UNROUTED, isQueue } from "@/lib/router/queues";
import { isRuleKind, isRuleMode, normaliseRuleValue, ruleHistory, type History } from "@/lib/router/ruleMatch";
import { pastCases } from "@/lib/router/routingRules";

/**
 * Server side of the rules canvas (/cases/rules). Every action is one small
 * write; the canvas updates optimistically and reconciles with what comes back.
 */

const BY = "J. Belson"; // the A1 persona

export type BoardRule = {
  id: string;
  kind: string;
  value: string;
  queue: string;
  mode: string;
  origin: string;
  evidence: number;
  active: boolean;
};

const pick = (r: { id: string; kind: string; value: string; queue: string; mode: string; origin: string; evidence: number; active: boolean }): BoardRule => ({
  id: r.id, kind: r.kind, value: r.value, queue: r.queue, mode: r.mode, origin: r.origin, evidence: r.evidence, active: r.active,
});

function touched() {
  revalidatePath("/cases/rules");
  revalidatePath("/cases");
}

/**
 * Save a rule. One rule per (kind, value): saving a domain that already has a
 * rule moves that rule instead of making a second.
 */
export async function createRule(input: { kind: string; value: string; queue: string; mode?: string; origin?: string; evidence?: number }): Promise<BoardRule> {
  if (!isRuleKind(input.kind)) throw new Error(`unknown rule kind: ${input.kind}`);
  if (!isQueue(input.queue) || input.queue === UNROUTED) throw new Error(`not a routable queue: ${input.queue}`);
  const value = normaliseRuleValue(input.kind, input.value);
  if (!value) throw new Error("a rule needs a value");
  const mode = input.mode && isRuleMode(input.mode) ? input.mode : "always";
  if (mode === "boost" && input.queue === NEEDS_REVIEW) throw new Error("a boost rule needs a team to vouch for");
  const origin = input.origin === "suggested" ? "suggested" : "manual";
  const row = await prisma.routingRule.upsert({
    where: { kind_value: { kind: input.kind, value } },
    update: { queue: input.queue, mode, active: true, origin, evidence: input.evidence ?? 0, createdBy: BY },
    create: { kind: input.kind, value, queue: input.queue, mode, origin, evidence: input.evidence ?? 0, createdBy: BY },
  });
  touched();
  return pick(row);
}

/** Wire a rule to a different queue. */
export async function moveRule(id: string, queue: string): Promise<BoardRule> {
  if (!isQueue(queue) || queue === UNROUTED) throw new Error(`not a routable queue: ${queue}`);
  const row = await prisma.routingRule.update({ where: { id }, data: { queue, active: true } });
  touched();
  return pick(row);
}

/** Switch a rule between deciding alone and vouching for the scorer. */
export async function setRuleMode(id: string, mode: string): Promise<BoardRule> {
  if (!isRuleMode(mode)) throw new Error(`unknown rule mode: ${mode}`);
  const row = await prisma.routingRule.update({ where: { id }, data: { mode } });
  touched();
  return pick(row);
}

/** Click a rule's ×. */
export async function removeRule(id: string): Promise<void> {
  await prisma.routingRule.delete({ where: { id } }).catch(() => undefined); // already gone is fine
  touched();
}

/** How many past cases this rule would match, and where they actually went. */
export async function historyFor(kind: string, value: string): Promise<History> {
  const v = normaliseRuleValue(kind, value);
  if (!isRuleKind(kind) || !v) return { total: 0, byQueue: {}, top: null };
  const past = await pastCases();
  return ruleHistory({ kind, value: v }, past.map((c) => ({ fromEmail: c.fromEmail, subject: c.subject, body: c.description, queue: c.queue })));
}

/**
 * The six demo emails from prisma/seed/fixtures.ts, back in support@ so the
 * route step has something to act on. Touches only those six rows, so it is
 * safe against the shared database.
 */
const DEMO_INBOX = ["C-10232", "C-10233", "C-10234", "C-10235", "C-10236", "C-10237"];

export async function resetDemoInbox(): Promise<void> {
  await prisma.case.updateMany({
    where: { caseNumber: { in: DEMO_INBOX } },
    data: {
      queue: UNROUTED, status: "New", confidence: null, intent: null, routingMode: null, initialQueue: null,
      routingReason: null, ownerName: null, assignedAt: null, routedAt: null,
      senderMatch: null, senderProducts: null, senderOwner: null,
    },
  });
  touched();
  revalidatePath("/routing-performance");
}
