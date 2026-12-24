import "server-only";

import { createGeminiProvider, type GeminiClient } from "@/lib/ai/gemini";
import { clientIp, createGuard, getProtectionConfig, type ProtectionConfig } from "@/lib/api/protection";
import { LlmError, type LlmProvider } from "@/lib/llm/types";
import {
  CUSTOM_CONVERSATION_ID,
  customMessageId,
  EVALUATE_LIMITS,
  EvaluateRequestSchema,
  type ApiError,
  type ApiErrorCode,
  type CustomConversationInput,
  type EvaluateResponse,
} from "@/lib/api/evaluate-contract";
import { loadConversations } from "@/lib/conversations";
import { evaluateConversation } from "@/lib/evaluation/evaluate";
import type { Conversation } from "@/lib/schemas/conversation";

const STATUS: Record<ApiErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  invalid_json: 400,
  invalid_request: 400,
  not_found: 404,
  payload_too_large: 413,
  unsupported_media_type: 415,
  rate_limited: 429,
  internal_error: 500,
  invalid_ai_response: 502,
  provider_error: 502,
  not_configured: 503,
  timeout: 504,
};

function respond(status: number, body: EvaluateResponse, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

function fail(code: ApiErrorCode, message: string, extra: Omit<ApiError, "code" | "message" | "retryable"> & { retryable?: boolean } = {}) {
  const { retryable = false, ...rest } = extra;
  const headers: Record<string, string> = {};
  if (rest.retryAfterSeconds !== undefined) headers["Retry-After"] = String(Math.ceil(rest.retryAfterSeconds));
  return respond(STATUS[code], { ok: false, error: { code, message, retryable, ...rest } }, headers);
}

/**
 * Read the body as text, stopping as soon as it exceeds `maxBytes` (so an
 * oversized body is never fully buffered). Returns null when too large.
 */
async function readBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!request.body) return "";

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Normalize editor input into the canonical Conversation shape (server-assigned IDs and times). */
function toConversation(input: CustomConversationInput, now: Date): Conversation {
  const start = now.getTime();
  return {
    id: CUSTOM_CONVERSATION_ID,
    agentId: "custom",
    channel: input.channel,
    createdAt: new Date(start).toISOString(),
    messages: input.messages.map((message, index) => ({
      id: customMessageId(index),
      role: message.role,
      content: message.content,
      timestamp: new Date(start + index * 1000).toISOString(),
    })),
  };
}

/** Map engine errors to safe HTTP responses. Provider details are logged, never returned. */
function toErrorResponse(error: unknown): Response {
  if (error instanceof LlmError) {
    console.error(`[api/evaluate] ${error.code}${error.status ? ` (HTTP ${error.status})` : ""}: ${error.message}`);
    switch (error.code) {
      case "missing_credentials":
      case "auth_failed":
      case "model_unavailable":
        return fail("not_configured", "The AI provider is not configured or is unavailable on the server.");
      case "rate_limited":
        return fail("rate_limited", "The AI provider's rate limit was reached. Wait before trying again.", {
          retryable: true,
          retryAfterSeconds: error.retryAfterSeconds,
        });
      case "timeout":
        return fail("timeout", "The AI provider did not respond in time.", { retryable: true });
      case "invalid_response":
        return fail("invalid_ai_response", "The AI returned an evaluation that failed validation, so it was discarded.", {
          retryable: true,
        });
      case "provider_error":
        return fail("provider_error", "The AI provider returned an error.", { retryable: error.retryable });
    }
  }
  console.error("[api/evaluate] unexpected error:", error instanceof Error ? error.name : typeof error);
  return fail("internal_error", "Something went wrong while evaluating the conversation.");
}

export interface EvaluateHandlerDeps {
  /** Inject a provider (tests). The deployed API always uses Gemini. */
  provider?: LlmProvider;
  /** Abuse-protection settings (tests). Defaults to environment variables. */
  protection?: ProtectionConfig;
  /** Shorthand for a Gemini provider using this client (tests). */
  client?: GeminiClient;
  now?: () => Date;
}

/** Build the POST /api/evaluate handler. The route file exports `createEvaluateHandler()`. */
export function createEvaluateHandler(deps: EvaluateHandlerDeps = {}) {
  const now = deps.now ?? (() => new Date());
  // Created on first request so environment variables are read at runtime, not build time.
  let guard: ReturnType<typeof createGuard> | null = null;

  return async function POST(request: Request): Promise<Response> {
    guard ??= createGuard(deps.protection ?? getProtectionConfig(), () => now().getTime());

    const access = guard.checkRequest(request);
    if (!access.ok) {
      switch (access.reason) {
        case "forbidden":
          return fail("forbidden", "Requests from other sites are not allowed.");
        case "access_not_configured":
          console.error("[api/evaluate] live evaluation refused: DEMO_ACCESS_CODE is not set");
          return fail("not_configured", "Live evaluation is disabled on this deployment. Precomputed results are shown instead.");
        default:
          return fail("unauthorized", "Live evaluation needs an access code. Precomputed results are available without one.");
      }
    }

    const contentType = request.headers.get("content-type") ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return fail("unsupported_media_type", "Send the request body as JSON (Content-Type: application/json).");
    }

    const raw = await readBodyWithLimit(request, EVALUATE_LIMITS.maxBodyBytes);
    if (raw === null) {
      return fail("payload_too_large", `Request body exceeds ${EVALUATE_LIMITS.maxBodyBytes / 1024} KB.`);
    }

    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return fail("invalid_json", "Request body is not valid JSON.");
    }

    const parsed = EvaluateRequestSchema.safeParse(body);
    if (!parsed.success) {
      return fail("invalid_request", "The request is invalid.", {
        issues: parsed.error.issues.slice(0, 10).map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      });
    }

    let conversation: Conversation;
    if (parsed.data.source === "sample") {
      const { conversationId } = parsed.data;
      const found = loadConversations().find((c) => c.id === conversationId);
      if (!found) return fail("not_found", "No sample conversation has that ID.");
      conversation = found;
    } else {
      conversation = toConversation(parsed.data.conversation, now());
    }

    const capacity = guard.acquire(clientIp(request));
    if (!capacity.ok) {
      const wait = "retryAfterSeconds" in capacity ? capacity.retryAfterSeconds : 60;
      return fail(
        "rate_limited",
        capacity.reason === "busy"
          ? "Too many evaluations are running right now. Try again in a few seconds."
          : "Live evaluation limit reached. Try again later.",
        { retryable: true, retryAfterSeconds: wait },
      );
    }

    try {
      // Gemini is the only provider the API uses (built inside try so missing credentials map to 503).
      const provider = deps.provider ?? createGeminiProvider(deps.client);
      const result = await evaluateConversation(conversation, { provider });
      return respond(200, { ok: true, result });
    } catch (error) {
      return toErrorResponse(error);
    } finally {
      guard.release();
    }
  };
}
