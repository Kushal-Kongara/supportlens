import type { Verdict } from "@/lib/schemas/evaluation";
import type { Severity } from "@/lib/schemas/policy";

const SEVERITY_STYLE: Record<Severity, string> = {
  low: "bg-low-wash text-low",
  medium: "bg-caution-wash text-caution",
  high: "bg-high-wash text-high",
  critical: "bg-fail-wash text-fail",
};

const SEVERITY_LABEL: Record<Severity, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  critical: "Critical",
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${SEVERITY_STYLE[severity]}`}>
      {SEVERITY_LABEL[severity]}
    </span>
  );
}

export const VERDICT_LABEL: Record<Verdict, string> = {
  pass: "Pass",
  needs_improvement: "Needs improvement",
  fail: "Fail",
};

const VERDICT_STYLE: Record<Verdict, string> = {
  pass: "bg-pass text-white",
  needs_improvement: "bg-caution text-white",
  fail: "bg-fail text-white",
};

export function VerdictBadge({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-sm font-semibold ${VERDICT_STYLE[verdict]}`}>
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

/** Left-margin colour for a message cited at this severity. */
export const SEVERITY_RULE: Record<Severity, string> = {
  low: "border-l-low",
  medium: "border-l-caution",
  high: "border-l-high",
  critical: "border-l-fail",
};

export const SEVERITY_TEXT: Record<Severity, string> = {
  low: "text-low",
  medium: "text-caution",
  high: "text-high",
  critical: "text-fail",
};

const VERDICT_TAG: Record<Verdict, { pill: string; dot: string }> = {
  pass: { pill: "bg-pass-wash text-pass", dot: "bg-pass" },
  needs_improvement: { pill: "bg-caution-wash text-caution", dot: "bg-caution" },
  fail: { pill: "bg-fail-wash text-fail", dot: "bg-fail" },
};

/** Compact verdict pill with a text label, for lists. */
export function VerdictTag({ verdict }: { verdict: Verdict }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[11px] font-medium ${VERDICT_TAG[verdict].pill}`}>
      <span aria-hidden="true" className={`size-1.5 rounded-full ${VERDICT_TAG[verdict].dot}`} />
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

export const SEVERITY_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };
