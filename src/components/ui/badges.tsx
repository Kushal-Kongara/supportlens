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
    <span className={`inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium ${SEVERITY_STYLE[severity]}`}>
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
    <span className={`inline-flex items-center rounded-md px-2.5 py-1 text-sm font-semibold ${VERDICT_STYLE[verdict]}`}>
      {VERDICT_LABEL[verdict]}
    </span>
  );
}

/** Left-margin colour for a message cited at this severity. */
export const SEVERITY_RULE: Record<Severity, string> = {
  low: "border-low",
  medium: "border-caution",
  high: "border-high",
  critical: "border-fail",
};

export const SEVERITY_RANK: Record<Severity, number> = { low: 0, medium: 1, high: 2, critical: 3 };
