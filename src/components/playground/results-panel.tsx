"use client";

import type { Ref } from "react";
import { SeverityBadge, VERDICT_LABEL, VerdictBadge } from "@/components/ui/badges";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { determineVerdict, NEEDS_IMPROVEMENT_THRESHOLD, PASS_THRESHOLD } from "@/lib/evaluation/scoring";
import type { EvaluationResult, LlmProviderId } from "@/lib/schemas/evaluation";
import type { Policy } from "@/lib/schemas/policy";

const number = new Intl.NumberFormat("en-US");

const PROVIDER_LABEL: Record<LlmProviderId, string> = { gemini: "Google Gemini", ollama: "Ollama (local)" };

/** Where the score sits relative to the real verdict thresholds. */
function ThresholdScale({ score }: { score: number }) {
  return (
    <div>
      <div className="relative h-2.5 overflow-hidden rounded-full" aria-hidden="true">
        <div className="absolute inset-y-0 left-0 bg-fail-wash" style={{ width: `${NEEDS_IMPROVEMENT_THRESHOLD}%` }} />
        <div
          className="absolute inset-y-0 bg-caution-wash"
          style={{ left: `${NEEDS_IMPROVEMENT_THRESHOLD}%`, width: `${PASS_THRESHOLD - NEEDS_IMPROVEMENT_THRESHOLD}%` }}
        />
        <div className="absolute inset-y-0 right-0 bg-pass-wash" style={{ width: `${100 - PASS_THRESHOLD}%` }} />
      </div>
      <div className="relative h-0" aria-hidden="true">
        <div className="absolute -top-4 h-6 w-0.5 -translate-x-1/2 rounded bg-ink" style={{ left: `${score}%` }} />
      </div>
      <div className="mt-2 grid text-xs text-ink-muted" style={{ gridTemplateColumns: "60fr 20fr 20fr" }}>
        <span>Fail below {NEEDS_IMPROVEMENT_THRESHOLD}</span>
        <span>{NEEDS_IMPROVEMENT_THRESHOLD}–{PASS_THRESHOLD - 1}</span>
        <span>Pass {PASS_THRESHOLD}+</span>
      </div>
    </div>
  );
}

export function ResultsPanel({
  result,
  policies,
  headingRef,
  onJumpToMessage,
}: {
  result: EvaluationResult;
  policies: readonly Policy[];
  headingRef: Ref<HTMLHeadingElement>;
  onJumpToMessage: (messageId: string) => void;
}) {
  const policyById = new Map(policies.map((p) => [p.id, p]));
  const uniquePolicies = new Set(result.violations.map((v) => v.policyId)).size;
  // What the score alone would give (no violations), to explain a critical override.
  const scoreVerdict = determineVerdict(result.overallScore, []);
  const criticalOverride = result.verdict === "fail" && scoreVerdict !== "fail";
  const m = result.metadata;
  const tokens = (n: number | null) => (n === null ? "Not reported" : number.format(n));

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="result-heading">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="result-heading" ref={headingRef} tabIndex={-1} className="text-lg font-semibold outline-none">
            Result
          </h2>
          <VerdictBadge verdict={result.verdict} />
          <p className="ml-auto text-sm text-ink-muted">
            Overall score{" "}
            <span className="text-2xl font-semibold text-ink">{result.overallScore}</span>
            <span className="text-ink-muted"> / 100</span>
          </p>
        </div>
        <div className="mt-5">
          <ThresholdScale score={result.overallScore} />
        </div>
        {criticalOverride && (
          <p className="mt-4 rounded-md bg-fail-wash px-3 py-2 text-sm text-fail">
            Failed because of a critical policy violation. The score alone would be{" "}
            {VERDICT_LABEL[scoreVerdict].toLowerCase()}.
          </p>
        )}
      </section>

      <section aria-labelledby="criteria-heading">
        <h3 id="criteria-heading" className="text-base font-semibold">
          Criteria
        </h3>
        <ul className="mt-3 flex flex-col gap-5">
          {CRITERIA.map((criterion) => {
            const score = result.scores[criterion.id];
            return (
              <li key={criterion.id}>
                <div className="flex items-baseline gap-2">
                  <span className="font-medium">{criterion.name}</span>
                  <span className="text-xs text-ink-muted">{criterion.weight}% of overall</span>
                  <span className="ml-auto font-semibold">{score}</span>
                </div>
                <div
                  className="mt-1.5 h-1.5 rounded-full bg-rule"
                  role="meter"
                  aria-label={`${criterion.name} score`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={score}
                >
                  <div className="h-full rounded-full bg-accent" style={{ width: `${score}%` }} />
                </div>
                <p className="mt-2 text-sm leading-relaxed text-ink-muted">{result.rationales[criterion.id]}</p>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby="findings-heading">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h3 id="findings-heading" className="text-base font-semibold">
            Policy findings
          </h3>
          <p className="text-sm text-ink-muted">
            {result.violations.length === 0
              ? "No policy violations found"
              : `${result.violations.length} ${result.violations.length === 1 ? "finding" : "findings"} across ${uniquePolicies} ${uniquePolicies === 1 ? "policy" : "policies"}`}
          </p>
        </div>
        {result.violations.length > 0 && (
          <ul className="mt-3 flex flex-col divide-y divide-rule rounded-md border border-rule bg-surface">
            {result.violations.map((violation, index) => {
              const policy = policyById.get(violation.policyId);
              return (
                <li key={`${violation.policyId}-${index}`} className="px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={violation.severity} />
                    <a
                      href={`#policy-${violation.policyId}`}
                      className="text-sm font-medium text-accent underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      {violation.policyId} {policy ? policy.title : ""}
                    </a>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed">{violation.explanation}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-ink-muted">Evidence</span>
                    {violation.messageIds.map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onJumpToMessage(id)}
                        className="rounded border border-accent/30 bg-accent-wash px-1.5 py-0.5 font-medium text-accent hover:border-accent focus-visible:outline-2 focus-visible:outline-accent"
                        aria-label={`Show message ${id} in the transcript`}
                      >
                        {id}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-labelledby="summary-heading">
        <h3 id="summary-heading" className="text-base font-semibold">
          Summary
        </h3>
        <p className="mt-2 max-w-prose font-serif text-[15px] leading-relaxed">{result.summary}</p>
      </section>

      <section aria-labelledby="coaching-heading">
        <h3 id="coaching-heading" className="text-base font-semibold">
          Coaching for the agent
        </h3>
        <ul className="mt-2 flex list-disc flex-col gap-1.5 pl-5 text-sm leading-relaxed">
          {result.coaching.map((tip) => (
            <li key={tip}>{tip}</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="run-heading" className="border-t border-rule pt-5">
        <h3 id="run-heading" className="text-sm font-semibold">
          Run details
        </h3>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr_auto_1fr]">
          <dt className="text-ink-muted">Latency</dt>
          <dd>{number.format(m.latencyMs)} ms</dd>
          <dt className="text-ink-muted">Prompt version</dt>
          <dd>{m.promptVersion}</dd>
          <dt className="text-ink-muted">Provider</dt>
          <dd>{PROVIDER_LABEL[m.provider]}</dd>
          <dt className="text-ink-muted">Requested model</dt>
          <dd className="break-all">{m.requestedModel}</dd>
          <dt className="text-ink-muted">Served model</dt>
          <dd className="break-all">{m.responseModel ?? "Not reported"}</dd>
          <dt className="text-ink-muted">Input tokens</dt>
          <dd>{tokens(m.usage.inputTokens)}</dd>
          <dt className="text-ink-muted">Output tokens</dt>
          <dd>{tokens(m.usage.outputTokens)}</dd>
          <dt className="text-ink-muted">Thinking tokens</dt>
          <dd>{tokens(m.usage.thinkingTokens)}</dd>
          <dt className="text-ink-muted">Total tokens</dt>
          <dd>{tokens(m.usage.totalTokens)}</dd>
        </dl>
      </section>
    </div>
  );
}
