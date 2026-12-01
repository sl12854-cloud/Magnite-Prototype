"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { classifyCase } from "@/lib/router/classify";
import { dispatch } from "@/lib/router/assign";
import { accountContextFor, currentWorkload } from "@/lib/router/dispatch";
import { NEEDS_REVIEW, UNROUTED, isQueue } from "@/lib/router/queues";
import { findSender, describeSender } from "@/lib/directory";
import { matchRoutingRule } from "@/lib/router/routingRules";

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
    const now = new Date();

    // Q1: identify the sender against the merged directory before deciding
    // anything. This is Jared's point — the same words from a known
    // SpringServe user and from an unidentified address are not the same case.
    const match = await findSender(c.fromEmail);
    const products = match.kind === "domain" ? match.products : match.person?.products ?? [];
    const accountName = match.kind === "domain" ? match.accountName : match.person?.accountName ?? c.account?.name ?? null;
    const accountOwner = match.kind === "domain" ? match.accountOwner : match.person?.accountOwner ?? null;
    const senderFields = {
      senderMatch: match.kind,
      senderProducts: products.length ? products.join(", ") : null,
      senderOwner: accountOwner,
    };

    // Q3: an explicit routing rule skips the model entirely and is recorded
    // as rule-routed, with no confidence score it did not earn.
    const rule = await matchRoutingRule({ fromEmail: c.fromEmail, subject: c.subject, body: c.description });
    // Step two (assign.ts) runs on both paths: once the queue is known, give the
    // case a priority and an owner on that team.
    const ctx = await accountContextFor(c.fromEmail);
    if (rule) {
      const d = dispatch({ queue: isQueue(rule.queue) ? rule.queue : NEEDS_REVIEW, reason: `${rule.reason} ${describeSender(match)}` }, { subject: c.subject, body: c.description }, ctx.account, workload);
      if (d.owner) workload[d.owner] = (workload[d.owner] ?? 0) + 1;
      await prisma.case.update({
        where: { id: c.id },
        data: {
          ...senderFields,
          queue: rule.queue,
          initialQueue: rule.queue,
          confidence: null,
          routingMode: "rule",
          routingReason: d.reason,
          status: d.owner ? "Assigned" : "New",
          ownerName: d.owner,
          assignedAt: d.owner ? now : null,
          routedAt: now,
          accountId: c.accountId ?? ctx.accountId,
          contactId: c.contactId ?? ctx.contactId,
        },
      });
      continue;
    }

    const r = await classifyCase({
      subject: c.subject,
      body: c.description,
      fromEmail: c.fromEmail,
      accountName,
      sender: {
        matched: match.kind !== "unknown",
        description: describeSender(match),
        products,
        accountName,
      },
    });
    const d = dispatch({ queue: r.queue, reason: `${r.reason} ${describeSender(match)}` }, { subject: c.subject, body: c.description }, ctx.account, workload);
    if (d.owner) workload[d.owner] = (workload[d.owner] ?? 0) + 1; // the next case sees this one

    await prisma.case.update({
      where: { id: c.id },
      data: {
        ...senderFields,
        queue: r.queue,
        initialQueue: r.queue,
        confidence: r.confidence,
        intent: r.intent,
        routingMode: wanted === "rules" ? "keyword" : r.mode === "ai" ? "ai" : "keyword",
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
