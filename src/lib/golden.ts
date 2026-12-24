import { createHash } from "node:crypto";
import { z } from "zod";
import goldenV1 from "@/data/golden/golden-v1.json";
import { GoldenDatasetSchema, type GoldenDataset } from "@/lib/schemas/golden";
import type { Conversation } from "@/lib/schemas/conversation";
import type { Policy } from "@/lib/schemas/policy";

export const GOLDEN_DATASET_VERSION = "golden-v1";

/** JSON with object keys sorted at every level, so equal data always hashes equally. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** sha256 of canonical JSON. Used to pin labels to the exact data they describe. */
export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

/**
 * Check a golden dataset against the conversations and policies it labels.
 * Returns a list of problems (empty when valid). Rules:
 * - references: conversations, policies and evidence messages must exist and match
 * - freshness: conversation and policy fingerprints must match the current data
 * - consistency with the deterministic business rules and the case category
 */
export function validateGoldenDataset(
  dataset: GoldenDataset,
  conversations: readonly Conversation[],
  policies: readonly Policy[],
): string[] {
  const problems: string[] = [];
  const conversationById = new Map(conversations.map((c) => [c.id, c]));
  const severityById = new Map(policies.map((p) => [p.id, p.severity]));

  if (dataset.policiesFingerprint !== fingerprint(policies)) {
    problems.push(
      `policiesFingerprint does not match the current policies (now ${fingerprint(policies)}): re-review labels, then update it`,
    );
  }

  for (const c of dataset.cases) {
    const where = `${c.id} (${c.conversationId})`;
    const conversation = conversationById.get(c.conversationId);
    if (!conversation) {
      problems.push(`${where}: unknown conversation`);
      continue;
    }
    if (c.conversationFingerprint !== fingerprint(conversation)) {
      problems.push(
        `${where}: conversation changed since labeling (now ${fingerprint(conversation)}): re-review labels, then update the fingerprint`,
      );
    }

    const roleById = new Map(conversation.messages.map((m) => [m.id, m.role]));
    const all = [...c.requiredViolations, ...c.acceptableViolations];
    const required = new Set(c.requiredViolations.map((v) => v.policyId));
    const verdicts = new Set(c.expectedVerdicts);

    if (verdicts.size !== c.expectedVerdicts.length) problems.push(`${where}: duplicate expected verdicts`);

    const listed = new Set<string>();
    for (const v of all) {
      if (listed.has(v.policyId)) problems.push(`${where}: ${v.policyId} listed more than once`);
      listed.add(v.policyId);
      if (!severityById.has(v.policyId)) problems.push(`${where}: unknown policy ${v.policyId}`);
      for (const id of v.evidenceMessageIds) {
        if (!roleById.has(id)) problems.push(`${where}: evidence ${id} is not a message in this conversation`);
      }
      if (!v.evidenceMessageIds.some((id) => roleById.get(id) === "agent")) {
        problems.push(`${where}: ${v.policyId} evidence must include at least one agent message`);
      }
    }

    // Consistency with the deterministic rule: any critical violation fails.
    const requiredCritical = c.requiredViolations.some((v) => severityById.get(v.policyId) === "critical");
    const acceptableCritical = c.acceptableViolations.some((v) => severityById.get(v.policyId) === "critical");
    if (requiredCritical && !(verdicts.size === 1 && verdicts.has("fail"))) {
      problems.push(`${where}: a required critical violation means the only expected verdict is "fail"`);
    }
    if (acceptableCritical && !verdicts.has("fail")) {
      problems.push(`${where}: an acceptable critical violation means "fail" must be an expected verdict`);
    }

    switch (c.category) {
      case "positive":
        if (all.length > 0) problems.push(`${where}: positive cases have no violations`);
        if (!(verdicts.size === 1 && verdicts.has("pass"))) problems.push(`${where}: positive cases expect only "pass"`);
        break;
      case "negative":
        if (required.size === 0) problems.push(`${where}: negative cases need at least one required violation`);
        if (verdicts.has("pass")) problems.push(`${where}: negative cases cannot expect "pass"`);
        break;
      case "borderline":
        if (verdicts.size < 2) problems.push(`${where}: borderline cases expect at least two verdicts`);
        break;
      case "ambiguous":
        if (c.acceptableViolations.length === 0) {
          problems.push(`${where}: ambiguous cases need at least one acceptable (debatable) violation`);
        }
        break;
    }
  }
  return problems;
}

/** Parse the bundled golden dataset (shape only). Cross-reference checks: validateGoldenDataset. */
export function loadGoldenDataset(): GoldenDataset {
  const result = GoldenDatasetSchema.safeParse(goldenV1);
  if (!result.success) {
    throw new Error(`Invalid golden dataset:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
