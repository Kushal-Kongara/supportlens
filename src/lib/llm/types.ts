import type { LlmProviderId } from "@/lib/schemas/evaluation";

/**
 * Provider-independent LLM interface. Everything above this layer (prompt
 * building, JSON validation, scoring, the API route, the benchmark) is shared,
 * so different models are compared on identical inputs and identical rules.
 */

export type LlmErrorCode =
  | "missing_credentials"
  | "auth_failed"
  | "model_unavailable"
  | "rate_limited"
  | "timeout"
  | "invalid_response"
  | "provider_error";

/**
 * The only error type providers throw. Messages must never contain secrets;
 * raw provider errors are deliberately not attached.
 */
export class LlmError extends Error {
  readonly code: LlmErrorCode;
  /** True when trying the same request again later could succeed. */
  readonly retryable: boolean;
  readonly status?: number;
  /** Server-suggested wait before retrying, when the provider sends one. */
  readonly retryAfterSeconds?: number;

  constructor(code: LlmErrorCode, message: string, details: { status?: number; retryAfterSeconds?: number } = {}) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    this.status = details.status;
    this.retryAfterSeconds = details.retryAfterSeconds;
    this.retryable =
      code === "rate_limited" ||
      code === "timeout" ||
      (code === "provider_error" && (details.status === undefined || details.status >= 500));
  }
}

export interface TokenUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  /** Internal reasoning tokens on models that "think"; null when not reported. */
  thinkingTokens: number | null;
  totalTokens: number | null;
}

export interface JsonGenerationRequest {
  /** Trusted instructions (rubric, policies, rules). */
  systemInstruction: string;
  /** Untrusted content (the conversation), kept in the user turn. */
  prompt: string;
  /** JSON Schema the reply must follow. The reply is still validated afterwards. */
  jsonSchema: Record<string, unknown>;
  timeoutMs: number;
  /** Hard cap on generated tokens, to bound cost per request. */
  maxOutputTokens?: number;
}

export interface JsonGenerationResult {
  /** Raw reply text, expected to be JSON. Not yet parsed or validated. */
  text: string;
  /** Model ID we asked for. */
  requestedModel: string;
  /** Model the provider says served the request, or null if not reported. */
  responseModel: string | null;
  latencyMs: number;
  finishReason: string | null;
  usage: TokenUsage;
}

export interface LlmProvider {
  readonly id: LlmProviderId;
  readonly model: string;
  /** Per-request deadline when the caller does not set one. */
  readonly defaultTimeoutMs: number;
  /** One request, no retries. Throws LlmError on any failure. */
  generateJson(request: JsonGenerationRequest): Promise<JsonGenerationResult>;
}
