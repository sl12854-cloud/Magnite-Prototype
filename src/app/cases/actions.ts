"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { classifyCase } from "@/lib/router/classify";
import { dispatch } from "@/lib/router/assign";
import { accountContextFor, currentWorkload } from "@/lib/router/dispatch";
import { NEEDS_REVIEW, UNROUTED } from "@/lib/router/queues";

/**
 * "Route inbox with AI" / "Route with rules only" on A1. Routes every case
 * still sitting in support@ through the same classifier the ingest path uses,
 * then gives it a priority and an owner on the chosen team (src/lib/router/assign.ts).
 * With no model wired in (MAG-9), both buttons end up on the keyword rules,
 * and routingMode records which one actually ran. Reseeding puts the six
 * demo emails back in the inbox.
 */
export async function routeInbox(formData: FormData) {
  const wanted = formData.get("mode") === "rules" ? "rules" : "ai";
  const waiting = await prisma.case.findMany({
    where: { queue: UNROUTED },
    include: { account: { select: { name: true } } },
    orderBy: { receivedAt: "asc" }, // oldest first, so earlier emails get first pick of owners
  });
  const workload = await currentWorkload();

  for (const c of waiting) {
    const r = await classifyCase({
      subject: c.subject,
      body: c.description,
      fromEmail: c.fromEmail,
      accountName: c.account?.name,
    });
    const ctx = await accountContextFor(c.fromEmail);
    const d = dispatch({ queue: r.queue, reason: r.reason }, { subject: c.subject, body: c.description }, ctx.account, workload);
    if (d.owner) workload[d.owner] = (workload[d.owner] ?? 0) + 1; // the next case sees this one

    const now = new Date();
    await prisma.case.update({
      where: { id: c.id },
      data: {
        queue: r.queue,
        initialQueue: r.queue,
        confidence: r.confidence,
        intent: r.intent,
        routingMode: wanted === "rules" ? "rules" : r.mode,
        routingReason: d.reason,
        status: r.queue === NEEDS_REVIEW ? "Needs review" : d.owner ? "Assigned" : "New",
        ownerName: d.owner,
        assignedAt: d.owner ? now : null,
        routedAt: now,
        accountId: c.accountId ?? ctx.accountId,
        contactId: c.contactId ?? ctx.contactId,
      },
    });
  }

  revalidatePath("/cases");
  revalidatePath("/routing-performance");
}
