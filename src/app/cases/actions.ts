"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { classifyCase } from "@/lib/router/classify";
import { NEEDS_REVIEW, UNROUTED } from "@/lib/router/queues";
import { findSender, describeSender } from "@/lib/directory";
import { matchRoutingRule } from "@/lib/router/routingRules";

/**
 * "Route inbox with AI" / "Route with rules only" on A1. Routes every case
 * still sitting in support@ through the same classifier the ingest path uses.
 * With no model wired in (MAG-9), both buttons end up on the keyword rules,
 * and routingMode records which one actually ran. Reseeding puts the six
 * demo emails back in the inbox.
 */
export async function routeInbox(formData: FormData) {
  const wanted = formData.get("mode") === "rules" ? "rules" : "ai";
  const waiting = await prisma.case.findMany({
    where: { queue: UNROUTED },
    include: { account: { select: { name: true } } },
  });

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
    if (rule) {
      await prisma.case.update({
        where: { id: c.id },
        data: {
          ...senderFields,
          queue: rule.queue,
          initialQueue: rule.queue,
          confidence: null,
          routingMode: "rule",
          routingReason: `${rule.reason} ${describeSender(match)}`,
          status: "New",
          routedAt: now,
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
    await prisma.case.update({
      where: { id: c.id },
      data: {
        ...senderFields,
        queue: r.queue,
        initialQueue: r.queue,
        confidence: r.confidence,
        intent: r.intent,
        routingMode: wanted === "rules" ? "keyword" : r.mode === "ai" ? "ai" : "keyword",
        routingReason: `${r.reason} ${describeSender(match)}`,
        status: r.queue === NEEDS_REVIEW ? "Needs review" : "New",
        routedAt: now,
      },
    });
  }

  revalidatePath("/cases");
  revalidatePath("/routing-performance");
}
