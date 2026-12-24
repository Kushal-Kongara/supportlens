import "server-only";

import { GeminiError, type GeminiClient } from "@/lib/ai/gemini";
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
  if (error instanceof GeminiError) {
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
  /** Inject a Gemini client (tests). Defaults to one built from server env. */
  client?: GeminiClient;
  now?: () => Date;
}

/** Build the POST /api/evaluate handler. The route file exports `createEvaluateHandler()`. */
export function createEvaluateHandler(deps: EvaluateHandlerDeps = {}) {
  const now = deps.now ?? (() => new Date());

  return async function POST(request: Request): Promise<Response> {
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

    try {
      const result = await evaluateConversation(conversation, { client: deps.client });
      return respond(200, { ok: true, result });
    } catch (error) {
      return toErrorResponse(error);
    }
  };
}
