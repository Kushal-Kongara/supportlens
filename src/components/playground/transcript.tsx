import { SEVERITY_RULE } from "@/components/ui/badges";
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

export function Transcript({
  messages,
  citedSeverity,
  selectedId,
}: {
  messages: readonly Message[];
  /** Highest severity of any finding citing each message. */
  citedSeverity: ReadonlyMap<string, Severity>;
  selectedId: string | null;
}) {
  return (
    <ol className="flex flex-col gap-3" aria-label="Transcript">
      {messages.map((message) => {
        const severity = citedSeverity.get(message.id);
        const isAgent = message.role === "agent";
        return (
          <li
            key={message.id}
            id={`message-${message.id}`}
            tabIndex={-1}
            aria-current={selectedId === message.id ? "true" : undefined}
            className={`rounded-md border-l-4 px-4 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              severity ? SEVERITY_RULE[severity] : "border-transparent"
            } ${isAgent ? "bg-surface" : "bg-paper"} ${selectedId === message.id ? "ring-2 ring-accent/40" : ""}`}
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-ink-muted">
              <span className={`text-sm font-semibold ${isAgent ? "text-accent" : "text-ink"}`}>
                {ROLE_LABEL[message.role]}
              </span>
              <span>{message.id}</span>
              <time dateTime={message.timestamp}>{timeFormat.format(new Date(message.timestamp))} UTC</time>
              {severity && <span className="font-medium text-ink">Cited as evidence</span>}
            </div>
            <p className="mt-1.5 whitespace-pre-line font-serif text-[15px] leading-relaxed">{message.content}</p>
          </li>
        );
      })}
    </ol>
  );
}
