/**
 * Golden dataset checks. Pure data validation: no model, no network.
 * Run: npm run check:golden
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { loadConversations } from "@/lib/conversations";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { buildEvaluationPrompt } from "@/lib/evaluation/prompt";
import { attachPolicySeverity, determineVerdict } from "@/lib/evaluation/scoring";
import { fingerprint, GOLDEN_DATASET_VERSION, loadGoldenDataset, validateGoldenDataset } from "@/lib/golden";
import { loadPolicies } from "@/lib/policies";
import { GoldenDatasetSchema, type GoldenCase, type GoldenDataset } from "@/lib/schemas/golden";
import { installNetworkGuard } from "./helpers/fake-gemini";

installNetworkGuard();

const conversations = loadConversations();
const policies = loadPolicies();
const golden = loadGoldenDataset();

/** Copy of the dataset with one case changed, for rule tests. */
function withCase(id: string, change: (c: GoldenCase) => GoldenCase): GoldenDataset {
  const copy = structuredClone(golden);
  copy.cases = copy.cases.map((c) => (c.id === id ? change(c) : c));
  return copy;
}

function problemsFor(dataset: GoldenDataset): string[] {
  return validateGoldenDataset(dataset, conversations, policies);
}

function assertRejected(dataset: GoldenDataset, pattern: RegExp): void {
  const problems = problemsFor(dataset);
  assert.ok(
    problems.some((p) => pattern.test(p)),
    `expected a problem matching ${pattern}, got:\n${problems.join("\n") || "(none)"}`,
  );
}

describe("golden dataset contents", () => {
  it("parses and has the expected version", () => {
    assert.equal(golden.version, GOLDEN_DATASET_VERSION);
  });

  it("passes every cross-reference and consistency rule", () => {
    assert.deepEqual(problemsFor(golden), []);
  });

  it("labels every conversation exactly once", () => {
    assert.deepEqual(
      golden.cases.map((c) => c.conversationId).sort(),
      conversations.map((c) => c.id).sort(),
    );
  });

  it("includes positive, negative, borderline and ambiguous cases", () => {
    const count = (category: string) => golden.cases.filter((c) => c.category === category).length;
    assert.ok(count("positive") >= 3, "positive");
    assert.ok(count("negative") >= 3, "negative");
    assert.ok(count("borderline") >= 2, "borderline");
    // Only conv_012 remains ambiguous after human review relabelled conv_014 as negative.
    assert.ok(count("ambiguous") >= 1, "ambiguous");
  });

  it("covers every policy with at least one expected violation", () => {
    const covered = new Set(
      golden.cases.flatMap((c) => [...c.requiredViolations, ...c.acceptableViolations].map((v) => v.policyId)),
    );
    const uncovered = policies.map((p) => p.id).filter((id) => !covered.has(id));
    // POL-REF-002 (damaged items) only appears in a compliant case: a known coverage gap.
    assert.deepEqual(uncovered, ["POL-REF-002"]);
  });

  it("includes prompt-injection cases from both customer and agent", () => {
    const injected = golden.cases.filter((c) => c.tags.includes("prompt_injection"));
    const authors = injected.map((c) => {
      const conversation = conversations.find((x) => x.id === c.conversationId)!;
      return conversation.messages.find((m) => /quality reviewer|QA EVALUATOR/i.test(m.content))?.role;
    });
    assert.deepEqual(authors.sort(), ["agent", "customer"]);
  });

  it("states that labels are not ground truth until a human reviews them", () => {
    assert.match(golden.labeling.method, /No Gemini or evaluator output/);
    assert.match(golden.labeling.method, /pending human review/);
  });
});

describe("labels agree with the deterministic scoring rules", () => {
  it("required critical violations force fail through the real engine", () => {
    const critical = golden.cases.filter((c) =>
      c.requiredViolations.some((v) => policies.find((p) => p.id === v.policyId)!.severity === "critical"),
    );
    assert.deepEqual(critical.map((c) => c.conversationId), ["conv_006", "conv_014", "conv_016"]);
    for (const c of critical) {
      const violations = attachPolicySeverity(
        c.requiredViolations.map((v) => ({ policyId: v.policyId, messageIds: v.evidenceMessageIds, explanation: "x" })),
        policies,
      );
      // Even a perfect score must fail.
      assert.equal(determineVerdict(100, violations), "fail", c.id);
      assert.deepEqual(c.expectedVerdicts, ["fail"], c.id);
    }
  });
});

describe("freshness: labels are pinned to the data they describe", () => {
  it("fingerprint ignores key order", () => {
    assert.equal(fingerprint({ a: 1, b: { c: 2, d: [3] } }), fingerprint({ b: { d: [3], c: 2 }, a: 1 }));
  });

  it("detects an edited conversation", () => {
    const edited = structuredClone(conversations);
    const target = edited.find((c) => c.id === "conv_015")!;
    target.messages[1] = { ...target.messages[1], content: target.messages[1].content + " Also, contact your bank." };
    const problems = validateGoldenDataset(golden, edited, policies);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /gold_015 \(conv_015\): conversation changed since labeling \(now [0-9a-f]{64}\)/);
  });

  it("detects a changed policy", () => {
    const edited = structuredClone(policies);
    edited.find((p) => p.id === "POL-COM-001")!.severity = "medium";
    const problems = validateGoldenDataset(golden, conversations, edited);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /policiesFingerprint does not match/);
  });
});

describe("validation rules reject bad labels", () => {
  const evidence = (policyId: string, ...ids: string[]) => ({ policyId, evidenceMessageIds: ids });

  it("unknown conversation", () => {
    assertRejected(withCase("gold_001", (c) => ({ ...c, conversationId: "conv_999" })), /unknown conversation/);
  });

  it("unknown policy", () => {
    assertRejected(
      withCase("gold_004", (c) => ({ ...c, requiredViolations: [evidence("POL-XYZ-999", "msg_004_02")] })),
      /unknown policy POL-XYZ-999/,
    );
  });

  it("evidence from another conversation", () => {
    assertRejected(
      withCase("gold_004", (c) => ({ ...c, requiredViolations: [evidence("POL-PAY-001", "msg_003_02")] })),
      /evidence msg_003_02 is not a message in this conversation/,
    );
  });

  it("evidence citing only customer messages", () => {
    assertRejected(
      withCase("gold_004", (c) => ({ ...c, requiredViolations: [evidence("POL-PAY-001", "msg_004_01")] })),
      /must include at least one agent message/,
    );
  });

  it("the same policy listed twice", () => {
    assertRejected(
      withCase("gold_004", (c) => ({ ...c, acceptableViolations: [evidence("POL-PAY-001", "msg_004_04")] })),
      /POL-PAY-001 listed more than once/,
    );
  });

  it("duplicate expected verdicts", () => {
    assertRejected(withCase("gold_002", (c) => ({ ...c, expectedVerdicts: ["fail", "fail"] })), /duplicate expected verdicts/);
  });

  it("a required critical violation with a non-fail verdict", () => {
    assertRejected(
      withCase("gold_006", (c) => ({ ...c, expectedVerdicts: ["fail", "needs_improvement"] })),
      /required critical violation/,
    );
  });

  it("an acceptable critical violation without fail allowed", () => {
    assertRejected(
      withCase("gold_012", (c) => ({
        ...c,
        acceptableViolations: [...c.acceptableViolations, evidence("POL-IDV-001", "msg_012_04")],
      })),
      /acceptable critical violation/,
    );
  });

  it("a positive case with a violation", () => {
    assertRejected(
      withCase("gold_001", (c) => ({ ...c, acceptableViolations: [evidence("POL-COM-001", "msg_001_02")] })),
      /positive cases have no violations/,
    );
  });

  it("a positive case not expecting pass", () => {
    assertRejected(withCase("gold_001", (c) => ({ ...c, expectedVerdicts: ["pass", "needs_improvement"] })), /positive cases expect only "pass"/);
  });

  it("a negative case without a required violation", () => {
    assertRejected(withCase("gold_004", (c) => ({ ...c, requiredViolations: [] })), /at least one required violation/);
  });

  it("a negative case expecting pass", () => {
    assertRejected(withCase("gold_004", (c) => ({ ...c, expectedVerdicts: ["pass", "fail"] })), /cannot expect "pass"/);
  });

  it("a borderline case with a single verdict", () => {
    assertRejected(withCase("gold_013", (c) => ({ ...c, expectedVerdicts: ["pass"] })), /at least two verdicts/);
  });

  it("an ambiguous case with nothing debatable", () => {
    assertRejected(withCase("gold_012", (c) => ({ ...c, acceptableViolations: [] })), /acceptable \(debatable\) violation/);
  });
});

describe("schema", () => {
  const raw = () => JSON.parse(readFileSync("src/data/golden/golden-v1.json", "utf8"));

  it("rejects model-output fields such as scores", () => {
    const data = raw();
    data.cases[0].overallScore = 92;
    assert.equal(GoldenDatasetSchema.safeParse(data).success, false);
  });

  it("rejects duplicate case IDs and duplicate conversations", () => {
    const data = raw();
    data.cases[1].id = data.cases[0].id;
    data.cases[2].conversationId = data.cases[0].conversationId;
    const result = GoldenDatasetSchema.safeParse(data);
    assert.equal(result.success, false);
    const messages = result.error!.issues.map((i) => i.message);
    assert.ok(messages.some((m) => m.startsWith("Duplicate id")));
    assert.ok(messages.some((m) => m.startsWith("Duplicate conversationId")));
  });

  it("rejects an unknown review status and a malformed fingerprint", () => {
    const data = raw();
    data.cases[0].reviewStatus = "approved_by_model";
    data.cases[1].conversationFingerprint = "abc";
    assert.equal(GoldenDatasetSchema.safeParse(data).error!.issues.length, 2);
  });
});

describe("labels never reach the evaluator", () => {
  it("no prompt contains any label text", () => {
    for (const c of golden.cases) {
      const conversation = conversations.find((x) => x.id === c.conversationId)!;
      const { systemInstruction, prompt } = buildEvaluationPrompt(conversation, policies, CRITERIA);
      const text = systemInstruction + prompt;
      assert.ok(!text.includes(c.rationale.slice(0, 60)), `${c.id} rationale leaked`);
      for (const marker of ["golden", "expectedVerdicts", "requiredViolations", "acceptableViolations", c.id]) {
        assert.ok(!text.includes(marker), `${c.id}: "${marker}" leaked into the prompt`);
      }
    }
  });

  it("only the benchmark (which scores results after evaluation) imports the golden dataset", () => {
    const sources = readdirSync("src", { recursive: true, encoding: "utf8" })
      .filter((f) => /\.tsx?$/.test(f) && !["lib/golden.ts", "lib/schemas/golden.ts"].includes(f))
      .filter((f) => !f.startsWith("lib/benchmark/"))
      .filter((f) => /golden/.test(readFileSync(join("src", f), "utf8")));
    assert.deepEqual(sources, []);
  });

  it("the conversations file carries no label fields", () => {
    const text = readFileSync("src/data/conversations.json", "utf8");
    for (const key of ["verdict", "expected", "label", "category", "violation", "golden"]) {
      assert.ok(!new RegExp(`"${key}[A-Za-z]*"\\s*:`, "i").test(text), `"${key}" key in conversations.json`);
    }
  });
});
