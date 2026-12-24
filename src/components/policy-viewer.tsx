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
    <section id="policies" aria-labelledby="policies-heading" className="scroll-mt-6">
      <div className="max-w-prose">
        <h2 id="policies-heading" className="text-lg font-semibold">
          Company policies
        </h2>
        <p className="mt-1 text-sm text-ink-muted">
          The rules every evaluation is checked against. Severity is set here, not by the AI. Any critical violation
          fails the conversation.
        </p>
      </div>

      <div className="mt-5 grid gap-x-8 gap-y-6 md:grid-cols-2">
        {categories.map((category) => (
          <div key={category}>
            <h3 className="border-b border-rule pb-2 text-sm font-semibold text-ink-muted">{CATEGORY_LABEL[category]}</h3>
            <ul className="mt-2 flex flex-col">
              {policies
                .filter((p) => p.category === category)
                .map((policy) => (
                  <li key={policy.id} id={`policy-${policy.id}`} className="scroll-mt-6">
                    <details className="group rounded-md px-2 py-2 open:bg-surface">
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
