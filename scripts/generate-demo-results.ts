/**
 * OPT-IN: generate the precomputed demo results with the real Gemini API.
 * One billed request per sample conversation. Not part of `npm run check`.
 *
 *   npm run generate:demo-results                       # show the plan; sends nothing
 *   npm run generate:demo-results -- --yes              # all sample conversations
 *   npm run generate:demo-results -- --yes --only conv_014,conv_016   # (re)generate some, keep the rest
 *
 * Requests run one at a time with no retries. Failed conversations are reported and
 * left out; re-run them with --only.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createGeminiProvider } from "@/lib/ai/gemini";
import { loadConversations } from "@/lib/conversations";
import { parseDemoResults } from "@/lib/demo-results";
import { evaluateConversation } from "@/lib/evaluation/evaluate";
import { LlmError } from "@/lib/llm/types";
import type { EvaluationResult } from "@/lib/schemas/evaluation";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const OUTPUT = "src/data/demo-results.json";

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const onlyArg = args.find((a) => a === "--only" || a.startsWith("--only="));
  const only = onlyArg ? (onlyArg.split("=")[1] ?? args[args.indexOf(onlyArg) + 1] ?? "").split(",").filter(Boolean) : null;
  const conversations = loadConversations().filter((c) => !only || only.includes(c.id));
  if (only && conversations.length !== only.length) {
    console.error(`Unknown conversation ID in --only: ${only.join(", ")}`);
    return 2;
  }

  if (!args.includes("--yes")) {
    console.log(`Plan: ${conversations.length} live Gemini requests (billed), model ${process.env.GEMINI_MODEL || "(GEMINI_MODEL not set)"}.`);
    console.log("Nothing was sent. Re-run with --yes to start.");
    return 0;
  }

  const existing = parseDemoResults(JSON.parse(readFileSync(OUTPUT, "utf8"))).byConversation;
  const results: Record<string, EvaluationResult> = only ? { ...existing } : {};
  const provider = createGeminiProvider();
  const failed: string[] = [];

  for (const [index, conversation] of conversations.entries()) {
    try {
      const result = await evaluateConversation(conversation, { provider });
      results[conversation.id] = result;
      console.error(`[${index + 1}/${conversations.length}] ${conversation.id} ${result.verdict} (${result.overallScore})`);
    } catch (error) {
      failed.push(conversation.id);
      const message = error instanceof LlmError ? `${error.code}: ${error.message}` : String(error);
      console.error(`[${index + 1}/${conversations.length}] ${conversation.id} FAILED ${message}`);
      if (error instanceof LlmError && ["missing_credentials", "auth_failed", "model_unavailable"].includes(error.code)) break;
    }
  }

  const order = loadConversations().map((c) => c.id);
  const output = {
    generatedAt: new Date().toISOString(),
    results: order.filter((id) => results[id]).map((id) => results[id]),
  };
  parseDemoResults(output); // validate before writing
  writeFileSync(OUTPUT, `${JSON.stringify(output, null, 2)}\n`);
  console.log(`Wrote ${output.results.length} results to ${OUTPUT}.${failed.length ? ` Failed: ${failed.join(", ")}.` : ""}`);
  return failed.length ? 1 : 0;
}

main().then((code) => process.exit(code));
