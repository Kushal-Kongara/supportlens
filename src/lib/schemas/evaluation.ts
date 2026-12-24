import { z } from "zod";
import { PolicyIdSchema, SeveritySchema } from "@/lib/schemas/policy";

/** The four rubric criteria. Adding one here forces every score object to include it. */
export const CriterionIdSchema = z.enum(["empathy", "communication", "policyAdherence", "problemResolution"]);

/** A single criterion score: whole number from 0 to 100. */
export const ScoreSchema = z.number().int().min(0).max(100);

/** One score per criterion. z.record over an enum requires every key and rejects extras. */
export const CriterionScoresSchema = z.record(CriterionIdSchema, ScoreSchema);

/** Explicit guidance for one score range of a criterion, e.g. 90–100 = "Excellent". */
export const ScoreBandSchema = z
  .object({
    min: ScoreSchema,
    max: ScoreSchema,
    label: z.string().trim().min(1),
    guidance: z.string().trim().min(1),
  })
  .refine((band) => band.min <= band.max, { message: "Band min must be <= max" });

export const CriterionSchema = z
  .object({
    id: CriterionIdSchema,
    name: z.string().trim().min(1),
    /** Whole-number percentage of the overall score. */
    weight: z.number().int().min(1).max(100),
    description: z.string().trim().min(1),
    /** Ordered from highest band to lowest; must cover 0–100 with no gaps or overlaps. */
    bands: z.array(ScoreBandSchema).min(1),
  })
  .superRefine((criterion, ctx) => {
    let expectedMax = 100;
    for (const band of criterion.bands) {
      if (band.max !== expectedMax) {
        ctx.addIssue({
          code: "custom",
          message: `Bands must be contiguous: expected a band ending at ${expectedMax}, got ${band.min}–${band.max}`,
          path: ["bands"],
        });
        return;
      }
      expectedMax = band.min - 1;
    }
    if (expectedMax !== -1) {
      ctx.addIssue({ code: "custom", message: "Bands must cover scores down to 0", path: ["bands"] });
    }
  });

/** The full rubric: each criterion exactly once, weights summing to 100. */
export const CriteriaSchema = z.array(CriterionSchema).superRefine((criteria, ctx) => {
  const ids = criteria.map((c) => c.id);
  for (const id of CriterionIdSchema.options) {
    const count = ids.filter((x) => x === id).length;
    if (count !== 1) {
      ctx.addIssue({ code: "custom", message: `Criterion "${id}" must appear exactly once (found ${count})` });
    }
  }
  const total = criteria.reduce((sum, c) => sum + c.weight, 0);
  if (total !== 100) {
    ctx.addIssue({ code: "custom", message: `Criterion weights must sum to 100 (got ${total})` });
  }
});

export const VerdictSchema = z.enum(["pass", "needs_improvement", "fail"]);

/**
 * What an evaluator reports: which policy was breached and where. It deliberately
 * has no severity; unknown keys (including any severity a model adds) are stripped.
 */
export const PolicyFindingSchema = z.object({
  policyId: PolicyIdSchema,
  /** IDs of the messages that show the violation. */
  messageIds: z.array(z.string().trim().min(1)).min(1),
  explanation: z.string().trim().min(1),
});

/**
 * A finding with severity attached from the policy knowledge base.
 * Build these with attachPolicySeverity(); never set severity by hand.
 */
export const PolicyViolationSchema = PolicyFindingSchema.extend({
  severity: SeveritySchema,
});

const NonEmptyText = z.string().trim().min(1);
const CoachingSchema = z.array(NonEmptyText).min(1).max(5);
const TokenCountSchema = z.number().int().min(0).nullable();

/** How an evaluation was produced: needed to reproduce, audit and benchmark it. */
/** Model providers the evaluator can use. Browser-safe: no provider code here. */
export const LlmProviderIdSchema = z.enum(["gemini", "ollama"]);

export const EvaluationMetadataSchema = z.object({
  promptVersion: NonEmptyText,
  provider: LlmProviderIdSchema,
  requestedModel: NonEmptyText,
  responseModel: NonEmptyText.nullable(),
  latencyMs: z.number().int().min(0),
  finishReason: z.string().nullable(),
  usage: z.object({
    inputTokens: TokenCountSchema,
    outputTokens: TokenCountSchema,
    thinkingTokens: TokenCountSchema,
    totalTokens: TokenCountSchema,
  }),
});

export const EvaluationResultSchema = z.object({
  conversationId: NonEmptyText,
  scores: CriterionScoresSchema,
  /** One short justification per criterion, for coaching and auditing. */
  rationales: z.record(CriterionIdSchema, NonEmptyText),
  /** Weighted score, 0–100, up to two decimal places. */
  overallScore: z.number().min(0).max(100),
  verdict: VerdictSchema,
  /**
   * One entry per FINDING, not per policy. The same policy can appear several
   * times when it was breached in different ways or messages (e.g. 4 findings
   * across 2 policies). For "which policies were violated", dedupe by policyId.
   * Finding count does not change the verdict or overall score.
   */
  violations: z.array(PolicyViolationSchema),
  summary: NonEmptyText,
  /** Specific, actionable recommendations for the agent. */
  coaching: CoachingSchema,
  metadata: EvaluationMetadataSchema,
});

/** One criterion assessment from the judge: rationale first, so it reasons before scoring. */
const JudgeCriterionSchema = z.object({ rationale: NonEmptyText, score: ScoreSchema });

/**
 * Raw response expected from the LLM judge for one conversation.
 *
 * Built per request so `policyId` and `messageIds` are enums of the real policy
 * IDs and of *this* conversation's message IDs. Sent to Gemini as JSON Schema
 * (constraining what it can write) and used again by Zod to validate the reply,
 * so fabricated references are rejected either way.
 *
 * It deliberately has no overall score, severity or verdict; those are computed
 * deterministically. Unknown keys the model adds are stripped.
 */
export function buildJudgeResponseSchema(policyIds: readonly string[], messageIds: readonly string[]) {
  if (policyIds.length === 0 || messageIds.length === 0) {
    throw new TypeError("policyIds and messageIds must be non-empty");
  }
  const PolicyIdEnum = z.enum(policyIds as [string, ...string[]]);
  const MessageIdEnum = z.enum(messageIds as [string, ...string[]]);

  return z.object({
    findings: z.array(
      z.object({
        policyId: PolicyIdEnum,
        messageIds: z.array(MessageIdEnum).min(1),
        explanation: NonEmptyText,
      }),
    ),
    // Explicit properties (not z.record) so the JSON Schema uses plain `properties`.
    criteria: z.object({
      empathy: JudgeCriterionSchema,
      communication: JudgeCriterionSchema,
      policyAdherence: JudgeCriterionSchema,
      problemResolution: JudgeCriterionSchema,
    } satisfies Record<z.infer<typeof CriterionIdSchema>, typeof JudgeCriterionSchema>),
    summary: NonEmptyText,
    coaching: CoachingSchema,
  });
}

export type CriterionId = z.infer<typeof CriterionIdSchema>;
export type CriterionScores = z.infer<typeof CriterionScoresSchema>;
export type ScoreBand = z.infer<typeof ScoreBandSchema>;
export type Criterion = z.infer<typeof CriterionSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type PolicyFinding = z.infer<typeof PolicyFindingSchema>;
export type PolicyViolation = z.infer<typeof PolicyViolationSchema>;
export type EvaluationMetadata = z.infer<typeof EvaluationMetadataSchema>;
export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;
export type LlmProviderId = z.infer<typeof LlmProviderIdSchema>;
export type JudgeResponse = z.infer<ReturnType<typeof buildJudgeResponseSchema>>;
