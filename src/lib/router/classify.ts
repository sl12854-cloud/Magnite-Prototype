import {
  DEFAULT_THRESHOLD,
  NEEDS_REVIEW,
  ROUTABLE_QUEUES,
  isQueue,
  thresholdFor,
  type Queue,
} from "./queues";
import { classifyWithRules } from "./rules";
import { departmentModel } from "./model";
import { TEAM_BY_QUEUE, queueDefinitions } from "./teams";

export type ClassifyInput = {
  subject: string;
  body?: string | null;
  fromEmail: string;
  accountName?: string | null;
  /**
   * What the directory knows about the sender (Q1). Jared's point was that the
   * email text alone is often not enough: the same vague sentence from a known
   * SpringServe user and from an unidentified address are not the same case.
   */
  sender?: {
    matched: boolean;
    description: string;
    products: string[];
    accountName: string | null;
  };
};

export type ClassifyResult = {
  /** Where the case should actually go, after the threshold is applied. */
  queue: Queue;
  /** Where the model or rules wanted it to go, before the threshold. */
  predictedQueue: Queue;
  confidence: number;
  intent: string | null;
  reason: string;
  /** "ai" when the model answered, "rules" when we fell back. */
  mode: "ai" | "rules";
};

/**
 * Anything that can answer a routing question. MAG-9 owns the real adapter;
 * this is the shape the case router needs from it, so the two can be built in
 * parallel and wired together without either side changing.
 */
export interface RoutingModel {
  route(input: ClassifyInput, queues: readonly string[]): Promise<{
    queue: string;
    confidence: number;
    intent?: string | null;
    reason?: string | null;
  }>;
}

/**
 * Process-wide model. Defaults to the department model (model.ts), trained
 * on the role profiles in departments.ts. MAG-9 can swap in an LLM adapter
 * with setRoutingModel(); null means rules only.
 */
let model: RoutingModel | null = departmentModel();
export function setRoutingModel(m: RoutingModel | null) {
  model = m;
}

/**
 * Route one case.
 *
 * Order is: ask the model, fall back to rules if it is absent, errors, times
 * out or answers with a queue that does not exist. Then apply the threshold.
 * The threshold is applied to the *predicted* queue's bar, so a per-queue
 * threshold (MAG-21) changes behaviour here and nowhere else.
 */
export async function classifyCase(
  input: ClassifyInput,
  opts: { threshold?: number; timeoutMs?: number } = {},
): Promise<ClassifyResult> {
  const globalThreshold = opts.threshold ?? DEFAULT_THRESHOLD;
  const rules = classifyWithRules(input);

  let predictedQueue: Queue = rules.queue;
  let confidence = rules.confidence;
  let intent: string | null = null;
  let reason = rules.reason;
  let mode: "ai" | "rules" = "rules";

  if (model) {
    try {
      const answer = await withTimeout(
        // The model is handed the team descriptions, not just the queue names
        // (Q2): the wording in teams.ts is the routing logic.
        model.route({ ...input, queueDefinitions: queueDefinitions() } as ClassifyInput, ROUTABLE_QUEUES),
        opts.timeoutMs ?? 8000,
      );
      if (isQueue(answer.queue) && answer.queue !== NEEDS_REVIEW) {
        predictedQueue = answer.queue;
        confidence = clampConfidence(answer.confidence);
        intent = answer.intent ?? null;
        reason = answer.reason ?? `Model routed to ${answer.queue}.`;
        mode = "ai";
      } else if (answer.queue === NEEDS_REVIEW) {
        reason = `${answer.reason ?? "Model could not place this email."} Used rules instead. ${rules.reason}`;
      } else {
        reason = `Model returned an unknown queue (${answer.queue}); used rules instead. ${rules.reason}`;
      }
    } catch (err) {
      reason = `Model unavailable (${(err as Error).message}); used rules instead. ${rules.reason}`;
    }
  }

  // Q1: the sender's products are corroboration the email text cannot give.
  // A SpringServe user writing vaguely about errors is probably a SpringServe
  // case; the same words from nobody we know are not.
  if (input.sender?.matched && input.sender.products.length > 0) {
    const team = TEAM_BY_QUEUE.get(predictedQueue);
    const onThisProduct = team?.products.some((p) => input.sender!.products.includes(p));
    if (onThisProduct) {
      confidence = Math.min(97, confidence + 8);
      reason += ` Sender's account uses ${input.sender.products.join(", ")}, which matches ${predictedQueue}.`;
    }
  }

  // An unidentified sender can never be auto-routed, however well the words
  // scored. This is the second use case on the demo slide.
  if (input.sender && !input.sender.matched) {
    confidence = Math.min(confidence, 55);
    reason += " Sender could not be identified in Salesforce or the platform directory, so this needs a human.";
  }

  const bar = thresholdFor(predictedQueue, globalThreshold);
  const belowBar = confidence < bar;

  return {
    queue: belowBar ? NEEDS_REVIEW : predictedQueue,
    predictedQueue,
    confidence,
    intent,
    reason: belowBar
      ? `${reason} Confidence ${confidence} is below the ${bar}% threshold for ${predictedQueue}, so this went to Needs review.`
      : reason,
    mode,
  };
}

function clampConfidence(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, Math.round(n)));
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms)),
  ]);
}
