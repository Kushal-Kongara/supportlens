/**
 * OPT-IN smoke test against the real Gemini API. Makes up to 2 small billable
 * requests (plus a free model lookup). Not part of `npm run check`.
 *
 *   npm run smoke:gemini                     # verify model + text + JSON
 *   npm run smoke:gemini -- --list-models    # list models your key can use (no generation)
 *
 * Reads GEMINI_API_KEY and GEMINI_MODEL from the environment or .env.local.
 * Never prints the API key.
 */
import { existsSync } from "node:fs";
import { z } from "zod";
import {
  checkModelSupport,
  createGeminiClient,
  GeminiError,
  generateStructured,
  generateText,
  type GenerateResult,
  type TokenUsage,
} from "@/lib/ai/gemini";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const formatUsage = (u: TokenUsage) =>
  `input ${u.inputTokens ?? "n/a"}, output ${u.outputTokens ?? "n/a"}, thinking ${u.thinkingTokens ?? "n/a"}, total ${u.totalTokens ?? "n/a"}`;

const formatModels = (r: GenerateResult) =>
  `requested ${r.requestedModel} → served ${r.responseModel ?? "(not reported)"}`;

async function listModels() {
  const client = createGeminiClient({ ...process.env, GEMINI_MODEL: process.env.GEMINI_MODEL || "(not set)" });
  const models = (await client.listModels()).filter((m) => m.supportedActions?.includes("generateContent"));
  console.log(`Models supporting generateContent for this key (${models.length}):\n`);
  for (const m of models) {
    console.log(`  ${m.name?.replace(/^models\//, "")}  —  ${m.displayName ?? ""}  (in ${m.inputTokenLimit ?? "?"} / out ${m.outputTokenLimit ?? "?"} tokens)`);
  }
  console.log("\nThe API does not report pricing or free-tier eligibility. Check Google's pricing page before choosing.");
}

async function smoke() {
  const client = createGeminiClient();
  console.log(`GEMINI_API_KEY: set (value hidden)\nGEMINI_MODEL:   ${client.model}\n`);

  const info = await checkModelSupport({ client });
  console.log(`✓ Model available: ${info.name} (${info.displayName ?? "no display name"}), supports generateContent`);

  const text = await generateText("Reply with exactly the word: pong", { client, temperature: 0 });
  console.log(`✓ Text: "${text.text.trim()}" | ${formatModels(text)} | ${text.latencyMs} ms | ${formatUsage(text.usage)}`);

  const ColorPalette = z.object({
    colors: z
      .array(z.object({ name: z.string().min(1), hex: z.string().regex(/^#[0-9A-Fa-f]{6}$/) }))
      .length(3),
  });
  const structured = await generateStructured(
    "List the three primary colors of the RYB color model with a representative hex code for each.",
    ColorPalette,
    { client, temperature: 0 },
  );
  console.log(`✓ Structured JSON validated: ${JSON.stringify(structured.data)}`);
  console.log(`  ${formatModels(structured)} | ${structured.latencyMs} ms | ${formatUsage(structured.usage)}`);
  console.log("\nSmoke test passed");
}

(process.argv.includes("--list-models") ? listModels() : smoke()).catch((error: unknown) => {
  if (error instanceof GeminiError) {
    console.error(`✗ ${error.code}${error.status ? ` (HTTP ${error.status})` : ""}: ${error.message}`);
    if (error.retryable) {
      console.error(`  Retryable${error.retryAfterSeconds ? ` after ~${error.retryAfterSeconds}s` : ""}.`);
    }
  } else {
    console.error("✗ Unexpected error:", error instanceof Error ? error.message : error);
  }
  process.exit(1);
});
