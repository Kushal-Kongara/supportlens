/**
 * The /api/evaluate contract, shared by the route handler and the browser.
 * Must stay browser-safe: pure Zod and schemas only, no server-only imports.
 */
import { z } from "zod";
import { ChannelSchema, RoleSchema } from "@/lib/schemas/conversation";
import { EvaluationResultSchema } from "@/lib/schemas/evaluation";

/** Bounds on what one request may send to the model (cost and abuse control). */
export const EVALUATE_LIMITS = {
  maxBodyBytes: 64 * 1024,
  minMessages: 2,
  maxMessages: 40,
  maxMessageChars: 2_000,
  maxTotalChars: 20_000,
} as const;

export const CUSTOM_CONVERSATION_ID = "custom";

/** IDs the server assigns to custom messages, by position: 0 → "msg_001". */
export function customMessageId(index: number): string {
  return `msg_${String(index + 1).padStart(3, "0")}`;
}

export const CustomMessageInputSchema = z.strictObject({
  role: RoleSchema,
  content: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(EVALUATE_LIMITS.maxMessageChars, `Messages are limited to ${EVALUATE_LIMITS.maxMessageChars} characters`),
});

export const CustomConversationInputSchema = z
  .strictObject({
    channel: ChannelSchema,
    messages: z
      .array(CustomMessageInputSchema)
      .min(EVALUATE_LIMITS.minMessages, `Add at least ${EVALUATE_LIMITS.minMessages} messages`)
      .max(EVALUATE_LIMITS.maxMessages, `Conversations are limited to ${EVALUATE_LIMITS.maxMessages} messages`),
  })
  .superRefine((conversation, ctx) => {
    const total = conversation.messages.reduce((sum, m) => sum + m.content.length, 0);
    if (total > EVALUATE_LIMITS.maxTotalChars) {
      ctx.addIssue({
        code: "custom",
        path: ["messages"],
        message: `Conversations are limited to ${EVALUATE_LIMITS.maxTotalChars} characters in total`,
      });
    }
    for (const role of ["customer", "agent"] as const) {
      if (!conversation.messages.some((m) => m.role === role)) {
        ctx.addIssue({ code: "custom", path: ["messages"], message: `Include at least one ${role} message` });
      }
    }
  });

export const EvaluateRequestSchema = z.discriminatedUnion("source", [
  z.strictObject({ source: z.literal("sample"), conversationId: z.string().trim().min(1).max(100) }),
  z.strictObject({ source: z.literal("custom"), conversation: CustomConversationInputSchema }),
]);

/** Request header carrying the demo access code for live evaluations. */
export const ACCESS_CODE_HEADER = "x-supportlens-access-code";

export const ApiErrorCodeSchema = z.enum([
  "unauthorized",
  "forbidden",
  "unsupported_media_type",
  "payload_too_large",
  "invalid_json",
  "invalid_request",
  "not_found",
  "not_configured",
  "rate_limited",
  "timeout",
  "invalid_ai_response",
  "provider_error",
  "internal_error",
]);

export const ApiErrorSchema = z.object({
  code: ApiErrorCodeSchema,
  /** Safe, user-facing text. Never contains provider internals. */
  message: z.string(),
  retryable: z.boolean(),
  retryAfterSeconds: z.number().optional(),
  issues: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
});

export const EvaluateResponseSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), result: EvaluationResultSchema }),
  z.object({ ok: z.literal(false), error: ApiErrorSchema }),
]);

export type CustomConversationInput = z.infer<typeof CustomConversationInputSchema>;
export type EvaluateRequest = z.infer<typeof EvaluateRequestSchema>;
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;
export type ApiError = z.infer<typeof ApiErrorSchema>;
export type EvaluateResponse = z.infer<typeof EvaluateResponseSchema>;
