"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CustomEditor, type Draft } from "@/components/playground/custom-editor";
import { ResultsPanel } from "@/components/playground/results-panel";
import { Transcript } from "@/components/playground/transcript";
import { SEVERITY_RANK } from "@/components/ui/badges";
import { Button } from "@/components/ui/button";
import {
  ACCESS_CODE_HEADER,
  CustomConversationInputSchema,
  EvaluateResponseSchema,
  type ApiError,
  type EvaluateRequest,
} from "@/lib/api/evaluate-contract";
import type { Conversation } from "@/lib/schemas/conversation";
import type { EvaluationResult } from "@/lib/schemas/evaluation";
import type { Policy, Severity } from "@/lib/schemas/policy";

/** Client-side ceiling, above the server's model deadline (60 s Gemini, 120 s local Ollama). */
const CLIENT_TIMEOUT_MS = 150_000;
const ACCESS_STORAGE_KEY = "supportlens.accessCode";

type Mode = "sample" | "custom";
type Status =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "success"; result: EvaluationResult }
  | { state: "error"; error: ApiError };

const CHANNEL_LABEL = { chat: "Chat", email: "Email", phone: "Phone" } as const;

function clientError(message: string, retryable = true): ApiError {
  return { code: "internal_error", message, retryable };
}

function readAccessCode(): string | null {
  try {
    return sessionStorage.getItem(ACCESS_STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Shown when the API answers 401: stores the code for this tab; the user then retries. */
function AccessCodeForm({ onSaved }: { onSaved: () => void }) {
  const [code, setCode] = useState("");
  function save(event: FormEvent) {
    event.preventDefault();
    if (!code.trim()) return;
    try {
      sessionStorage.setItem(ACCESS_STORAGE_KEY, code.trim());
    } catch {
      // Storage unavailable: nothing to remember the code in.
    }
    onSaved();
  }
  return (
    <form onSubmit={save} className="mt-3 flex flex-wrap items-end gap-2">
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-ink">
        <span className="font-medium">Access code</span>
        <input
          type="password"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="rounded-md border border-rule bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent"
        />
      </label>
      <Button type="submit" disabled={!code.trim()}>
        Save code
      </Button>
    </form>
  );
}

export function Playground({
  conversations,
  policies,
  demoResults,
}: {
  conversations: readonly Conversation[];
  policies: readonly Policy[];
  /** Precomputed Gemini results by sample conversation ID, shown before any live run. */
  demoResults: Readonly<Record<string, EvaluationResult>>;
}) {
  const [mode, setMode] = useState<Mode>("sample");
  const [selectedId, setSelectedId] = useState(conversations[0]?.id ?? "");
  const nextKey = useRef(2);
  const [draft, setDraft] = useState<Draft>({
    channel: "chat",
    messages: [
      { key: 0, role: "customer", content: "" },
      { key: 1, role: "agent", content: "" },
    ],
  });
  const [status, setStatus] = useState<Status>({ state: "idle" });
  const [focusedMessage, setFocusedMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const inFlight = useRef<AbortController | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  const sample = conversations.find((c) => c.id === selectedId);
  const precomputed = mode === "sample" && status.state === "idle" && sample ? (demoResults[sample.id] ?? null) : null;
  const shown = status.state === "success" ? status.result : precomputed;

  const customValidation = useMemo(
    () =>
      CustomConversationInputSchema.safeParse({
        channel: draft.channel,
        messages: draft.messages.map(({ role, content }) => ({ role, content })),
      }),
    [draft],
  );
  const customIssues = customValidation.success ? [] : [...new Set(customValidation.error.issues.map((i) => i.message))];

  const citedSeverity = useMemo(() => {
    const map = new Map<string, Severity>();
    if (!shown) return map;
    for (const v of shown.violations) {
      for (const id of v.messageIds) {
        const current = map.get(id);
        if (!current || SEVERITY_RANK[v.severity] > SEVERITY_RANK[current]) map.set(id, v.severity);
      }
    }
    return map;
  }, [shown]);

  // Abort any in-flight request when the page unmounts.
  useEffect(() => () => inFlight.current?.abort(), []);

  // Move focus to the result so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (status.state === "success") resultHeading.current?.focus();
  }, [status]);

  /** Any change to what is being evaluated invalidates the current result. */
  function resetEvaluation() {
    inFlight.current?.abort();
    inFlight.current = null;
    setStatus({ state: "idle" });
    setFocusedMessage(null);
    setNotice(null);
  }

  function changeMode(next: Mode) {
    if (next === mode) return;
    setMode(next);
    resetEvaluation();
  }

  function changeSample(id: string) {
    setSelectedId(id);
    resetEvaluation();
  }

  function changeDraft(next: Draft) {
    setDraft(next);
    resetEvaluation();
  }

  function addMessage() {
    const last = draft.messages.at(-1)?.role;
    changeDraft({
      ...draft,
      messages: [...draft.messages, { key: nextKey.current++, role: last === "customer" ? "agent" : "customer", content: "" }],
    });
  }

  function copySampleToEditor() {
    if (!sample) return;
    changeDraft({
      channel: sample.channel,
      messages: sample.messages.map((m) => ({ key: nextKey.current++, role: m.role, content: m.content })),
    });
    setMode("custom");
  }

  function jumpToMessage(id: string) {
    const element = document.getElementById(`message-${id}`);
    if (!element) return;
    setFocusedMessage(id);
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
    element.focus({ preventScroll: true });
    // Restart the highlight pulse even if the same message is clicked twice.
    element.classList.remove("evidence-target");
    void element.offsetWidth;
    element.classList.add("evidence-target");
  }

  async function evaluate() {
    // Guard against double-clicks before React re-renders the disabled button.
    if (inFlight.current) return;

    let request: EvaluateRequest;
    if (mode === "sample") {
      if (!sample) return;
      request = { source: "sample", conversationId: sample.id };
    } else {
      if (!customValidation.success) return;
      request = { source: "custom", conversation: customValidation.data };
    }

    const controller = new AbortController();
    inFlight.current = controller;
    setStatus({ state: "loading" });
    setFocusedMessage(null);
    setNotice(null);

    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const accessCode = readAccessCode();
    if (accessCode) headers[ACCESS_CODE_HEADER] = accessCode;

    try {
      const response = await fetch("/api/evaluate", {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        cache: "no-store",
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(CLIENT_TIMEOUT_MS)]),
      });

      let json: unknown;
      try {
        json = await response.json();
      } catch {
        throw new Error(`The server sent an unreadable response (HTTP ${response.status}).`);
      }
      const parsed = EvaluateResponseSchema.safeParse(json);
      if (!parsed.success) throw new Error("The server sent a response in an unexpected format.");
      if (controller.signal.aborted) return;

      setStatus(parsed.data.ok ? { state: "success", result: parsed.data.result } : { state: "error", error: parsed.data.error });
    } catch (error) {
      if (controller.signal.aborted) return; // superseded by a newer action; nothing to show
      const message =
        error instanceof DOMException && error.name === "TimeoutError"
          ? "The evaluation took too long and was stopped."
          : error instanceof TypeError
            ? "Could not reach the server. Check that it is running."
            : error instanceof Error
              ? error.message
              : "The evaluation failed.";
      setStatus({ state: "error", error: clientError(message) });
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }

  const loading = status.state === "loading";
  const canEvaluate = !loading && (mode === "sample" ? Boolean(sample) : customValidation.success);

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      {/* Conversation */}
      <section aria-labelledby="conversation-heading" className="rounded-lg border border-rule bg-surface">
        <div className="flex flex-wrap items-center gap-3 border-b border-rule px-5 py-4">
          <h2 id="conversation-heading" className="text-lg font-semibold">
            Conversation
          </h2>
          <div role="radiogroup" aria-label="Conversation source" className="ml-auto inline-flex rounded-md border border-rule p-0.5">
            {(["sample", "custom"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={mode === option}
                onClick={() => changeMode(option)}
                className={`rounded px-3 py-1 text-sm font-medium focus-visible:outline-2 focus-visible:outline-accent ${
                  mode === option ? "bg-accent text-white" : "text-ink-muted hover:text-ink"
                }`}
              >
                {option === "sample" ? "Sample" : "Custom"}
              </button>
            ))}
          </div>
        </div>

        <div className="px-5 py-5">
          {mode === "sample" ? (
            <>
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm">
                  <span className="font-medium">Sample conversation</span>
                  <select
                    value={selectedId}
                    onChange={(e) => changeSample(e.target.value)}
                    className="rounded-md border border-rule bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    {conversations.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.id}: {c.messages[0].content.slice(0, 60)}
                        {c.messages[0].content.length > 60 ? "…" : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <Button onClick={copySampleToEditor} disabled={!sample}>
                  Edit a copy
                </Button>
              </div>
              {sample && (
                <>
                  <p className="mt-4 text-sm text-ink-muted">
                    {CHANNEL_LABEL[sample.channel]} conversation with {sample.messages.length} messages. Synthetic data.
                  </p>
                  <div className="mt-4">
                    <Transcript messages={sample.messages} citedSeverity={citedSeverity} selectedId={focusedMessage} />
                  </div>
                </>
              )}
            </>
          ) : (
            <>
              <p className="mb-4 text-sm text-ink-muted">
                Write or paste a conversation. Message IDs are assigned by position. Avoid real customer data: content
                is sent to the server&apos;s configured AI provider, which may be a third-party API such as Google
                Gemini.
              </p>
              <CustomEditor
                draft={draft}
                issues={customIssues}
                citedSeverity={citedSeverity}
                selectedId={focusedMessage}
                onChange={changeDraft}
                onAddMessage={addMessage}
              />
            </>
          )}
        </div>
      </section>

      {/* Evaluation */}
      <section aria-labelledby="evaluation-heading" className="rounded-lg border border-rule bg-surface lg:self-start">
        <div className="flex flex-wrap items-center gap-3 border-b border-rule px-5 py-4">
          <h2 id="evaluation-heading" className="text-lg font-semibold">
            Evaluation
          </h2>
          <Button variant="primary" className="ml-auto" onClick={evaluate} disabled={!canEvaluate} aria-busy={loading}>
            {loading && (
              <span
                className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white motion-reduce:animate-none"
                aria-hidden="true"
              />
            )}
            {loading ? "Evaluating…" : precomputed ? "Run live evaluation" : "Evaluate conversation"}
          </Button>
        </div>

        <div className="px-5 py-5" aria-live="polite">
          {notice && <p className="mb-4 rounded-md bg-pass-wash px-4 py-3 text-sm text-pass">{notice}</p>}

          {status.state === "idle" && !precomputed && (
            <div className="max-w-prose text-sm leading-relaxed text-ink-muted">
              <p className="text-base font-medium text-ink">No evaluation yet</p>
              <p className="mt-2">
                Choose a conversation and select Evaluate conversation. The AI model scores it against the company
                policies, and the verdict is calculated from those scores. Each evaluation is one live model request,
                billed when the provider is a paid API.
              </p>
            </div>
          )}

          {status.state === "loading" && (
            <div className="text-sm text-ink-muted">
              <p className="text-base font-medium text-ink">Evaluating</p>
              <p className="mt-2">
                This takes a few seconds with a hosted model, longer with a local one. Changing the conversation
                cancels it.
              </p>
            </div>
          )}

          {status.state === "error" && (
            <div role="alert" className="rounded-md bg-fail-wash px-4 py-3 text-sm text-fail">
              <p className="font-semibold">
                {status.error.code === "unauthorized" ? "Access code required" : "Evaluation failed"}
              </p>
              <p className="mt-1">{status.error.message}</p>
              {status.error.issues && (
                <ul className="mt-2 list-disc pl-5">
                  {status.error.issues.map((issue) => (
                    <li key={`${issue.path}-${issue.message}`}>
                      {issue.path ? `${issue.path}: ` : ""}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              {status.error.code === "unauthorized" && (
                <AccessCodeForm
                  onSaved={() => {
                    setStatus({ state: "idle" });
                    setNotice("Access code saved for this browser tab. Select Run live evaluation to continue.");
                  }}
                />
              )}
              {status.error.retryable && (
                <p className="mt-2 text-ink">
                  {status.error.retryAfterSeconds
                    ? `You can try again in about ${Math.ceil(status.error.retryAfterSeconds)} seconds.`
                    : "You can try again."}
                </p>
              )}
            </div>
          )}

          {precomputed && (
            <p className="mb-5 rounded-md bg-accent-wash px-4 py-3 text-sm text-accent">
              Precomputed result from an earlier Gemini run of this conversation (model {precomputed.metadata.requestedModel}).
              Run live evaluation to score it again.
            </p>
          )}

          {shown && (
            <ResultsPanel
              result={shown}
              policies={policies}
              headingRef={resultHeading}
              onJumpToMessage={jumpToMessage}
            />
          )}
        </div>
      </section>
    </div>
  );
}
