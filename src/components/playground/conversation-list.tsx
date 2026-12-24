"use client";

import { useState } from "react";
import { VerdictTag } from "@/components/ui/badges";
import { conversationTopic } from "@/lib/conversation-topics";
import type { Conversation } from "@/lib/schemas/conversation";
import type { Verdict } from "@/lib/schemas/evaluation";

export const CHANNEL_LABEL = { chat: "Chat", email: "Email", phone: "Phone" } as const;

function matches(conversation: Conversation, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    conversation.id,
    conversationTopic(conversation.id, conversation.messages[0].content),
    CHANNEL_LABEL[conversation.channel],
    ...conversation.messages.map((m) => m.content),
  ]
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).every((word) => haystack.includes(word));
}

/** Sidebar: searchable list of sample conversations, plus the custom-conversation entry. */
export function ConversationList({
  conversations,
  selectedId,
  customSelected,
  verdicts,
  showCustom,
  onSelect,
  onSelectCustom,
}: {
  conversations: readonly Conversation[];
  selectedId: string;
  customSelected: boolean;
  /** Verdict of each conversation's current evaluation (saved or live). */
  verdicts: Readonly<Record<string, Verdict>>;
  /** The custom editor is only offered when live evaluation is available. */
  showCustom: boolean;
  onSelect: (id: string) => void;
  onSelectCustom: () => void;
}) {
  const [query, setQuery] = useState("");
  const visible = conversations.filter((c) => matches(c, query));

  const itemClass = (active: boolean) =>
    `relative flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
      active ? "bg-accent-wash" : "hover:bg-subtle"
    }`;

  return (
    <div className="flex flex-col gap-3">
      <label className="relative block">
        <span className="sr-only">Search conversations</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-faint"
        >
          <circle cx="7" cy="7" r="4.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search conversations"
          className="w-full rounded-lg border border-rule bg-surface py-2 pr-3 pl-9 text-sm placeholder:text-ink-faint focus-visible:border-accent focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-accent/30"
        />
      </label>

      <nav aria-label="Conversations">
        {visible.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-ink-faint">No conversations match &ldquo;{query.trim()}&rdquo;.</p>
        ) : (
          <ul className="flex flex-col gap-0.5">
            {visible.map((c) => {
              const active = !customSelected && c.id === selectedId;
              const verdict = verdicts[c.id];
              return (
                <li key={c.id}>
                  <button type="button" aria-current={active ? "true" : undefined} onClick={() => onSelect(c.id)} className={itemClass(active)}>
                    <span className={`text-sm leading-snug ${active ? "font-semibold text-accent-strong" : "font-medium text-ink"}`}>
                      {conversationTopic(c.id, c.messages[0].content)}
                    </span>
                    <span className="flex items-center gap-2 text-xs text-ink-faint">
                      <span>
                        {CHANNEL_LABEL[c.channel]}, {c.messages.length} messages
                      </span>
                      {verdict && (
                        <span className="ml-auto">
                          <VerdictTag verdict={verdict} />
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {showCustom && (
          <div className="mt-3 border-t border-rule pt-3">
            <button type="button" aria-current={customSelected ? "true" : undefined} onClick={onSelectCustom} className={itemClass(customSelected)}>
              <span className="flex items-center gap-2 text-sm font-medium">
                <span aria-hidden="true" className="grid size-4 place-items-center rounded border border-current text-[11px] leading-none text-accent">
                  +
                </span>
                Custom conversation
              </span>
              <span className="text-xs text-ink-faint">Write or paste your own</span>
            </button>
          </div>
        )}
      </nav>
    </div>
  );
}
