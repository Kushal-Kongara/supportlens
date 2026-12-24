import { z } from "zod";
import { LlmError, type JsonGenerationResult, type LlmProvider } from "@/lib/llm/types";
import type { LlmProviderId } from "@/lib/schemas/evaluation";

const PROVIDER_LABEL: Record<LlmProviderId, string> = { gemini: "Gemini", ollama: "Ollama" };

/**
 * Ask any provider for JSON matching a Zod schema, then parse and validate it.
 * Shared by every provider so they are held to exactly the same output rules:
 * the model's promise to follow the schema is never trusted on its own.
 */
export async function generateStructuredWith<S extends z.ZodType>(
  provider: LlmProvider,
  request: { systemInstruction: string; prompt: string; timeoutMs?: number; maxOutputTokens?: number },
  schema: S,
): Promise<JsonGenerationResult & { provider: LlmProviderId; data: z.output<S> }> {
  if (!request.prompt.trim()) throw new TypeError("prompt must be a non-empty string");

  const jsonSchema: Record<string, unknown> = z.toJSONSchema(schema);
  delete jsonSchema.$schema; // meta field, not part of the response shape

  const result = await provider.generateJson({
    systemInstruction: request.systemInstruction,
    prompt: request.prompt,
    jsonSchema,
    timeoutMs: request.timeoutMs ?? provider.defaultTimeoutMs,
    maxOutputTokens: request.maxOutputTokens,
  });

  const label = PROVIDER_LABEL[provider.id];
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    throw new LlmError(
      "invalid_response",
      `${label} returned invalid JSON (finishReason: ${result.finishReason ?? "unknown"})`,
    );
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    throw new LlmError("invalid_response", `${label} JSON did not match the schema:\n${z.prettifyError(validated.error)}`);
  }
  return { ...result, provider: provider.id, data: validated.data };
}
