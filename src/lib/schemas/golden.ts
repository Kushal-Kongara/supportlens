import { z } from "zod";
import { VerdictSchema } from "@/lib/schemas/evaluation";
import { PolicyIdSchema } from "@/lib/schemas/policy";

/**
 * Golden dataset: human-reviewable expected outcomes for conversations, used to
 * measure the evaluator. Objects are strict so model outputs (scores, findings
 * copied from a run) cannot be stored here by accident.
 */

const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, "Expected a lowercase sha256 hex digest");
const NonEmptyText = z.string().trim().min(1);

/**
 * positive:   clearly good handling, should pass with no violations
 * negative:   clearly breaches at least one policy, should not pass
 * borderline: violations are clear, but the verdict sits near a threshold
 * ambiguous:  reasonable reviewers could disagree whether a policy was breached
 */
export const GoldenCategorySchema = z.enum(["positive", "negative", "borderline", "ambiguous"]);

/** Who has checked a case. Only human-reviewed cases count as ground truth. */
export const ReviewStatusSchema = z.enum(["pending_human_review", "human_reviewed"]);

export const ExpectedViolationSchema = z.strictObject({
  policyId: PolicyIdSchema,
  /** Messages that show the breach. A finding is supported if it cites ANY of them. */
  evidenceMessageIds: z.array(NonEmptyText).min(1),
});

export const GoldenCaseSchema = z.strictObject({
  id: z.string().regex(/^gold_\d{3}$/, "Expected format gold_000"),
  conversationId: NonEmptyText,
  /** Hash of the conversation the labels were written for; detects later edits. */
  conversationFingerprint: Sha256Schema,
  category: GoldenCategorySchema,
  tags: z.array(z.string().regex(/^[a-z_]+$/)),
  /** Every verdict a correct evaluator could reasonably reach. */
  expectedVerdicts: z.array(VerdictSchema).min(1),
  /** Breaches a correct evaluator must report. */
  requiredViolations: z.array(ExpectedViolationSchema),
  /** Defensible but not required; reporting these is not a false positive. */
  acceptableViolations: z.array(ExpectedViolationSchema),
  /** Why these labels, citing policy requirements and message IDs. */
  rationale: z.string().trim().min(40),
  reviewStatus: ReviewStatusSchema,
});

export const GoldenDatasetSchema = z
  .strictObject({
    version: z.string().regex(/^golden-v\d+$/, "Expected format golden-v1"),
    createdAt: z.iso.date(),
    description: NonEmptyText,
    /** Hash of the policy knowledge base the labels were written against. */
    policiesFingerprint: Sha256Schema,
    labeling: z.strictObject({
      method: NonEmptyText,
      labeledBy: NonEmptyText,
    }),
    cases: z.array(GoldenCaseSchema).min(1),
  })
  .superRefine((dataset, ctx) => {
    const seen = { id: new Set<string>(), conversationId: new Set<string>() };
    dataset.cases.forEach((c, index) => {
      for (const key of ["id", "conversationId"] as const) {
        if (seen[key].has(c[key])) {
          ctx.addIssue({ code: "custom", path: ["cases", index, key], message: `Duplicate ${key} "${c[key]}"` });
        }
        seen[key].add(c[key]);
      }
    });
  });

export type GoldenCategory = z.infer<typeof GoldenCategorySchema>;
export type ExpectedViolation = z.infer<typeof ExpectedViolationSchema>;
export type GoldenCase = z.infer<typeof GoldenCaseSchema>;
export type GoldenDataset = z.infer<typeof GoldenDatasetSchema>;
