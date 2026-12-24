import { createEvaluateHandler } from "@/lib/api/evaluate-handler";

/**
 * POST /api/evaluate — evaluate a sample or custom conversation with Gemini.
 * Contract: src/lib/api/evaluate-contract.ts. Each call is a billable model request.
 *
 * NOT SAFE TO DEPLOY PUBLICLY AS-IS: add authentication, per-user rate limiting
 * and bot protection first (see README).
 */
export const POST = createEvaluateHandler();
