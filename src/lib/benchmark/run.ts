import "server-only";
import { createGeminiClient, GeminiError, type GeminiClient } from "@/lib/ai/gemini";
import { buildReport, type BenchmarkReport, type CaseOutcome } from "@/lib/benchmark/metrics";
import { loadConversations } from "@/lib/conversations";
import { evaluateConversation } from "@/lib/evaluation/evaluate";
import { loadGoldenDataset, validateGoldenDataset } from "@/lib/golden";
import { loadPolicies } from "@/lib/policies";
import type { Conversation } from "@/lib/schemas/conversation";
import type { GoldenDataset } from "@/lib/schemas/golden";

/** Errors that would make every remaining case fail the same way: stop the run. */
const FATAL_CODES = new Set<GeminiError["code"]>(["missing_credentials", "auth_failed", "model_unavailable"]);

export interface RunBenchmarkOptions {
  /** Defaults to a client built from the environment (live, billed). */
  client?: GeminiClient;
  /** Only these golden case IDs; default all. */
  caseIds?: readonly string[];
  /** Called after each case, for progress output. */
  onCase?: (caseId: string, outcome: "ok" | "error", index: number, total: number) => void;
  /** Test seams. */
  dataset?: GoldenDataset;
  conversations?: readonly Conversation[];
}

/**
 * Evaluate golden cases one at a time with the real evaluation engine and score
 * them. Sequential on purpose: predictable cost and no rate-limit bursts. No retries.
 */
export async function runBenchmark(options: RunBenchmarkOptions = {}): Promise<BenchmarkReport> {
  const dataset = options.dataset ?? loadGoldenDataset();
  const conversations = options.conversations ?? loadConversations();

  const problems = validateGoldenDataset(dataset, conversations, loadPolicies());
  if (problems.length > 0) {
    throw new Error(`Golden dataset is invalid or stale; fix it before benchmarking:\n- ${problems.join("\n- ")}`);
  }

  let cases = dataset.cases;
  if (options.caseIds) {
    const unknown = options.caseIds.filter((id) => !dataset.cases.some((c) => c.id === id));
    if (unknown.length > 0) throw new Error(`Unknown golden case IDs: ${unknown.join(", ")}`);
    cases = dataset.cases.filter((c) => options.caseIds!.includes(c.id));
  }

  // Build the client once, before any case: missing credentials fail here.
  const client = options.client ?? createGeminiClient();
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const startedAt = new Date().toISOString();
  const outcomes: CaseOutcome[] = [];

  for (const [index, golden] of cases.entries()) {
    try {
      const result = await evaluateConversation(byId.get(golden.conversationId), { client });
      outcomes.push({ golden, result });
      options.onCase?.(golden.id, "ok", index, cases.length);
    } catch (error) {
      if (error instanceof GeminiError && FATAL_CODES.has(error.code)) throw error;
      const message = error instanceof GeminiError ? `${error.code}: ${error.message}` : String(error);
      outcomes.push({ golden, error: message });
      options.onCase?.(golden.id, "error", index, cases.length);
    }
  }

  return buildReport(dataset, outcomes, { startedAt, finishedAt: new Date().toISOString() });
}
