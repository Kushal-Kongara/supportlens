import "server-only";

import {
  GoogleGenAI,
  type GenerateContentConfig,
  type GenerateContentParameters,
  type GenerateContentResponse,
  type GenerateContentResponseUsageMetadata,
  type Model,
} from "@google/genai";
import { z } from "zod";
import { LlmError, type LlmErrorCode, type LlmProvider, type TokenUsage } from "@/lib/llm/types";

export type { TokenUsage } from "@/lib/llm/types";

/** Default per-request deadline. Generous for small prompts; callers can override. */
export const DEFAULT_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export type GeminiErrorCode = LlmErrorCode;

/**
 * The only error type this module throws for provider problems: an LlmError, so
 * callers can handle every provider the same way.
 * Messages are scrubbed of API keys; the raw SDK error is deliberately not attached.
 */
export class GeminiError extends LlmError {
  constructor(
    code: GeminiErrorCode,
    message: string,
    details: { status?: number; retryAfterSeconds?: number } = {},
  ) {
    super(code, message, details);
    this.name = "GeminiError";
  }
}

const MAX_MESSAGE_LENGTH = 500;

/** Remove anything that looks like an API key from text that may be shown or logged. */
export function redactSecrets(text: string, secret?: string): string {
  let result = secret ? text.split(secret).join("[REDACTED]") : text;
  result = result.replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED]");
  result = result.replace(/([?&]key=)[^&\s"']+/gi, "$1[REDACTED]");
  return result.length > MAX_MESSAGE_LENGTH ? `${result.slice(0, MAX_MESSAGE_LENGTH)}…` : result;
}

/** Parse Google's RetryInfo hint, e.g. "retryDelay": "17s". */
function parseRetryDelaySeconds(text: string): number | undefined {
  const match = text.match(/"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/);
  return match ? Number(match[1]) : undefined;
}

/** Map any thrown value (SDK ApiError, network error, abort) to a GeminiError. */
export function toGeminiError(error: unknown, secret?: string): GeminiError {
  if (error instanceof GeminiError) return error;

  const raw = error instanceof Error ? error.message : String(error);
  const message = redactSecrets(raw, secret);
  const status =
    typeof (error as { status?: unknown } | null)?.status === "number"
      ? (error as { status: number }).status
      : undefined;
  const name = error instanceof Error ? error.name : "";

  if (name === "AbortError" || name === "TimeoutError" || status === 408) {
    return new GeminiError("timeout", `Gemini request timed out: ${message}`, { status });
  }
  if (status === 429) {
    return new GeminiError("rate_limited", `Gemini rate limit or quota exceeded: ${message}`, {
      status,
      retryAfterSeconds: parseRetryDelaySeconds(raw),
    });
  }
  if (status === 401 || status === 403 || (status === 400 && /api[ _]?key/i.test(raw))) {
    return new GeminiError("auth_failed", `Gemini rejected the credentials; check GEMINI_API_KEY: ${message}`, {
      status,
    });
  }
  if (status === 404) {
    return new GeminiError("model_unavailable", `Gemini model or endpoint not found; check GEMINI_MODEL: ${message}`, {
      status,
    });
  }
  return new GeminiError("provider_error", `Gemini request failed: ${message}`, { status });
}

// ---------------------------------------------------------------------------
// Configuration and client
// ---------------------------------------------------------------------------

const GeminiEnvSchema = z.object({
  GEMINI_API_KEY: z.string().trim().min(1),
  GEMINI_MODEL: z.string().trim().min(1),
});

export interface GeminiConfig {
  apiKey: string;
  model: string;
}

/**
 * Read and validate Gemini settings. Read at call time (not import time) so the
 * app builds without credentials. Error messages name variables, never values.
 */
export function getGeminiConfig(env: Record<string, string | undefined> = process.env): GeminiConfig {
  const result = GeminiEnvSchema.safeParse({
    GEMINI_API_KEY: env.GEMINI_API_KEY,
    GEMINI_MODEL: env.GEMINI_MODEL,
  });
  if (!result.success) {
    const missing = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))];
    throw new GeminiError(
      "missing_credentials",
      `Missing environment variable(s): ${missing.join(", ")}. Set them in .env.local (see .env.example).`,
    );
  }
  return { apiKey: result.data.GEMINI_API_KEY, model: result.data.GEMINI_MODEL };
}

/**
 * The minimal surface SupportLens needs from Gemini. Implemented with closures so
 * the API key is not reachable by logging or serializing the client, and easy to
 * replace with a fake in tests.
 */
export interface GeminiClient {
  readonly model: string;
  generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
  getModel(model: string, signal?: AbortSignal): Promise<Model>;
  listModels(): Promise<Model[]>;
}

export function createGeminiClient(env: Record<string, string | undefined> = process.env): GeminiClient {
  const { apiKey, model } = getGeminiConfig(env);
  // attempts: 1 = no automatic retries. Retries multiply cost; callers decide.
  const ai = new GoogleGenAI({ apiKey, httpOptions: { retryOptions: { attempts: 1 } } });
  const scrub = (error: unknown): never => {
    throw toGeminiError(error, apiKey);
  };

  return {
    model,
    generateContent: (params) => ai.models.generateContent(params).catch(scrub),
    getModel: (name, signal) => ai.models.get({ model: name, config: { abortSignal: signal } }).catch(scrub),
    listModels: async () => {
      try {
        const models: Model[] = [];
        for await (const m of await ai.models.list()) models.push(m);
        return models;
      } catch (error) {
        return scrub(error);
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface GenerateOptions {
  systemInstruction?: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Inject a client (tests, custom config). Defaults to one built from env. */
  client?: GeminiClient;
}

export interface GenerateResult {
  text: string;
  /** Model ID we asked for (GEMINI_MODEL or the injected client's model). */
  requestedModel: string;
  /**
   * Model version the provider says actually served the request, or null if it
   * did not say. Kept separate from requestedModel so benchmarks can detect
   * aliases resolving to different versions over time.
   */
  responseModel: string | null;
  latencyMs: number;
  finishReason: string | null;
  usage: TokenUsage;
}

function toUsage(meta: GenerateContentResponseUsageMetadata | undefined): TokenUsage {
  return {
    inputTokens: meta?.promptTokenCount ?? null,
    outputTokens: meta?.candidatesTokenCount ?? null,
    thinkingTokens: meta?.thoughtsTokenCount ?? null,
    totalTokens: meta?.totalTokenCount ?? null,
  };
}

/** Run `task` with a deadline. On timeout, aborts the request and rejects with GeminiError("timeout"). */
async function withTimeout<T>(task: (signal: AbortSignal) => Promise<T>, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new GeminiError("timeout", `Gemini request timed out after ${timeoutMs} ms`));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([task(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function runGeneration(
  prompt: string,
  options: GenerateOptions,
  extraConfig: GenerateContentConfig,
): Promise<GenerateResult> {
  if (!prompt.trim()) throw new TypeError("prompt must be a non-empty string");

  const client = options.client ?? createGeminiClient();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const started = performance.now();

  let response: GenerateContentResponse;
  try {
    response = await withTimeout(
      (signal) =>
        client.generateContent({
          model: client.model,
          contents: prompt,
          config: {
            systemInstruction: options.systemInstruction,
            temperature: options.temperature,
            maxOutputTokens: options.maxOutputTokens,
            ...extraConfig,
            abortSignal: signal,
          },
        }),
      timeoutMs,
    );
  } catch (error) {
    throw toGeminiError(error);
  }

  const latencyMs = Math.round(performance.now() - started);
  const finishReason = response.candidates?.[0]?.finishReason ?? null;
  const text = response.text;

  if (!text?.trim()) {
    const blockReason = response.promptFeedback?.blockReason;
    throw new GeminiError(
      "invalid_response",
      `Gemini returned no text (${blockReason ? `prompt blocked: ${blockReason}` : `finishReason: ${finishReason ?? "unknown"}`})`,
    );
  }

  return {
    text,
    requestedModel: client.model,
    responseModel: response.modelVersion ?? null,
    latencyMs,
    finishReason,
    usage: toUsage(response.usageMetadata),
  };
}

/** Send a prompt and return the response text with model, latency and token usage. */
export function generateText(prompt: string, options: GenerateOptions = {}): Promise<GenerateResult> {
  return runGeneration(prompt, options, {});
}

/** Ask for JSON constrained by a JSON Schema; returns the raw text, not yet validated. */
export function generateJson(
  prompt: string,
  jsonSchema: Record<string, unknown>,
  options: GenerateOptions = {},
): Promise<GenerateResult> {
  return runGeneration(prompt, options, { responseMimeType: "application/json", responseJsonSchema: jsonSchema });
}

/**
 * Gemini as a provider for the shared evaluation pipeline. No temperature override;
 * the caller may cap output tokens.
 */
export function createGeminiProvider(client: GeminiClient = createGeminiClient()): LlmProvider {
  return {
    id: "gemini",
    model: client.model,
    defaultTimeoutMs: 60_000,
    generateJson: (request) =>
      generateJson(request.prompt, request.jsonSchema, {
        client,
        systemInstruction: request.systemInstruction,
        timeoutMs: request.timeoutMs,
        maxOutputTokens: request.maxOutputTokens,
      }),
  };
}

/**
 * Ask for JSON matching a Zod schema, then parse and validate it.
 * The schema is sent to Gemini as JSON Schema, but the reply is still checked:
 * the model's promise to follow the schema is not trusted on its own.
 */
export async function generateStructured<S extends z.ZodType>(
  prompt: string,
  schema: S,
  options: GenerateOptions = {},
): Promise<GenerateResult & { data: z.output<S> }> {
  const jsonSchema: Record<string, unknown> = z.toJSONSchema(schema);
  delete jsonSchema.$schema; // meta field, not part of the response shape

  const result = await generateJson(prompt, jsonSchema, options);

  let parsed: unknown;
  try {
    parsed = JSON.parse(result.text);
  } catch {
    throw new GeminiError(
      "invalid_response",
      `Gemini returned invalid JSON (finishReason: ${result.finishReason ?? "unknown"})`,
    );
  }

  const validated = schema.safeParse(parsed);
  if (!validated.success) {
    throw new GeminiError("invalid_response", `Gemini JSON did not match the schema:\n${z.prettifyError(validated.error)}`);
  }
  return { ...result, data: validated.data };
}

export interface ModelInfo {
  name: string;
  displayName: string | null;
  inputTokenLimit: number | null;
  outputTokenLimit: number | null;
}

/** Confirm the configured model exists for this key and supports generateContent. */
export async function checkModelSupport(
  options: { client?: GeminiClient; timeoutMs?: number } = {},
): Promise<ModelInfo> {
  const client = options.client ?? createGeminiClient();
  let model: Model;
  try {
    model = await withTimeout(
      (signal) => client.getModel(client.model, signal),
      options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    );
  } catch (error) {
    throw toGeminiError(error);
  }

  const actions = model.supportedActions ?? [];
  if (!actions.includes("generateContent")) {
    throw new GeminiError(
      "model_unavailable",
      `Model "${client.model}" does not support generateContent (supports: ${actions.join(", ") || "none listed"})`,
    );
  }
  return {
    name: model.name ?? client.model,
    displayName: model.displayName ?? null,
    inputTokenLimit: model.inputTokenLimit ?? null,
    outputTokenLimit: model.outputTokenLimit ?? null,
  };
}
