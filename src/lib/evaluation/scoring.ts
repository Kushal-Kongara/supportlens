import { z } from "zod";
import { CRITERIA } from "@/lib/evaluation/criteria";
import {
  CriterionScoresSchema,
  PolicyFindingSchema,
  type CriterionScores,
  type PolicyFinding,
  type PolicyViolation,
  type Verdict,
} from "@/lib/schemas/evaluation";
import type { Policy } from "@/lib/schemas/policy";

/** Overall score at or above this is a pass. */
export const PASS_THRESHOLD = 80;
/** Overall score at or above this (and below PASS_THRESHOLD) needs improvement; below it fails. */
export const NEEDS_IMPROVEMENT_THRESHOLD = 60;

/**
 * Weighted overall score (0–100) from the four criterion scores.
 *
 * Pure: same input, same output, no side effects. Scores are re-validated at runtime
 * (they may come from JSON or a model), so invalid input throws.
 * Uses integer arithmetic (score × whole-number weight, divided once by 100) so the
 * result is exact to two decimals, with no floating-point drift such as 79.99999.
 */
export function calculateOverallScore(scores: CriterionScores): number {
  const valid = CriterionScoresSchema.parse(scores);
  const weightedSum = CRITERIA.reduce((sum, criterion) => sum + valid[criterion.id] * criterion.weight, 0);
  return weightedSum / 100;
}

/**
 * Turn evaluator findings into violations, taking severity from the policy
 * knowledge base. The evaluator decides *what* was breached; the policy decides
 * *how serious* it is. Any severity in the input is discarded.
 *
 * Pure. Throws if a finding is malformed or references an unknown policy ID.
 */
export function attachPolicySeverity(
  findings: ReadonlyArray<PolicyFinding>,
  policies: ReadonlyArray<Policy>,
): PolicyViolation[] {
  const severityById = new Map(policies.map((policy) => [policy.id, policy.severity]));

  return findings.map((input) => {
    const finding = PolicyFindingSchema.parse(input);
    const severity = severityById.get(finding.policyId);
    if (!severity) {
      throw new Error(`Unknown policy id "${finding.policyId}" in finding`);
    }
    return { ...finding, severity };
  });
}

/**
 * Verdict from the overall score and the violations found.
 *
 * Deterministic business rules, applied in order:
 * 1. Any critical violation → "fail", regardless of score.
 * 2. score >= 80 → "pass"; score >= 60 → "needs_improvement"; otherwise "fail".
 *
 * The unrounded score is compared, so 79.99 is "needs_improvement", not "pass".
 */
export function determineVerdict(
  overallScore: number,
  violations: ReadonlyArray<Pick<PolicyViolation, "severity">>,
): Verdict {
  const score = z.number().min(0).max(100).parse(overallScore);

  if (violations.some((violation) => violation.severity === "critical")) return "fail";
  if (score >= PASS_THRESHOLD) return "pass";
  if (score >= NEEDS_IMPROVEMENT_THRESHOLD) return "needs_improvement";
  return "fail";
}
