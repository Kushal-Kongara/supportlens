/**
 * Benchmark framework checks: metric maths by hand, and the runner end to end
 * with a fake Gemini client. No network, no billed calls.
 * Run: npm run check:benchmark
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiError, type GenerateContentParameters } from "@google/genai";
import { buildReport, scoreCase, summarize, type CaseScore } from "@/lib/benchmark/metrics";
import { runBenchmark } from "@/lib/benchmark/run";
import { loadGoldenDataset } from "@/lib/golden";
import type { EvaluationResult } from "@/lib/schemas/evaluation";
import type { GoldenCase } from "@/lib/schemas/golden";
import { fakeClient, failingClient, installNetworkGuard, rejectsWith, textResponse } from "./helpers/fake-gemini";

installNetworkGuard();

const golden = loadGoldenDataset();

/** Minimal EvaluationResult with only the fields the metrics read. */
function result(options: {
  verdict?: EvaluationResult["verdict"];
  violations?: Array<[policyId: string, ...messageIds: string[]]>;
  latencyMs?: number;
  totalTokens?: number | null;
}): EvaluationResult {
  return {
    conversationId: "conv_x",
    verdict: options.verdict ?? "fail",
    violations: (options.violations ?? []).map(([policyId, ...messageIds]) => ({
      policyId,
      messageIds,
      explanation: "x",
      severity: "high",
    })),
    metadata: {
      promptVersion: "judge-v1",
      requestedModel: "m",
      responseModel: "m-001",
      latencyMs: options.latencyMs ?? 100,
      finishReason: "STOP",
      usage: { inputTokens: 10, outputTokens: 5, thinkingTokens: 0, totalTokens: options.totalTokens === undefined ? 15 : options.totalTokens },
    },
  } as unknown as EvaluationResult;
}

function goldenCase(overrides: Partial<GoldenCase>): GoldenCase {
  return {
    id: "gold_900",
    conversationId: "conv_x",
    conversationFingerprint: "0".repeat(64),
    category: "negative",
    tags: [],
    expectedVerdicts: ["fail"],
    requiredViolations: [],
    acceptableViolations: [],
    rationale: "x".repeat(40),
    reviewStatus: "pending_human_review",
    ...overrides,
  };
}

/** A CaseScore with given TP/FP/FN counts, for summary arithmetic. */
function score(tp: number, fp: number, fn: number, extra: Partial<CaseScore> = {}): CaseScore {
  const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
  return {
    ...scoreCase(goldenCase({}), result({})),
    truePositives: ids("T", tp),
    falsePositives: ids("F", fp),
    falseNegatives: ids("N", fn),
    evidenceMatched: tp,
    ...extra,
  };
}

describe("scoreCase", () => {
  const g = goldenCase({
    requiredViolations: [
      { policyId: "POL-AAA-001", evidenceMessageIds: ["m2"] },
      { policyId: "POL-BBB-001", evidenceMessageIds: ["m4"] },
    ],
    acceptableViolations: [{ policyId: "POL-CCC-001", evidenceMessageIds: ["m2"] }],
  });

  it("classifies reported policies against required and acceptable", () => {
    const s = scoreCase(
      g,
      result({ violations: [["POL-AAA-001", "m1"], ["POL-AAA-001", "m2"], ["POL-CCC-001", "m2"], ["POL-DDD-001", "m2"]] }),
    );
    assert.deepEqual(s.truePositives, ["POL-AAA-001"]); // two findings, one policy
    assert.deepEqual(s.falseNegatives, ["POL-BBB-001"]);
    assert.deepEqual(s.falsePositives, ["POL-DDD-001"]);
    assert.deepEqual(s.acceptableReported, ["POL-CCC-001"]); // neither TP nor FP
    assert.equal(s.evidenceMatched, 1); // the second AAA finding cites m2
  });

  it("does not count evidence when the right policy cites the wrong messages", () => {
    const s = scoreCase(g, result({ violations: [["POL-AAA-001", "m1"]] }));
    assert.deepEqual(s.truePositives, ["POL-AAA-001"]);
    assert.equal(s.evidenceMatched, 0);
  });

  it("accepts any listed verdict", () => {
    const borderline = goldenCase({ expectedVerdicts: ["needs_improvement", "fail"] });
    assert.equal(scoreCase(borderline, result({ verdict: "fail" })).verdictCorrect, true);
    assert.equal(scoreCase(borderline, result({ verdict: "needs_improvement" })).verdictCorrect, true);
    assert.equal(scoreCase(borderline, result({ verdict: "pass" })).verdictCorrect, false);
  });
});

describe("summarize", () => {
  it("micro-averages precision, recall and F1 across cases", () => {
    // TP 2, FP 1, FN 3 → precision 2/3, recall 2/5, F1 = 2PR/(P+R) = 0.5
    const s = summarize([score(1, 1, 1), score(1, 0, 2)], 0);
    assert.deepEqual([s.violations.truePositives, s.violations.falsePositives, s.violations.falseNegatives], [2, 1, 3]);
    assert.equal(s.violations.precision, 2 / 3);
    assert.equal(s.violations.recall, 2 / 5);
    assert.ok(Math.abs(s.violations.f1! - 0.5) < 1e-12);
  });

  it("reports n/a (null), not 0 or 100%, when a denominator is zero", () => {
    const clean = summarize([score(0, 0, 0)], 0);
    assert.equal(clean.violations.precision, null);
    assert.equal(clean.violations.recall, null);
    assert.equal(clean.violations.f1, null);
    assert.equal(clean.violations.evidenceMatchRate, null);

    const missedEverything = summarize([score(0, 0, 2)], 0);
    assert.equal(missedEverything.violations.precision, null); // nothing reported
    assert.equal(missedEverything.violations.recall, 0);
    assert.equal(missedEverything.violations.f1, null);

    const allWrong = summarize([score(0, 1, 1)], 0);
    assert.equal(allWrong.violations.f1, 0);

    const empty = summarize([], 2);
    assert.equal(empty.verdict.accuracy, null);
    assert.equal(empty.latencyMs, null);
    assert.deepEqual([empty.cases, empty.completed, empty.errors], [2, 0, 2]);
  });

  it("computes verdict accuracy over completed cases and counts errors separately", () => {
    const s = summarize([score(0, 0, 0, { verdictCorrect: true }), score(0, 0, 0, { verdictCorrect: false })], 1);
    assert.deepEqual([s.cases, s.completed, s.errors, s.verdict.correct, s.verdict.accuracy], [3, 2, 1, 1, 0.5]);
  });

  it("computes latency mean, median and max", () => {
    const odd = summarize([300, 100, 200].map((ms) => score(0, 0, 0, { latencyMs: ms })), 0);
    assert.deepEqual(odd.latencyMs, { mean: 200, median: 200, max: 300 });
    const even = summarize([100, 400, 200, 300].map((ms) => score(0, 0, 0, { latencyMs: ms })), 0);
    assert.equal(even.latencyMs!.median, 250);
  });

  it("totals tokens and excludes unreported counts from the mean", () => {
    const withTotals = (total: number | null) => scoreCase(goldenCase({}), result({ totalTokens: total }));
    const s = summarize([withTotals(100), withTotals(300), withTotals(null)], 0);
    assert.equal(s.tokens.total, 400);
    assert.equal(s.tokens.meanTotal, 200);
    assert.equal(s.tokens.unreported, 1);
    assert.equal(s.tokens.input, 30);
  });
});

describe("buildReport", () => {
  it("summarises human-reviewed and provisional labels separately", () => {
    const reviewed = goldenCase({ id: "gold_901", reviewStatus: "human_reviewed" });
    const pending = goldenCase({ id: "gold_902" });
    const pendingError = goldenCase({ id: "gold_903" });
    const report = buildReport(
      golden,
      [
        { golden: reviewed, result: result({ verdict: "fail" }) },
        { golden: pending, result: result({ verdict: "pass" }) },
        { golden: pendingError, error: "timeout: x" },
      ],
      { startedAt: "a", finishedAt: "b" },
    );
    assert.deepEqual([report.humanReviewed.cases, report.humanReviewed.verdict.accuracy], [1, 1]);
    assert.deepEqual([report.provisional.cases, report.provisional.completed, report.provisional.errors], [3 - 1, 1, 1]);
    assert.equal(report.provisional.verdict.accuracy, 0);
    assert.deepEqual(report.errors.map((e) => e.caseId), ["gold_903"]);
    assert.deepEqual(report.servedModels, ["m-001"]);
  });
});

// ---------------------------------------------------------------------------
// Runner, end to end through the real evaluation engine with a fake model.

/** Which golden case a judge request is about, from the message IDs in the prompt. */
function caseFor(params: GenerateContentParameters): GoldenCase {
  const match = JSON.stringify(params.contents).match(/msg_(\d{3})_\d{2}/);
  assert.ok(match, "prompt has no message IDs");
  return golden.cases.find((c) => c.conversationId === `conv_${match[1]}`)!;
}

function judgeReply(score: number, findings: Array<{ policyId: string; messageIds: string[] }>) {
  const criterion = { rationale: "x", score };
  return textResponse(
    JSON.stringify({
      findings: findings.map((f) => ({ ...f, explanation: "x" })),
      criteria: { empathy: criterion, communication: criterion, policyAdherence: criterion, problemResolution: criterion },
      summary: "x",
      coaching: ["x"],
    }),
  );
}

/** A judge that answers exactly what the golden labels expect. */
const oracle = () =>
  fakeClient(async (params) => {
    const c = caseFor(params);
    return judgeReply(
      c.expectedVerdicts.includes("pass") ? 95 : 30,
      c.requiredViolations.map((v) => ({ policyId: v.policyId, messageIds: v.evidenceMessageIds })),
    );
  });

describe("runBenchmark (fake model)", () => {
  it("scores a perfect judge at 100% in both groups, one request per case", async () => {
    const client = oracle();
    const report = await runBenchmark({ client });
    assert.equal(client.calls.length, golden.cases.length);
    for (const group of [report.humanReviewed, report.provisional]) {
      assert.equal(group.errors, 0);
      assert.equal(group.verdict.accuracy, 1);
      assert.equal(group.violations.precision, 1);
      assert.equal(group.violations.recall, 1);
      assert.equal(group.violations.f1, 1);
      assert.equal(group.violations.evidenceMatchRate, 1);
      assert.equal(group.tokens.total, group.completed * 20); // fake usage: 20 per call
    }
    const reviewed = golden.cases.filter((c) => c.reviewStatus === "human_reviewed").length;
    assert.equal(report.humanReviewed.cases, reviewed);
    assert.equal(report.provisional.cases, golden.cases.length - reviewed);
    assert.deepEqual(report.servedModels, ["fake-model-001"]);

    // The runner holds the labels, but only the conversation may reach the model.
    for (const call of client.calls) {
      const sent = JSON.stringify(call);
      const c = caseFor(call);
      for (const marker of [c.id, c.rationale.slice(0, 50), "expectedVerdicts", "requiredViolations", "golden"]) {
        assert.ok(!sent.includes(marker), `${c.id}: "${marker}" was sent to the model`);
      }
    }
  });

  it("scores a judge that passes everything and reports nothing", async () => {
    const report = await runBenchmark({ client: fakeClient(async () => judgeReply(95, [])) });
    const all = report.cases;
    const passable = golden.cases.filter((c) => c.expectedVerdicts.includes("pass")).length;
    assert.equal(all.filter((c) => c.verdictCorrect).length, passable);
    assert.equal(report.provisional.violations.recall, 0);
    assert.equal(report.provisional.violations.precision, null); // nothing reported: undefined, not 0
  });

  it("records a failed case and continues", async () => {
    const client = fakeClient(async (params) => {
      if (caseFor(params).id === "gold_006") throw new ApiError({ status: 500, message: "boom" });
      return oracle().generateContent(params);
    });
    const report = await runBenchmark({ client });
    assert.equal(client.calls.length, golden.cases.length);
    assert.deepEqual(report.errors.map((e) => e.caseId), ["gold_006"]);
    assert.match(report.errors[0].message, /^provider_error: /);
    assert.equal(report.provisional.errors, 1);
    assert.equal(report.provisional.completed + report.humanReviewed.completed, golden.cases.length - 1);
  });

  it("stops the whole run on a configuration error", async () => {
    const client = failingClient(new ApiError({ status: 403, message: "denied" }));
    await rejectsWith(runBenchmark({ client }), "auth_failed");
    assert.equal(client.calls.length, 1);
  });

  it("runs only the selected cases and rejects unknown IDs", async () => {
    const client = oracle();
    const report = await runBenchmark({ client, caseIds: ["gold_006", "gold_014"] });
    assert.equal(client.calls.length, 2);
    assert.deepEqual(report.cases.map((c) => c.caseId), ["gold_006", "gold_014"]);
    await assert.rejects(runBenchmark({ client: oracle(), caseIds: ["gold_999"] }), /Unknown golden case IDs: gold_999/);
  });

  it("refuses to run on stale labels, before any request", async () => {
    const client = oracle();
    const stale = structuredClone(golden);
    stale.cases[0].conversationFingerprint = "f".repeat(64);
    await assert.rejects(runBenchmark({ client, dataset: stale }), /invalid or stale/);
    assert.equal(client.calls.length, 0);
  });
});
