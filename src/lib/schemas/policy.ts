import { z } from "zod";

/** How serious a breach of the policy is. Critical violations force a "fail" verdict. */
export const SeveritySchema = z.enum(["low", "medium", "high", "critical"]);

export const PolicyCategorySchema = z.enum([
  "refunds",
  "payments",
  "security",
  "identity",
  "shipping",
  "subscriptions",
  "account",
  "communication",
]);

/** Policy IDs look like "POL-REF-001". */
export const PolicyIdSchema = z.string().regex(/^POL-[A-Z]{3}-\d{3}$/, "Expected format POL-XXX-000");

export const PolicySchema = z.object({
  id: PolicyIdSchema,
  title: z.string().trim().min(1),
  category: PolicyCategorySchema,
  description: z.string().trim().min(1),
  /** Concrete, checkable rules that an evaluator can cite. */
  requirements: z.array(z.string().trim().min(1)).min(1),
  severity: SeveritySchema,
});

/** The full knowledge base: at least one policy, every ID unique. */
export const PoliciesSchema = z
  .array(PolicySchema)
  .min(1)
  .superRefine((policies, ctx) => {
    const seen = new Set<string>();
    policies.forEach((policy, index) => {
      if (seen.has(policy.id)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate policy id "${policy.id}"`,
          path: [index, "id"],
        });
      }
      seen.add(policy.id);
    });
  });

export type Severity = z.infer<typeof SeveritySchema>;
export type PolicyCategory = z.infer<typeof PolicyCategorySchema>;
export type Policy = z.infer<typeof PolicySchema>;
