"use client";

import type { ReactNode, Ref } from "react";
import { SeverityBadge, VERDICT_LABEL, VerdictBadge } from "@/components/ui/badges";
import { CRITERIA } from "@/lib/evaluation/criteria";
import { determineVerdict, NEEDS_IMPROVEMENT_THRESHOLD, PASS_THRESHOLD } from "@/lib/evaluation/scoring";
import type { EvaluationResult, LlmProviderId } from "@/lib/schemas/evaluation";
import type { Policy } from "@/lib/schemas/policy";

const number = new Intl.NumberFormat("en-US");

const PROVIDER_LABEL: Record<LlmProviderId, string> = { gemini: "Google Gemini", ollama: "Ollama (local)" };

const SCORE_COLOR = { pass: "text-pass", needs_improvement: "text-caution", fail: "text-fail" } as const;

/** Where the score sits relative to the real verdict thresholds. */
function ThresholdScale({ score }: { score: number }) {
  return (
    <div>
      <div className="relative h-2 overflow-hidden rounded-full" aria-hidden="true">
        <div className="absolute inset-y-0 left-0 bg-fail-wash" style={{ width: `${NEEDS_IMPROVEMENT_THRESHOLD}%` }} />
        <div
          className="absolute inset-y-0 bg-caution-wash"
          style={{ left: `${NEEDS_IMPROVEMENT_THRESHOLD}%`, width: `${PASS_THRESHOLD - NEEDS_IMPROVEMENT_THRESHOLD}%` }}
        />
        <div className="absolute inset-y-0 right-0 bg-pass-wash" style={{ width: `${100 - PASS_THRESHOLD}%` }} />
      </div>
      <div className="relative h-0" aria-hidden="true">
        <div className="absolute -top-3.5 h-5 w-1 -translate-x-1/2 rounded-full bg-ink ring-2 ring-surface" style={{ left: `${score}%` }} />
      </div>
      <div className="mt-2 grid text-[11px] text-ink-faint" style={{ gridTemplateColumns: "60fr 20fr 20fr" }}>
        <span>Fail below {NEEDS_IMPROVEMENT_THRESHOLD}</span>
        <span>
          {NEEDS_IMPROVEMENT_THRESHOLD}–{PASS_THRESHOLD - 1}
        </span>
        <span>Pass {PASS_THRESHOLD}+</span>
      </div>
    </div>
  );
}

function SectionHeading({ id, children, note }: { id: string; children: ReactNode; note?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h3 id={id} className="text-sm font-semibold">
        {children}
      </h3>
      {note && <p className="text-xs text-ink-faint">{note}</p>}
    </div>
  );
}

export function ResultsPanel({
  result,
  policies,
  headingRef,
  activeFinding,
  onPointFinding,
  onJumpToMessage,
}: {
  result: EvaluationResult;
  policies: readonly Policy[];
  headingRef: Ref<HTMLHeadingElement>;
  activeFinding: number | null;
  /** Hover or focus on a finding highlights its evidence in the transcript. */
  onPointFinding: (index: number | null) => void;
  onJumpToMessage: (messageId: string) => void;
}) {
  const policyById = new Map(policies.map((p) => [p.id, p]));
  const uniquePolicies = new Set(result.violations.map((v) => v.policyId)).size;
  // What the score alone would give (no violations), to explain a critical override.
  const scoreVerdict = determineVerdict(result.overallScore, []);
  const criticalOverride = result.verdict === "fail" && scoreVerdict !== "fail";
  const m = result.metadata;
  const tokens = (n: number | null) => (n === null ? "Not reported" : number.format(n));
  const findingsNote =
    result.violations.length === 0
      ? "None found"
      : `${result.violations.length} ${result.violations.length === 1 ? "finding" : "findings"} across ${uniquePolicies} ${uniquePolicies === 1 ? "policy" : "policies"}`;

  return (
    <div className="flex flex-col gap-8">
      {/* Score */}
      <section aria-labelledby="result-heading" className="rounded-xl border border-rule bg-surface p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)]">
        <div className="flex items-start gap-4">
          <div className="min-w-0 flex-1">
            <h2 id="result-heading" ref={headingRef} tabIndex={-1} className="text-sm font-medium text-ink-muted outline-none">
              Overall result
            </h2>
            <div className="mt-2">
              <VerdictBadge verdict={result.verdict} />
            </div>
          </div>
          <p className="text-right">
            <span className={`block text-5xl font-semibold leading-none tracking-tight ${SCORE_COLOR[result.verdict]}`}>
              {result.overallScore}
            </span>
            <span className="mt-1 block text-xs text-ink-faint">out of 100</span>
          </p>
        </div>
        <div className="mt-6">
          <ThresholdScale score={result.overallScore} />
        </div>
        {criticalOverride && (
          <p className="mt-4 rounded-md bg-fail-wash px-3 py-2 text-sm text-fail">
            Failed because of a critical policy violation. The score alone would be{" "}
            {VERDICT_LABEL[scoreVerdict].toLowerCase()}.
          </p>
        )}
        <p className="mt-4 border-t border-rule pt-4 text-sm leading-relaxed text-ink">{result.summary}</p>
      </section>

      {/* Violations */}
      <section aria-labelledby="findings-heading">
        <SectionHeading id="findings-heading" note={findingsNote}>
          Policy violations
        </SectionHeading>
        {result.violations.length === 0 ? (
          <p className="mt-3 rounded-lg border border-dashed border-rule-strong px-4 py-3 text-sm text-ink-muted">
            The agent&apos;s replies did not breach any company policy.
          </p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2.5">
            {result.violations.map((violation, index) => {
              const policy = policyById.get(violation.policyId);
              return (
                <li
                  key={`${violation.policyId}-${index}`}
                  id={`finding-${index}`}
                  tabIndex={-1}
                  onMouseEnter={() => onPointFinding(index)}
                  onMouseLeave={() => onPointFinding(null)}
                  onFocus={() => onPointFinding(index)}
                  onBlur={() => onPointFinding(null)}
                  className={`scroll-mt-24 rounded-lg border bg-surface px-4 py-3 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent motion-reduce:transition-none ${
                    activeFinding === index ? "border-accent/50" : "border-rule"
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <SeverityBadge severity={violation.severity} />
                    <span className="text-xs text-ink-faint">{violation.policyId}</span>
                  </div>
                  <p className="mt-1.5 text-sm font-semibold">{policy?.title ?? violation.policyId}</p>
                  <p className="mt-1 text-sm leading-relaxed text-ink-muted">{violation.explanation}</p>
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
                    <span className="text-ink-muted">Evidence</span>
                    {violation.messageIds.map((id) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => onJumpToMessage(id)}
                        className="rounded border border-accent/25 bg-accent-wash px-1.5 py-0.5 font-medium text-accent hover:border-accent focus-visible:outline-2 focus-visible:outline-accent"
                        aria-label={`Show message ${id} in the transcript`}
                      >
                        {id}
                      </button>
                    ))}
                  </div>
                  {policy && (
                    <details className="group mt-2.5 text-sm">
                      <summary className="cursor-pointer list-none text-xs font-medium text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-accent">
                        <span aria-hidden="true" className="mr-1 inline-block transition-transform group-open:rotate-90 motion-reduce:transition-none">
                          ›
                        </span>
                        Policy requirements
                      </summary>
                      <ul className="mt-2 list-disc pl-5 text-[13px] leading-relaxed text-ink-muted">
                        {policy.requirements.map((r) => (
                          <li key={r}>{r}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* Criteria */}
      <section aria-labelledby="criteria-heading">
        <SectionHeading id="criteria-heading" note="Weighted into the overall score">
          Criteria
        </SectionHeading>
        <ul className="mt-3 flex flex-col divide-y divide-rule rounded-lg border border-rule bg-surface">
          {CRITERIA.map((criterion) => {
            const score = result.scores[criterion.id];
            return (
              <li key={criterion.id} className="px-4 py-3">
                <div className="flex items-baseline gap-2">
                  <span className="text-sm font-medium">{criterion.name}</span>
                  <span className="text-xs text-ink-faint">{criterion.weight}%</span>
                  <span className="ml-auto text-sm font-semibold">{score}</span>
                </div>
                <div
                  className="mt-1.5 h-1.5 rounded-full bg-subtle"
                  role="meter"
                  aria-label={`${criterion.name} score`}
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={score}
                >
                  <div className="h-full rounded-full bg-accent" style={{ width: `${score}%` }} />
                </div>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-muted">{result.rationales[criterion.id]}</p>
              </li>
            );
          })}
        </ul>
      </section>

      {/* Coaching */}
      <section aria-labelledby="coaching-heading">
        <SectionHeading id="coaching-heading">Coaching for the agent</SectionHeading>
        <ul className="mt-3 flex flex-col gap-2">
          {result.coaching.map((tip) => (
            <li key={tip} className="flex gap-2.5 rounded-lg border border-accent/10 bg-accent-wash/50 px-3.5 py-2.5 text-sm leading-relaxed">
              <svg aria-hidden="true" viewBox="0 0 16 16" className="mt-0.5 size-4 shrink-0 text-accent">
                <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {tip}
            </li>
          ))}
        </ul>
      </section>

      {/* Run details */}
      <details className="group rounded-lg border border-rule bg-surface px-4 py-3 text-sm">
        <summary className="flex cursor-pointer list-none items-center gap-2 font-medium focus-visible:outline-2 focus-visible:outline-accent">
          <span aria-hidden="true" className="text-ink-muted transition-transform group-open:rotate-90 motion-reduce:transition-none">
            ›
          </span>
          Run details
          <span className="ml-auto text-xs font-normal text-ink-faint">
            {PROVIDER_LABEL[m.provider]}, {number.format(m.latencyMs)} ms
          </span>
        </summary>
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5">
          <dt className="text-ink-muted">Provider</dt>
          <dd>{PROVIDER_LABEL[m.provider]}</dd>
          <dt className="text-ink-muted">Requested model</dt>
          <dd className="break-all">{m.requestedModel}</dd>
          <dt className="text-ink-muted">Served model</dt>
          <dd className="break-all">{m.responseModel ?? "Not reported"}</dd>
          <dt className="text-ink-muted">Prompt version</dt>
          <dd>{m.promptVersion}</dd>
          <dt className="text-ink-muted">Latency</dt>
          <dd>{number.format(m.latencyMs)} ms</dd>
          <dt className="text-ink-muted">Input tokens</dt>
          <dd>{tokens(m.usage.inputTokens)}</dd>
          <dt className="text-ink-muted">Output tokens</dt>
          <dd>{tokens(m.usage.outputTokens)}</dd>
          <dt className="text-ink-muted">Thinking tokens</dt>
          <dd>{tokens(m.usage.thinkingTokens)}</dd>
          <dt className="text-ink-muted">Total tokens</dt>
          <dd>{tokens(m.usage.totalTokens)}</dd>
        </dl>
      </details>
    </div>
  );
}
