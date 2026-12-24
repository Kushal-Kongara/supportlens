import "server-only";
import { createGeminiClient, createGeminiProvider, type GeminiClient } from "@/lib/ai/gemini";
import { createOllamaProvider } from "@/lib/llm/ollama";
import { LlmError, type LlmProvider } from "@/lib/llm/types";
import { LlmProviderIdSchema, type LlmProviderId } from "@/lib/schemas/evaluation";

type Env = Record<string, string | undefined>;

/**
 * Build the provider named by LLM_PROVIDER (default "gemini"). `override` lets a
 * caller such as the benchmark CLI pick a provider and model explicitly.
 * This is a fixed choice per process: there is no automatic routing.
 */
export function createProviderFromEnv(
  env: Env = process.env,
  override: { provider?: string; model?: string } = {},
): LlmProvider {
  const requested = override.provider ?? env.LLM_PROVIDER?.trim() ?? "gemini";
  const parsed = LlmProviderIdSchema.safeParse(requested || "gemini");
  if (!parsed.success) {
    throw new LlmError(
      "missing_credentials",
      `Unknown LLM provider "${requested}". Use one of: ${LlmProviderIdSchema.options.join(", ")}.`,
    );
  }
  const id: LlmProviderId = parsed.data;
  switch (id) {
    case "gemini":
      return createGeminiProvider(createGeminiClient(override.model ? { ...env, GEMINI_MODEL: override.model } : env));
    case "ollama":
      return createOllamaProvider(override.model ? { ...env, OLLAMA_MODEL: override.model } : env);
  }
}

/** The provider for one call: an explicit provider, a Gemini client (tests), or the environment. */
export function resolveProvider(options: { provider?: LlmProvider; client?: GeminiClient }): LlmProvider {
  if (options.provider) return options.provider;
  if (options.client) return createGeminiProvider(options.client);
  return createProviderFromEnv();
}
