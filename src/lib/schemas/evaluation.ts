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

export const EvaluationResultSchema = z.object({
  conversationId: z.string().trim().min(1),
  scores: CriterionScoresSchema,
  /** One short justification per criterion, for coaching and auditing. */
  rationales: z.record(CriterionIdSchema, z.string().trim().min(1)),
  /** Weighted score, 0–100, up to two decimal places. */
  overallScore: z.number().min(0).max(100),
  verdict: VerdictSchema,
  violations: z.array(PolicyViolationSchema),
  summary: z.string().trim().min(1),
});

export type CriterionId = z.infer<typeof CriterionIdSchema>;
export type CriterionScores = z.infer<typeof CriterionScoresSchema>;
export type ScoreBand = z.infer<typeof ScoreBandSchema>;
export type Criterion = z.infer<typeof CriterionSchema>;
export type Verdict = z.infer<typeof VerdictSchema>;
export type PolicyFinding = z.infer<typeof PolicyFindingSchema>;
export type PolicyViolation = z.infer<typeof PolicyViolationSchema>;
export type EvaluationResult = z.infer<typeof EvaluationResultSchema>;
