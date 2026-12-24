import "server-only";

import { z } from "zod";
import { generateStructured, type GeminiClient } from "@/lib/ai/gemini";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { buildEvaluationPrompt, PROMPT_VERSION } from "@/lib/evaluation/prompt";
import { attachPolicySeverity, calculateOverallScore, determineVerdict } from "@/lib/evaluation/scoring";
import { loadPolicies } from "@/lib/policies";
import { ConversationSchema } from "@/lib/schemas/conversation";
import {
  buildJudgeResponseSchema,
  EvaluationResultSchema,
  type CriterionScores,
  type EvaluationResult,
} from "@/lib/schemas/evaluation";

/** Evaluation prompts are larger than smoke tests; allow more time by default. */
export const DEFAULT_EVALUATION_TIMEOUT_MS = 60_000;

export interface EvaluateOptions {
  /** Inject a Gemini client (tests, custom config). Defaults to one built from env. */
  client?: GeminiClient;
  timeoutMs?: number;
}

/**
 * Evaluate one conversation with Gemini as the judge, then apply the deterministic
 * business rules: severity from the policy knowledge base, weighted overall score,
 * and verdict (critical violations always fail).
 *
 * Policies always come from the bundled knowledge base and cannot be supplied by
 * the caller, so severity enforcement cannot be bypassed through this entry point.
 *
 * Throws:
 * - Error if `input` is not a valid conversation (before any API call)
 * - GeminiError for provider failures, or "invalid_response" if the judge's output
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

  const response = await generateStructured(prompt, responseSchema, {
    client: options.client,
    systemInstruction,
    timeoutMs: options.timeoutMs ?? DEFAULT_EVALUATION_TIMEOUT_MS,
  });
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
      requestedModel: response.requestedModel,
      responseModel: response.responseModel,
      latencyMs: response.latencyMs,
      finishReason: response.finishReason,
      usage: response.usage,
    },
  });
}
