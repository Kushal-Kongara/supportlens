import { SeverityBadge } from "@/components/ui/badges";
import type { Policy, PolicyCategory } from "@/lib/schemas/policy";

const CATEGORY_LABEL: Record<PolicyCategory, string> = {
  refunds: "Refunds",
  payments: "Payments",
  security: "Security",
  identity: "Identity verification",
  shipping: "Shipping",
  subscriptions: "Subscriptions",
  account: "Account",
  communication: "Communication",
};

/** Read-only view of the policy knowledge base. Server-rendered; no client JavaScript. */
export function PolicyViewer({ policies }: { policies: readonly Policy[] }) {
  const categories = [...new Set(policies.map((p) => p.category))];

  return (
    <section id="policies" aria-labelledby="policies-heading">
      <div className="max-w-prose">
        <h1 id="policies-heading" className="text-2xl font-semibold tracking-tight">
          Company policies
        </h1>
        <p className="mt-2 text-ink-muted">
          The rules every evaluation is checked against. Severity is set here, not by the AI, and any critical
          violation fails the conversation.
        </p>
        <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-muted">
          <span>{policies.length} policies</span>
          <span>{policies.filter((p) => p.severity === "critical").length} critical</span>
          <span>{categories.length} categories</span>
        </p>
      </div>

      <div className="mt-8 grid gap-x-6 gap-y-6 md:grid-cols-2">
        {categories.map((category) => (
          <div key={category} className="rounded-xl border border-rule bg-surface p-4">
            <h2 className="border-b border-rule pb-2 text-sm font-semibold text-ink-muted">{CATEGORY_LABEL[category]}</h2>
            <ul className="mt-2 flex flex-col">
              {policies
                .filter((p) => p.category === category)
                .map((policy) => (
                  <li key={policy.id} id={`policy-${policy.id}`} className="scroll-mt-6">
                    <details className="group rounded-md px-2 py-2 open:bg-subtle">
                      <summary className="flex cursor-pointer list-none items-start gap-3 rounded focus-visible:outline-2 focus-visible:outline-accent">
                        <span
                          aria-hidden="true"
                          className="mt-0.5 text-ink-muted transition-transform group-open:rotate-90 motion-reduce:transition-none"
                        >
                          ›
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-sm font-medium">{policy.title}</span>
                          <span className="block text-xs text-ink-muted">{policy.id}</span>
                        </span>
                        <SeverityBadge severity={policy.severity} />
                      </summary>
                      <div className="mt-2 pl-6 text-sm leading-relaxed">
                        <p className="text-ink-muted">{policy.description}</p>
                        <ul className="mt-2 list-disc pl-5">
                          {policy.requirements.map((r) => (
                            <li key={r}>{r}</li>
                          ))}
                        </ul>
                      </div>
                    </details>
                  </li>
                ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
