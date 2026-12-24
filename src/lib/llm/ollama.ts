import "server-only";
import { z } from "zod";
import { LlmError, type LlmProvider } from "@/lib/llm/types";

/**
 * Ollama provider: a model running locally (by default) through Ollama's HTTP API.
 * No API key, no per-token cost; conversation data stays on this machine unless
 * OLLAMA_BASE_URL points elsewhere.
 */

export const OLLAMA_DEFAULT_BASE_URL = "http://127.0.0.1:11434";
/** Our prompt is ~3,500 tokens before the reply; Ollama's default window is smaller. */
export const OLLAMA_DEFAULT_NUM_CTX = 16_384;
/** Local models are slower than hosted ones. */
export const OLLAMA_DEFAULT_TIMEOUT_MS = 120_000;

const OllamaEnvSchema = z.object({
  OLLAMA_MODEL: z.string().trim().min(1),
  OLLAMA_BASE_URL: z.url({ protocol: /^https?$/ }).default(OLLAMA_DEFAULT_BASE_URL),
  OLLAMA_NUM_CTX: z.coerce.number().int().min(4_096).max(131_072).default(OLLAMA_DEFAULT_NUM_CTX),
});

export interface OllamaConfig {
  model: string;
  baseUrl: string;
  numCtx: number;
}

export function getOllamaConfig(env: Record<string, string | undefined> = process.env): OllamaConfig {
  const blankToUndefined = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);
  const result = OllamaEnvSchema.safeParse({
    OLLAMA_MODEL: env.OLLAMA_MODEL,
    OLLAMA_BASE_URL: blankToUndefined(env.OLLAMA_BASE_URL),
    OLLAMA_NUM_CTX: blankToUndefined(env.OLLAMA_NUM_CTX),
  });
  if (!result.success) {
    const fields = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new LlmError(
      "missing_credentials",
      `Missing or invalid environment variable(s): ${fields.join(", ")}. Set them in .env.local (see .env.example).`,
    );
  }
  return {
    model: result.data.OLLAMA_MODEL,
    baseUrl: result.data.OLLAMA_BASE_URL.replace(/\/+$/, ""),
    numCtx: result.data.OLLAMA_NUM_CTX,
  };
}

/** Base URL without any user:password part, safe to show in errors. */
function displayUrl(baseUrl: string): string {
  const url = new URL(baseUrl);
  url.username = "";
  url.password = "";
  return url.origin;
}

const OllamaChatResponseSchema = z.object({
  model: z.string().optional(),
  message: z.object({ content: z.string() }),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().int().nonnegative().optional(),
  eval_count: z.number().int().nonnegative().optional(),
});

/** Conservative token estimate (about 3 characters per token) for a pre-flight check. */
const estimateTokens = (text: string) => Math.ceil(text.length / 3);

export function createOllamaProvider(
  env: Record<string, string | undefined> = process.env,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): LlmProvider {
  const config = getOllamaConfig(env);
  const where = displayUrl(config.baseUrl);

  return {
    id: "ollama",
    model: config.model,
    defaultTimeoutMs: OLLAMA_DEFAULT_TIMEOUT_MS,

    async generateJson({ systemInstruction, prompt, jsonSchema, timeoutMs, maxOutputTokens }) {
      // Ollama silently drops the start of prompts longer than num_ctx; refuse instead.
      if (estimateTokens(systemInstruction + prompt) > config.numCtx) {
        throw new LlmError(
          "invalid_response",
          `Prompt is too long for OLLAMA_NUM_CTX=${config.numCtx}; raise it so the prompt is not truncated.`,
        );
      }

      const started = performance.now();
      let response: Response;
      try {
        response = await fetchImpl(`${config.baseUrl}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(timeoutMs),
          body: JSON.stringify({
            model: config.model,
            stream: false,
            format: jsonSchema,
            messages: [
              { role: "system", content: systemInstruction },
              { role: "user", content: prompt },
            ],
            options: { num_ctx: config.numCtx, ...(maxOutputTokens ? { num_predict: maxOutputTokens } : {}) },
          }),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        if (name === "TimeoutError" || name === "AbortError") {
          throw new LlmError("timeout", `Ollama request timed out after ${timeoutMs} ms`);
        }
        throw new LlmError(
          "model_unavailable",
          `Ollama is not reachable at ${where}. Start it with "ollama serve" or check OLLAMA_BASE_URL.`,
        );
      }

      let body: unknown;
      try {
        body = await response.json();
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") {
          throw new LlmError("timeout", `Ollama request timed out after ${timeoutMs} ms`);
        }
        body = null;
      }

      if (!response.ok) {
        const detail = String((body as { error?: unknown } | null)?.error ?? response.statusText).slice(0, 300);
        if (response.status === 404) {
          throw new LlmError(
            "model_unavailable",
            `Ollama model "${config.model}" not found; pull it with "ollama pull ${config.model}": ${detail}`,
            { status: 404 },
          );
        }
        throw new LlmError("provider_error", `Ollama request failed (HTTP ${response.status}): ${detail}`, {
          status: response.status,
        });
      }

      const parsed = OllamaChatResponseSchema.safeParse(body);
      if (!parsed.success || !parsed.data.message.content.trim()) {
        throw new LlmError("invalid_response", "Ollama returned no message content");
      }
      const data = parsed.data;

      const input = data.prompt_eval_count ?? null;
      if (input !== null && input >= config.numCtx) {
        throw new LlmError(
          "invalid_response",
          `Ollama used the full context window (${input} of ${config.numCtx} tokens); the prompt was probably truncated.`,
        );
      }
      const output = data.eval_count ?? null;

      return {
        text: data.message.content,
        requestedModel: config.model,
        responseModel: data.model ?? null,
        latencyMs: Math.round(performance.now() - started),
        finishReason: data.done_reason ?? null,
        usage: {
          inputTokens: input,
          outputTokens: output,
          thinkingTokens: null,
          totalTokens: input !== null && output !== null ? input + output : null,
        },
      };
    },
  };
}
