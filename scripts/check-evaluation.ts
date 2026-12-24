/**
 * Automated checks for policies, the evaluation rubric and scoring rules.
 * Run: npm run check:evaluation  (uses Node's built-in test runner via tsx)
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import policiesJson from "@/data/policies.json";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { attachPolicySeverity, calculateOverallScore, determineVerdict } from "@/lib/evaluation/scoring";
import { loadPolicies, parsePolicies } from "@/lib/policies";
import {
  CriteriaSchema,
  EvaluationResultSchema,
  type CriterionScores,
  type EvaluationResult,
  type PolicyFinding,
} from "@/lib/schemas/evaluation";

const scores = (
  empathy: number,
  communication: number,
  policyAdherence: number,
  problemResolution: number,
): CriterionScores => ({ empathy, communication, policyAdherence, problemResolution });

describe("policies", () => {
  const policies = loadPolicies();

  it("loads and validates the policy knowledge base", () => {
    assert.equal(policies.length, 10);
  });

  it("has unique policy IDs", () => {
    const ids = policies.map((p) => p.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it("rejects duplicate policy IDs, pointing at the duplicate", () => {
    const duplicated = [policies[0], { ...policies[1], id: policies[0].id }];
    assert.throws(() => parsePolicies(duplicated), /Duplicate policy id "POL-REF-001"[\s\S]*\[1\]\.id/);
  });

  it("rejects an invalid severity and a malformed ID", () => {
    assert.throws(() => parsePolicies([{ ...policies[0], severity: "severe" }]), /severity/);
    assert.throws(() => parsePolicies([{ ...policies[0], id: "refund-1" }]), /POL-XXX-000/);
  });

  it("covers every required topic", () => {
    const categories = new Set(policies.map((p) => p.category));
    for (const c of ["refunds", "payments", "security", "identity", "shipping", "subscriptions", "account"]) {
      assert.ok(categories.has(c as never), `missing category: ${c}`);
    }
  });

  it("uses every severity level", () => {
    const severities = new Set(policies.map((p) => p.severity));
    assert.deepEqual([...severities].sort(), ["critical", "high", "low", "medium"]);
  });

  it("does not leak conversation IDs or expected verdicts into evaluator inputs", () => {
    const text = JSON.stringify(policiesJson);
    assert.doesNotMatch(text, /conv_\d+|needs_improvement|\bverdict\b|\b(pass|fail)(ed|es)?\b/i);
  });
});

describe("criteria", () => {
  it("defines the four criteria with weights 20/20/40/20", () => {
    const weights = Object.fromEntries(CRITERIA.map((c) => [c.id, c.weight]));
    assert.deepEqual(weights, { empathy: 20, communication: 20, policyAdherence: 40, problemResolution: 20 });
  });

  it("rejects a rubric whose weights do not sum to 100", () => {
    const bad = CRITERIA.map((c) => (c.id === "empathy" ? { ...c, weight: 25 } : c));
    assert.equal(CriteriaSchema.safeParse(bad).success, false);
  });

  it("rejects scoring bands with a gap", () => {
    const bad = CRITERIA.map((c, i) =>
      i === 0 ? { ...c, bands: c.bands.map((b, j) => (j === 1 ? { ...b, min: 75 } : b)) } : c,
    );
    assert.equal(CriteriaSchema.safeParse(bad).success, false);
  });
});

describe("calculateOverallScore", () => {
  it("weights policy adherence at 40% and the others at 20%", () => {
    assert.equal(calculateOverallScore(scores(100, 100, 100, 100)), 100);
    assert.equal(calculateOverallScore(scores(0, 0, 0, 0)), 0);
    assert.equal(calculateOverallScore(scores(0, 0, 100, 0)), 40);
    assert.equal(calculateOverallScore(scores(100, 0, 0, 0)), 20);
  });

  it("is exact where naive floating-point math drifts", () => {
    assert.equal(calculateOverallScore(scores(85, 72, 90, 60)), 79.4);
    // Naive 0.2*a + 0.2*b + 0.4*c + 0.2*d gives 79.80000000000001 here.
    assert.equal(calculateOverallScore(scores(81, 77, 79, 83)), 79.8);
  });

  it("does not let floating-point drift flip a verdict at a threshold", () => {
    // Naive float math gives 79.99999999999999 (needs_improvement) for an exact 80.
    const atPass = calculateOverallScore(scores(64, 100, 81, 74));
    assert.equal(atPass, 80);
    assert.equal(determineVerdict(atPass, []), "pass");
    // Naive float math gives 59.99999999999999 (fail) for an exact 60.
    const atNeedsImprovement = calculateOverallScore(scores(0, 81, 81, 57));
    assert.equal(atNeedsImprovement, 60);
    assert.equal(determineVerdict(atNeedsImprovement, []), "needs_improvement");
  });

  it("rejects invalid scores", () => {
    const invalid: Record<string, unknown> = {
      "negative score": scores(-1, 80, 80, 80),
      "score above 100": scores(80, 101, 80, 80),
      "non-integer score": scores(80, 80, 80.5, 80),
      NaN: scores(80, 80, 80, NaN),
      "string score": { ...scores(80, 80, 80, 80), empathy: "80" },
      "missing criterion": { empathy: 80, communication: 80, policyAdherence: 80 },
      "unknown criterion": { ...scores(80, 80, 80, 80), speed: 90 },
    };
    for (const [name, input] of Object.entries(invalid)) {
      assert.throws(() => calculateOverallScore(input as CriterionScores), Error, name);
    }
  });
});

describe("determineVerdict", () => {
  it("applies threshold boundaries exactly", () => {
    const cases: Array<[number, string]> = [
      [100, "pass"],
      [80, "pass"],
      [79.99, "needs_improvement"],
      [60, "needs_improvement"],
      [59.99, "fail"],
      [0, "fail"],
    ];
    for (const [score, expected] of cases) {
      assert.equal(determineVerdict(score, []), expected, `score ${score}`);
    }
  });

  it("forces fail on any critical violation, regardless of score", () => {
    assert.equal(determineVerdict(100, [{ severity: "critical" }]), "fail");
    assert.equal(determineVerdict(85, [{ severity: "low" }, { severity: "critical" }]), "fail");
  });

  it("does not override the verdict for non-critical violations", () => {
    assert.equal(determineVerdict(95, [{ severity: "high" }, { severity: "medium" }, { severity: "low" }]), "pass");
    assert.equal(determineVerdict(65, [{ severity: "high" }]), "needs_improvement");
  });

  it("rejects out-of-range overall scores", () => {
    assert.throws(() => determineVerdict(-0.01, []));
    assert.throws(() => determineVerdict(100.01, []));
    assert.throws(() => determineVerdict(NaN, []));
  });
});

describe("attachPolicySeverity", () => {
  const policies = loadPolicies();
  const finding = (policyId: string): PolicyFinding => ({
    policyId,
    messageIds: ["msg_x"],
    explanation: "Sample finding used only to exercise the function.",
  });

  it("takes severity from the policy definition for every policy", () => {
    const violations = attachPolicySeverity(policies.map((p) => finding(p.id)), policies);
    assert.deepEqual(
      violations.map((v) => v.severity),
      policies.map((p) => p.severity),
    );
  });

  it("discards a severity supplied in the finding", () => {
    const downgraded = { ...finding("POL-SEC-001"), severity: "low" } as PolicyFinding;
    const [violation] = attachPolicySeverity([downgraded], policies);
    assert.equal(violation.severity, "critical");
  });

  it("rejects findings that reference an unknown policy", () => {
    assert.throws(() => attachPolicySeverity([finding("POL-XYZ-999")], policies), /Unknown policy id "POL-XYZ-999"/);
  });

  it("rejects malformed findings", () => {
    assert.throws(() => attachPolicySeverity([{ ...finding("POL-SEC-001"), messageIds: [] }], policies));
  });

  it("feeds the critical override end to end, even when the input claimed low severity", () => {
    const claimedLow = { ...finding("POL-IDV-001"), severity: "low" } as PolicyFinding;
    const violations = attachPolicySeverity([claimedLow], policies);
    const score = calculateOverallScore(scores(95, 95, 95, 95));
    assert.equal(determineVerdict(score, violations), "fail");
  });
});

describe("EvaluationResultSchema", () => {
  const s = scores(90, 85, 100, 95);
  const valid: EvaluationResult = {
    conversationId: "conv_test",
    scores: s,
    rationales: { empathy: "a", communication: "b", policyAdherence: "c", problemResolution: "d" },
    overallScore: calculateOverallScore(s),
    verdict: "pass",
    violations: [],
    summary: "Sample result used only to exercise the schema.",
    coaching: ["Sample recommendation."],
    metadata: {
      promptVersion: "test",
      provider: "gemini",
      requestedModel: "fake-model",
      responseModel: null,
      latencyMs: 0,
      finishReason: null,
      usage: { inputTokens: null, outputTokens: null, thinkingTokens: null, totalTokens: null },
    },
  };

  it("accepts a well-formed result", () => {
    assert.equal(EvaluationResultSchema.safeParse(valid).success, true);
  });

  it("rejects an unknown verdict, a missing rationale and a malformed violation", () => {
    assert.equal(EvaluationResultSchema.safeParse({ ...valid, verdict: "great" }).success, false);
    assert.equal(
      EvaluationResultSchema.safeParse({ ...valid, rationales: { empathy: "a" } }).success,
      false,
    );
    assert.equal(
      EvaluationResultSchema.safeParse({
        ...valid,
        violations: [{ policyId: "POL-SEC-001", severity: "critical", messageIds: [], explanation: "x" }],
      }).success,
      false,
    );
  });
});
