import { z } from "zod";
import seedPolicies from "@/data/policies.json";
import { PoliciesSchema, type Policy } from "@/lib/schemas/policy";

/**
 * Validate unknown input as the policy knowledge base (unique IDs enforced).
 * Throws an Error listing every invalid field (with its path) if validation fails.
 */
export function parsePolicies(data: unknown): Policy[] {
  const result = PoliciesSchema.safeParse(data);
  if (!result.success) {
    throw new Error(`Invalid policy data:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Load and validate the bundled company policies. */
export function loadPolicies(): Policy[] {
  return parsePolicies(seedPolicies);
}
