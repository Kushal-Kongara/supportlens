/**
 * OPT-IN: benchmark the evaluator against the golden dataset with the real Gemini API.
 * One billable request per case. Not part of `npm run check`.
 *
 *   npm run benchmark                                  # show the plan; makes no API calls
 *   npm run benchmark -- --yes                         # run all cases
 *   npm run benchmark -- --yes --cases gold_006,gold_014
 *   npm run benchmark -- --yes --json > report.json    # full report as JSON
 *   npm run benchmark -- --yes --provider ollama --model llama3.1:8b   # local model, no API cost
 *
 * Provider and model default to LLM_PROVIDER and GEMINI_MODEL / OLLAMA_MODEL.
 *
 * Reads GEMINI_API_KEY and GEMINI_MODEL from the environment or .env.local.
 */
import { existsSync } from "node:fs";
import { LlmError } from "@/lib/llm/types";
import type { BenchmarkReport, Summary } from "@/lib/benchmark/metrics";
import { runBenchmark } from "@/lib/benchmark/run";
import { createProviderFromEnv } from "@/lib/llm/provider";
import { loadGoldenDataset } from "@/lib/golden";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");

const pct = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const num = (value: number | null) => (value === null ? "n/a" : Math.round(value).toLocaleString("en-US"));

function printSummary(title: string, note: string, s: Summary): void {
  console.log(`\n${title}: ${s.cases} cases (${s.completed} completed, ${s.errors} errors). ${note}`);
  if (s.completed === 0) return console.log("  No completed cases.");
  const v = s.violations;
  console.log(`  Verdict accuracy   ${pct(s.verdict.accuracy)}  (${s.verdict.correct}/${s.completed})`);
  console.log(`  Violation precision ${pct(v.precision)}  recall ${pct(v.recall)}  F1 ${pct(v.f1)}  (TP ${v.truePositives}, FP ${v.falsePositives}, FN ${v.falseNegatives})`);
  console.log(`  Evidence match     ${pct(v.evidenceMatchRate)} of true positives cite a golden evidence message`);
  if (s.latencyMs) {
    console.log(`  Latency            mean ${num(s.latencyMs.mean)} ms, median ${num(s.latencyMs.median)} ms, max ${num(s.latencyMs.max)} ms`);
  }
  const t = s.tokens;
  console.log(`  Tokens             total ${num(t.total)} (in ${num(t.input)}, out ${num(t.output)}, thinking ${num(t.thinking)}), mean ${num(t.meanTotal)} per case${t.unreported ? `, ${t.unreported} unreported` : ""}`);
}

function printReport(r: BenchmarkReport): void {
  console.log(`\nDataset ${r.datasetVersion} | prompt ${r.promptVersion ?? "n/a"} | provider ${r.provider ?? "n/a"} | requested ${r.requestedModel ?? "n/a"} | served ${r.servedModels.join(", ") || "n/a"}`);
  printSummary("Human-reviewed", "These labels are checked: use these numbers.", r.humanReviewed);
  printSummary("Provisional", "Labels pending human review: indicative only.", r.provisional);
  if (r.humanReviewed.cases + r.provisional.cases < 30) {
    console.log("\nSmall sample: a single case moves these percentages a lot. Do not compare models on this alone.");
  }

  console.log("\nPer case:");
  for (const c of r.cases) {
    const mark = c.verdictCorrect ? "✓" : "✗";
    const review = c.reviewStatus === "human_reviewed" ? "reviewed" : "pending ";
    const diff = [
      c.falseNegatives.length ? `missed ${c.falseNegatives.join(",")}` : "",
      c.falsePositives.length ? `extra ${c.falsePositives.join(",")}` : "",
    ].filter(Boolean).join("; ");
    console.log(
      `  ${mark} ${c.caseId} ${review} expected ${c.expectedVerdicts.join("|").padEnd(22)} got ${c.predictedVerdict.padEnd(17)} ${String(c.latencyMs).padStart(6)} ms ${diff}`,
    );
  }
  for (const e of r.errors) console.log(`  ! ${e.caseId} error: ${e.message}`);
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  /** Value of --name=value or --name value. */
  const flag = (name: string): string | undefined => {
    const arg = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    return arg ? (arg.split("=")[1] ?? args[args.indexOf(arg) + 1]) : undefined;
  };
  const caseIds = flag("cases")?.split(",").filter(Boolean);
  const providerName = flag("provider") ?? (process.env.LLM_PROVIDER?.trim() || "gemini");
  const model = flag("model") ?? (providerName === "ollama" ? process.env.OLLAMA_MODEL : process.env.GEMINI_MODEL);
  const dataset = loadGoldenDataset();
  const count = caseIds?.length ?? dataset.cases.length;

  if (!args.includes("--yes")) {
    const cost = providerName === "ollama" ? "local, no API cost" : "billed";
    console.log(`Benchmark plan: ${count} golden cases from ${dataset.version}, one live ${providerName} request each (${cost}).`);
    console.log(`Model: ${model || "(not set)"}. Requests run one at a time, with no retries.`);
    console.log("Nothing was sent. Re-run with --yes to start.");
    return 0;
  }

  try {
    const report = await runBenchmark({
      provider: createProviderFromEnv(process.env, { provider: providerName, model }),
      caseIds,
      onCase: args.includes("--json")
        ? undefined
        : (id, outcome, i, total) => console.error(`[${i + 1}/${total}] ${id} ${outcome}`),
    });
    if (args.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else printReport(report);
    return report.errors.length > 0 ? 1 : 0;
  } catch (error) {
    if (error instanceof LlmError) console.error(`✗ Run stopped: ${error.code}: ${error.message}`);
    else console.error("✗", error instanceof Error ? error.message : error);
    return 1;
  }
}

main().then((code) => process.exit(code));
