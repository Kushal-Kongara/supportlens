/**
 * OPT-IN: evaluate ONE synthetic conversation with the real Gemini API.
 * Makes one billable request. Not part of `npm run check`.
 *
 *   npm run evaluate:conversation -- conv_006          # readable report
 *   npm run evaluate:conversation -- conv_006 --json   # full EvaluationResult JSON
 *
 * Reads GEMINI_API_KEY and GEMINI_MODEL from the environment or .env.local.
 */
import { existsSync } from "node:fs";
import { GeminiError } from "@/lib/ai/gemini";
import { loadConversations } from "@/lib/conversations";
import { evaluateConversation } from "@/lib/evaluation/evaluate";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const asJson = args.includes("--json");
  const conversationId = args.find((a) => !a.startsWith("--"));
  const conversations = loadConversations();

  if (!conversationId) {
    console.error("Usage: npm run evaluate:conversation -- <conversationId> [--json]");
    console.error(`Available: ${conversations.map((c) => c.id).join(", ")}`);
    return 2;
  }

  const conversation = conversations.find((c) => c.id === conversationId);
  if (!conversation) {
    console.error(`Unknown conversation "${conversationId}". Available: ${conversations.map((c) => c.id).join(", ")}`);
    return 2;
  }

  try {
    const result = await evaluateConversation(conversation);

    if (asJson) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const m = result.metadata;
      console.log(`Conversation ${result.conversationId} (${conversation.channel})`);
      console.log(`Verdict: ${result.verdict.toUpperCase()}  |  Overall score: ${result.overallScore}\n`);
      for (const [criterion, score] of Object.entries(result.scores)) {
        console.log(`  ${criterion.padEnd(18)} ${String(score).padStart(3)}  ${result.rationales[criterion as keyof typeof result.rationales]}`);
      }
      console.log(`\nViolations (${result.violations.length}):`);
      for (const v of result.violations) {
        console.log(`  [${v.severity}] ${v.policyId} @ ${v.messageIds.join(", ")}: ${v.explanation}`);
      }
      console.log(`\nSummary: ${result.summary}\n\nCoaching:`);
      for (const tip of result.coaching) console.log(`  - ${tip}`);
      console.log(
        `\nprompt ${m.promptVersion} | requested ${m.requestedModel} → served ${m.responseModel ?? "(not reported)"} | ${m.latencyMs} ms | tokens in ${m.usage.inputTokens ?? "n/a"}, out ${m.usage.outputTokens ?? "n/a"}, thinking ${m.usage.thinkingTokens ?? "n/a"}, total ${m.usage.totalTokens ?? "n/a"}`,
      );
    }
  } catch (error) {
    if (error instanceof GeminiError) {
      console.error(`✗ ${error.code}${error.status ? ` (HTTP ${error.status})` : ""}: ${error.message}`);
      if (error.retryable) console.error(`  Retryable${error.retryAfterSeconds ? ` after ~${error.retryAfterSeconds}s` : ""}.`);
    } else {
      console.error("✗", error instanceof Error ? error.message : error);
    }
    return 1;
  }
  return 0;
}

main().then((code) => process.exit(code));
