"use client";

import { Button } from "@/components/ui/button";
import { SEVERITY_RULE, SEVERITY_TEXT } from "@/components/ui/badges";
import type { MessageEvidence } from "@/components/playground/transcript";
import { customMessageId, EVALUATE_LIMITS } from "@/lib/api/evaluate-contract";
import type { Channel, Role } from "@/lib/schemas/conversation";

export interface DraftMessage {
  key: number;
  role: Role;
  content: string;
}

export interface Draft {
  channel: Channel;
  messages: DraftMessage[];
}

export function CustomEditor({
  draft,
  issues,
  evidence,
  highlighted,
  selectedId,
  onChange,
  onAddMessage,
}: {
  draft: Draft;
  issues: string[];
  evidence: ReadonlyMap<string, MessageEvidence>;
  highlighted: ReadonlySet<string>;
  selectedId: string | null;
  onChange: (draft: Draft) => void;
  onAddMessage: () => void;
}) {
  const total = draft.messages.reduce((sum, m) => sum + m.content.trim().length, 0);
  const update = (key: number, patch: Partial<DraftMessage>) =>
    onChange({ ...draft, messages: draft.messages.map((m) => (m.key === key ? { ...m, ...patch } : m)) });
  const remove = (key: number) => onChange({ ...draft, messages: draft.messages.filter((m) => m.key !== key) });

  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center gap-3 text-sm">
        <span className="font-medium">Channel</span>
        <select
          value={draft.channel}
          onChange={(e) => onChange({ ...draft, channel: e.target.value as Channel })}
          className="rounded-md border border-rule bg-surface px-2.5 py-1.5 focus-visible:outline-2 focus-visible:outline-accent"
        >
          <option value="chat">Chat</option>
          <option value="email">Email</option>
          <option value="phone">Phone</option>
        </select>
      </label>

      <ol className="flex flex-col gap-3" aria-label="Custom conversation messages">
        {draft.messages.map((message, index) => {
          const id = customMessageId(index);
          const severity = evidence.get(id)?.severity;
          const length = message.content.trim().length;
          const over = length > EVALUATE_LIMITS.maxMessageChars;
          return (
            <li
              key={message.key}
              id={`message-${id}`}
              tabIndex={-1}
              aria-current={selectedId === id ? "true" : undefined}
              className={`scroll-mt-24 rounded-lg border border-l-4 border-rule bg-surface px-3 py-3 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                severity ? SEVERITY_RULE[severity] : ""
              } ${selectedId === id || highlighted.has(id) ? "ring-2 ring-accent/45" : ""}`}
            >
              <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                <span>{id}</span>
                <label className="flex items-center gap-1.5">
                  <span className="sr-only">Role for {id}</span>
                  <select
                    value={message.role}
                    onChange={(e) => update(message.key, { role: e.target.value as Role })}
                    className="rounded border border-rule bg-surface px-1.5 py-1 text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <option value="customer">Customer</option>
                    <option value="agent">Agent</option>
                  </select>
                </label>
                {severity && <span className={`font-medium ${SEVERITY_TEXT[severity]}`}>Cited as evidence</span>}
                <Button
                  variant="ghost"
                  className="ml-auto px-2 py-1 text-xs"
                  onClick={() => remove(message.key)}
                  disabled={draft.messages.length <= 1}
                  aria-label={`Remove ${id}`}
                >
                  Remove
                </Button>
              </div>
              <label className="mt-2 block">
                <span className="sr-only">Message text for {id}</span>
                <textarea
                  value={message.content}
                  onChange={(e) => update(message.key, { content: e.target.value })}
                  rows={3}
                  placeholder={message.role === "agent" ? "What the agent wrote" : "What the customer wrote"}
                  className="w-full resize-y rounded border border-rule bg-paper px-3 py-2 text-[15px] leading-relaxed focus-visible:outline-2 focus-visible:outline-accent"
                />
              </label>
              <p className={`mt-1 text-right text-xs ${over ? "font-medium text-fail" : "text-ink-muted"}`}>
                {length.toLocaleString()} / {EVALUATE_LIMITS.maxMessageChars.toLocaleString()} characters
              </p>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button onClick={onAddMessage} disabled={draft.messages.length >= EVALUATE_LIMITS.maxMessages}>
          Add message
        </Button>
        <p className="text-xs text-ink-muted">
          {draft.messages.length} of {EVALUATE_LIMITS.maxMessages} messages, {total.toLocaleString()} of{" "}
          {EVALUATE_LIMITS.maxTotalChars.toLocaleString()} characters
        </p>
      </div>

      {issues.length > 0 && (
        <ul className="rounded-md bg-caution-wash px-4 py-3 text-sm text-caution" aria-live="polite">
          {issues.map((issue) => (
            <li key={issue}>{issue}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
