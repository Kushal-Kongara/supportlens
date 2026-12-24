import "server-only";
import type { GeminiClient } from "@/lib/ai/gemini";
import { buildReport, type BenchmarkReport, type CaseOutcome } from "@/lib/benchmark/metrics";
import { loadConversations } from "@/lib/conversations";
import { evaluateConversation } from "@/lib/evaluation/evaluate";
import { loadGoldenDataset, validateGoldenDataset } from "@/lib/golden";
import { resolveProvider } from "@/lib/llm/provider";
import { LlmError, type LlmProvider } from "@/lib/llm/types";
import { loadPolicies } from "@/lib/policies";
import type { Conversation } from "@/lib/schemas/conversation";
import type { GoldenDataset } from "@/lib/schemas/golden";

/** Errors that would make every remaining case fail the same way: stop the run. */
const FATAL_CODES = new Set<LlmError["code"]>(["missing_credentials", "auth_failed", "model_unavailable"]);

export interface RunBenchmarkOptions {
  /** The model provider. Defaults to LLM_PROVIDER from the environment (live; Gemini is billed). */
  provider?: LlmProvider;
  /** Shorthand for a Gemini provider using this client (tests). */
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

  // Build the provider once, before any case: missing configuration fails here.
  const provider = resolveProvider(options);
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const startedAt = new Date().toISOString();
  const outcomes: CaseOutcome[] = [];

  for (const [index, golden] of cases.entries()) {
    try {
      const result = await evaluateConversation(byId.get(golden.conversationId), { provider });
      outcomes.push({ golden, result });
      options.onCase?.(golden.id, "ok", index, cases.length);
    } catch (error) {
      if (error instanceof LlmError && FATAL_CODES.has(error.code)) throw error;
      const message = error instanceof LlmError ? `${error.code}: ${error.message}` : String(error);
      outcomes.push({ golden, error: message });
      options.onCase?.(golden.id, "error", index, cases.length);
    }
  }

  return buildReport(dataset, outcomes, { startedAt, finishedAt: new Date().toISOString() });
}
