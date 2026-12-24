import type { EvaluationResult, LlmProviderId, Verdict } from "@/lib/schemas/evaluation";
import type { GoldenCase, GoldenDataset } from "@/lib/schemas/golden";

/**
 * Benchmark metrics: compare evaluator results with golden labels.
 * Pure functions, no I/O, so every number in a report can be checked by hand.
 *
 * Violations are compared per policy (unique policy IDs per conversation):
 *   true positive  = required violation the evaluator reported
 *   false negative = required violation the evaluator missed
 *   false positive = reported violation that is neither required nor acceptable
 *   reporting an acceptable violation counts as neither (it is defensible)
 */

type Usage = EvaluationResult["metadata"]["usage"];

export interface CaseScore {
  caseId: string;
  conversationId: string;
  reviewStatus: GoldenCase["reviewStatus"];
  category: GoldenCase["category"];
  expectedVerdicts: Verdict[];
  predictedVerdict: Verdict;
  verdictCorrect: boolean;
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  acceptableReported: string[];
  /** True positives whose finding cites at least one golden evidence message. */
  evidenceMatched: number;
  latencyMs: number;
  usage: Usage;
}

export interface CaseError {
  caseId: string;
  conversationId: string;
  reviewStatus: GoldenCase["reviewStatus"];
  message: string;
}

export interface Summary {
  /** Cases in this group, including errors. */
  cases: number;
  completed: number;
  errors: number;
  verdict: { correct: number; accuracy: number | null };
  violations: {
    truePositives: number;
    falsePositives: number;
    falseNegatives: number;
    precision: number | null;
    recall: number | null;
    f1: number | null;
    /** Share of true positives that cite a golden evidence message. */
    evidenceMatchRate: number | null;
  };
  latencyMs: { mean: number; median: number; max: number } | null;
  tokens: {
    input: number;
    output: number;
    thinking: number;
    total: number;
    meanTotal: number | null;
    /** Completed cases whose total token count was not reported. */
    unreported: number;
  };
}

export interface BenchmarkReport {
  datasetVersion: string;
  promptVersion: string | null;
  provider: LlmProviderId | null;
  requestedModel: string | null;
  servedModels: string[];
  startedAt: string;
  finishedAt: string;
  /** Labels a person has checked: the only results that measure accuracy. */
  humanReviewed: Summary;
  /** Labels still pending review: indicative only. */
  provisional: Summary;
  cases: CaseScore[];
  errors: CaseError[];
}

/** a / b, or null when b is 0 (undefined, not zero). */
const ratio = (a: number, b: number): number | null => (b === 0 ? null : a / b);

export function scoreCase(golden: GoldenCase, result: EvaluationResult): CaseScore {
  const required = new Set(golden.requiredViolations.map((v) => v.policyId));
  const acceptable = new Set(golden.acceptableViolations.map((v) => v.policyId));
  const reported = [...new Set(result.violations.map((v) => v.policyId))];

  const truePositives = reported.filter((id) => required.has(id));
  const evidenceMatched = truePositives.filter((policyId) => {
    const evidence = new Set(golden.requiredViolations.find((v) => v.policyId === policyId)!.evidenceMessageIds);
    return result.violations.some((v) => v.policyId === policyId && v.messageIds.some((id) => evidence.has(id)));
  }).length;

  return {
    caseId: golden.id,
    conversationId: golden.conversationId,
    reviewStatus: golden.reviewStatus,
    category: golden.category,
    expectedVerdicts: golden.expectedVerdicts,
    predictedVerdict: result.verdict,
    verdictCorrect: golden.expectedVerdicts.includes(result.verdict),
    truePositives,
    falsePositives: reported.filter((id) => !required.has(id) && !acceptable.has(id)),
    falseNegatives: [...required].filter((id) => !reported.includes(id)),
    acceptableReported: reported.filter((id) => acceptable.has(id)),
    evidenceMatched,
    latencyMs: result.metadata.latencyMs,
    usage: result.metadata.usage,
  };
}

function median(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function summarize(scores: readonly CaseScore[], errors: number): Summary {
  const sum = (pick: (s: CaseScore) => number) => scores.reduce((total, s) => total + pick(s), 0);
  const tp = sum((s) => s.truePositives.length);
  const fp = sum((s) => s.falsePositives.length);
  const fn = sum((s) => s.falseNegatives.length);
  const precision = ratio(tp, tp + fp);
  const recall = ratio(tp, tp + fn);
  const f1 =
    precision === null || recall === null ? null : precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  const latencies = scores.map((s) => s.latencyMs).sort((a, b) => a - b);
  const reportedTotals = scores.filter((s) => s.usage.totalTokens !== null);
  const correct = scores.filter((s) => s.verdictCorrect).length;

  return {
    cases: scores.length + errors,
    completed: scores.length,
    errors,
    verdict: { correct, accuracy: ratio(correct, scores.length) },
    violations: {
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      precision,
      recall,
      f1,
      evidenceMatchRate: ratio(sum((s) => s.evidenceMatched), tp),
    },
    latencyMs: latencies.length
      ? { mean: sum((s) => s.latencyMs) / latencies.length, median: median(latencies), max: latencies.at(-1)! }
      : null,
    tokens: {
      input: sum((s) => s.usage.inputTokens ?? 0),
      output: sum((s) => s.usage.outputTokens ?? 0),
      thinking: sum((s) => s.usage.thinkingTokens ?? 0),
      total: sum((s) => s.usage.totalTokens ?? 0),
      meanTotal: ratio(
        reportedTotals.reduce((total, s) => total + s.usage.totalTokens!, 0),
        reportedTotals.length,
      ),
      unreported: scores.length - reportedTotals.length,
    },
  };
}

export type CaseOutcome =
  | { golden: GoldenCase; result: EvaluationResult }
  | { golden: GoldenCase; error: string };

export function buildReport(
  dataset: GoldenDataset,
  outcomes: readonly CaseOutcome[],
  times: { startedAt: string; finishedAt: string },
): BenchmarkReport {
  const cases: CaseScore[] = [];
  const errors: CaseError[] = [];
  const results: EvaluationResult[] = [];
  for (const outcome of outcomes) {
    if ("result" in outcome) {
      cases.push(scoreCase(outcome.golden, outcome.result));
      results.push(outcome.result);
    } else {
      const { id, conversationId, reviewStatus } = outcome.golden;
      errors.push({ caseId: id, conversationId, reviewStatus, message: outcome.error });
    }
  }

  const group = (status: GoldenCase["reviewStatus"]) =>
    summarize(
      cases.filter((c) => c.reviewStatus === status),
      errors.filter((e) => e.reviewStatus === status).length,
    );

  return {
    datasetVersion: dataset.version,
    promptVersion: results[0]?.metadata.promptVersion ?? null,
    provider: results[0]?.metadata.provider ?? null,
    requestedModel: results[0]?.metadata.requestedModel ?? null,
    servedModels: [...new Set(results.map((r) => r.metadata.responseModel ?? "(not reported)"))],
    ...times,
    humanReviewed: group("human_reviewed"),
    provisional: group("pending_human_review"),
    cases,
    errors,
  };
}
