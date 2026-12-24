import { createEvaluateHandler } from "@/lib/api/evaluate-handler";

/**
 * POST /api/evaluate: live evaluation of a sample or custom conversation with Gemini.
 * Contract: src/lib/api/evaluate-contract.ts. Each call is a billed Gemini request.
 *
 * Protected by src/lib/api/protection.ts: access code (mandatory on Vercel),
 * same-origin check, per-IP and global rate limits, and a concurrency cap.
 */
export const POST = createEvaluateHandler();

/** Gemini's own deadline is 60 s; leave headroom, then stop billing the function. */
export const maxDuration = 75;
