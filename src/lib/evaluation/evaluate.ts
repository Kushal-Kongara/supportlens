import "server-only";

import { z } from "zod";
import type { GeminiClient } from "@/lib/ai/gemini";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { buildEvaluationPrompt, PROMPT_VERSION } from "@/lib/evaluation/prompt";
import { attachPolicySeverity, calculateOverallScore, determineVerdict } from "@/lib/evaluation/scoring";
import { resolveProvider } from "@/lib/llm/provider";
import { generateStructuredWith } from "@/lib/llm/structured";
import type { LlmProvider } from "@/lib/llm/types";
import { loadPolicies } from "@/lib/policies";
import { ConversationSchema } from "@/lib/schemas/conversation";
import {
  buildJudgeResponseSchema,
  EvaluationResultSchema,
  type CriterionScores,
  type EvaluationResult,
} from "@/lib/schemas/evaluation";

/**
 * Cap on judge output per request (bounds cost). Typical replies are 300–600
 * tokens; a reply cut off at the cap fails JSON validation instead of being used.
 */
export const JUDGE_MAX_OUTPUT_TOKENS = 2048;

export interface EvaluateOptions {
  /** The model provider. Defaults to the one configured by LLM_PROVIDER (Gemini). */
  provider?: LlmProvider;
  /** Shorthand for a Gemini provider using this client (tests). */
  client?: GeminiClient;
  /** Per-request deadline; defaults to the provider's own default. */
  timeoutMs?: number;
}

/**
 * Evaluate one conversation with an LLM judge, then apply the deterministic
 * business rules: severity from the policy knowledge base, weighted overall score,
 * and verdict (critical violations always fail).
 *
 * Policies always come from the bundled knowledge base and cannot be supplied by
 * the caller, so severity enforcement cannot be bypassed through this entry point.
 *
 * Throws:
 * - Error if `input` is not a valid conversation (before any API call)
 * - LlmError for provider failures, or "invalid_response" if the judge's output
 *   is malformed or references unknown policies or messages.
 */
export async function evaluateConversation(
  input: unknown,
  options: EvaluateOptions = {},
): Promise<EvaluationResult> {
  const parsed = ConversationSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(`Invalid conversation:\n${z.prettifyError(parsed.error)}`);
  }
  const conversation = parsed.data;
  const policies = loadPolicies();

  const { systemInstruction, prompt } = buildEvaluationPrompt(conversation, policies, CRITERIA);
  const responseSchema = buildJudgeResponseSchema(
    policies.map((p) => p.id),
    conversation.messages.map((m) => m.id),
  );

  const provider = resolveProvider(options);
  const response = await generateStructuredWith(
    provider,
    { systemInstruction, prompt, timeoutMs: options.timeoutMs, maxOutputTokens: JUDGE_MAX_OUTPUT_TOKENS },
    responseSchema,
  );
  const judged = response.data;

  const scores: CriterionScores = {
    empathy: judged.criteria.empathy.score,
    communication: judged.criteria.communication.score,
    policyAdherence: judged.criteria.policyAdherence.score,
    problemResolution: judged.criteria.problemResolution.score,
  };
  const rationales = {
    empathy: judged.criteria.empathy.rationale,
    communication: judged.criteria.communication.rationale,
    policyAdherence: judged.criteria.policyAdherence.rationale,
    problemResolution: judged.criteria.problemResolution.rationale,
  };

  // Deterministic rules (Step 3). Severity comes only from the knowledge base.
  const violations = attachPolicySeverity(judged.findings, policies);
  const overallScore = calculateOverallScore(scores);
  const verdict = determineVerdict(overallScore, violations);

  return EvaluationResultSchema.parse({
    conversationId: conversation.id,
    scores,
    rationales,
    overallScore,
    verdict,
    violations,
    summary: judged.summary,
    coaching: judged.coaching,
    metadata: {
      promptVersion: PROMPT_VERSION,
      provider: response.provider,
      requestedModel: response.requestedModel,
      responseModel: response.responseModel,
      latencyMs: response.latencyMs,
      finishReason: response.finishReason,
      usage: response.usage,
    },
  });
}
