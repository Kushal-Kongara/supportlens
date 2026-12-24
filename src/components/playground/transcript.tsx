import { SEVERITY_RULE, SEVERITY_TEXT } from "@/components/ui/badges";
import type { Message } from "@/lib/schemas/conversation";
import type { Severity } from "@/lib/schemas/policy";

const ROLE_LABEL = { customer: "Customer", agent: "Agent" } as const;

const timeFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});

/** What the evaluation says about one message. */
export interface MessageEvidence {
  /** Highest severity of any finding citing the message. */
  severity: Severity;
  /** Policies whose findings cite the message, in finding order. */
  policyIds: string[];
}

export function Transcript({
  messages,
  evidence,
  highlighted,
  selectedId,
  onShowFinding,
}: {
  messages: readonly Message[];
  evidence: ReadonlyMap<string, MessageEvidence>;
  /** Messages cited by the finding the user is pointing at. */
  highlighted: ReadonlySet<string>;
  selectedId: string | null;
  onShowFinding: (policyId: string) => void;
}) {
  return (
    <ol className="flex flex-col gap-2.5" aria-label="Transcript">
      {messages.map((message) => {
        const cited = evidence.get(message.id);
        const isAgent = message.role === "agent";
        const lit = highlighted.has(message.id) || selectedId === message.id;
        return (
          <li
            key={message.id}
            id={`message-${message.id}`}
            tabIndex={-1}
            aria-current={selectedId === message.id ? "true" : undefined}
            className={`scroll-mt-24 rounded-lg border border-l-4 px-4 py-3 outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-accent motion-reduce:transition-none ${
              cited ? SEVERITY_RULE[cited.severity] : "border-l-transparent"
            } ${isAgent ? "border-rule bg-surface" : "border-rule bg-subtle/60"} ${
              lit ? "ring-2 ring-accent/45" : ""
            }`}
          >
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-faint">
              <span className={`text-[13px] font-semibold ${isAgent ? "text-accent" : "text-ink"}`}>
                {ROLE_LABEL[message.role]}
              </span>
              <span>{message.id}</span>
              <time dateTime={message.timestamp}>{timeFormat.format(new Date(message.timestamp))} UTC</time>
            </div>
            <p className="mt-1.5 whitespace-pre-line text-[15px] leading-relaxed text-ink">{message.content}</p>
            {cited && (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
                <span className={`font-medium ${SEVERITY_TEXT[cited.severity]}`}>Cited as evidence</span>
                {cited.policyIds.map((policyId) => (
                  <button
                    key={policyId}
                    type="button"
                    onClick={() => onShowFinding(policyId)}
                    className="rounded border border-rule bg-surface px-1.5 py-0.5 font-medium text-ink-muted hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-accent"
                    aria-label={`Show the ${policyId} finding`}
                  >
                    {policyId}
                  </button>
                ))}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
