"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { CHANNEL_LABEL, ConversationList } from "@/components/playground/conversation-list";
import { CustomEditor, type Draft } from "@/components/playground/custom-editor";
import { ResultsPanel } from "@/components/playground/results-panel";
import { Transcript, type MessageEvidence } from "@/components/playground/transcript";
import { SEVERITY_RANK } from "@/components/ui/badges";
import { Button } from "@/components/ui/button";
import {
  ACCESS_CODE_HEADER,
  CustomConversationInputSchema,
  EvaluateResponseSchema,
  type ApiError,
  type EvaluateRequest,
} from "@/lib/api/evaluate-contract";
import { conversationTopic } from "@/lib/conversation-topics";
import type { Conversation } from "@/lib/schemas/conversation";
import type { EvaluationResult, Verdict } from "@/lib/schemas/evaluation";
import type { Policy } from "@/lib/schemas/policy";

/** Client-side ceiling, above the server's model deadline (60 s). */
const CLIENT_TIMEOUT_MS = 150_000;
const CUSTOM_KEY = "custom";
const ACCESS_STORAGE_KEY = "supportlens.accessCode";

type Mode = "sample" | "custom";
type Origin = "saved" | "live";
type Entry = { result: EvaluationResult; origin: Origin };
/** The request for one conversation; finished results live in `results`. */
type Pending = { key: string; state: "loading"; since: number } | { key: string; state: "error"; error: ApiError };

const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });

function clientError(message: string, retryable = true): ApiError {
  return { code: "internal_error", message, retryable };
}

/** Wall-clock start time of a request (event handlers only). */
function startTime(): number {
  return Date.now();
}

function readAccessCode(): string | null {
  try {
    return sessionStorage.getItem(ACCESS_STORAGE_KEY);
  } catch {
    return null;
  }
}

function LoadingState({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));

  return (
    <div>
      <div className="flex items-center gap-3 rounded-xl border border-rule bg-surface p-4">
        <span
          aria-hidden="true"
          className="size-5 shrink-0 animate-spin rounded-full border-2 border-accent/25 border-t-accent motion-reduce:animate-none"
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Reviewing the conversation</p>
          <p className="text-sm text-ink-muted">Checking each agent reply against the company policies.</p>
        </div>
        <span className="text-sm tabular-nums text-ink-faint" aria-hidden="true">
          {seconds}s
        </span>
      </div>
      <div aria-hidden="true" className="mt-6 flex flex-col gap-3">
        <div className="skeleton h-36" />
        <div className="skeleton mt-3 h-4 w-32" />
        <div className="skeleton h-20" />
        <div className="skeleton h-20" />
      </div>
    </div>
  );
}

function EmptyState({ liveEnabled }: { liveEnabled: boolean }) {
  return (
    <div className="rounded-xl border border-dashed border-rule-strong bg-surface p-5">
      <p className="text-sm font-medium">No evaluation yet</p>
      <p className="mt-1 text-sm leading-relaxed text-ink-muted">
        {liveEnabled
          ? "Select Evaluate conversation to score it against the company policies. Each run is one live AI request."
          : "There is no saved evaluation for this conversation, and live evaluation is turned off in this demo."}
      </p>
    </div>
  );
}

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
      <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm text-ink">
        <span className="font-medium">Access code</span>
        <input
          type="password"
          autoComplete="off"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className="rounded-md border border-rule-strong bg-surface px-3 py-2 focus-visible:outline-2 focus-visible:outline-accent"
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
  savedResults,
  savedAt,
  liveEnabled,
}: {
  conversations: readonly Conversation[];
  policies: readonly Policy[];
  /** Precomputed Gemini results by sample conversation ID, available immediately. */
  savedResults: Readonly<Record<string, EvaluationResult>>;
  savedAt: string | null;
  /** False in demo mode: live controls are hidden (the API refuses live runs anyway). */
  liveEnabled: boolean;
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
  /** Current result per conversation: saved results first, replaced by live runs. */
  const [results, setResults] = useState<Record<string, Entry>>(() =>
    Object.fromEntries(Object.entries(savedResults).map(([id, result]) => [id, { result, origin: "saved" as const }])),
  );
  const [pending, setPending] = useState<Pending | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [focusedMessage, setFocusedMessage] = useState<string | null>(null);
  const [activeFinding, setActiveFinding] = useState<number | null>(null);
  const [focusRequest, setFocusRequest] = useState(0);

  const inFlight = useRef<AbortController | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  const sample = conversations.find((c) => c.id === selectedId);
  const currentKey = mode === "sample" ? selectedId : CUSTOM_KEY;
  const entry = results[currentKey] ?? null;
  const result = entry?.result ?? null;
  const loading = pending?.key === currentKey && pending.state === "loading";
  const error = pending?.key === currentKey && pending.state === "error" ? pending.error : null;

  const customValidation = useMemo(
    () =>
      CustomConversationInputSchema.safeParse({
        channel: draft.channel,
        messages: draft.messages.map(({ role, content }) => ({ role, content })),
      }),
    [draft],
  );
  const customIssues = customValidation.success ? [] : [...new Set(customValidation.error.issues.map((i) => i.message))];

  const evidence = useMemo(() => {
    const map = new Map<string, MessageEvidence>();
    for (const v of result?.violations ?? []) {
      for (const id of v.messageIds) {
        const cited = map.get(id);
        if (!cited) map.set(id, { severity: v.severity, policyIds: [v.policyId] });
        else {
          if (SEVERITY_RANK[v.severity] > SEVERITY_RANK[cited.severity]) cited.severity = v.severity;
          if (!cited.policyIds.includes(v.policyId)) cited.policyIds.push(v.policyId);
        }
      }
    }
    return map;
  }, [result]);

  const highlighted = useMemo(
    () => new Set(activeFinding !== null && result ? (result.violations[activeFinding]?.messageIds ?? []) : []),
    [activeFinding, result],
  );

  const verdicts = useMemo(() => {
    const map: Record<string, Verdict> = {};
    for (const [key, e] of Object.entries(results)) if (key !== CUSTOM_KEY) map[key] = e.result.verdict;
    return map;
  }, [results]);

  // Abort any in-flight request when the page unmounts.
  useEffect(() => () => inFlight.current?.abort(), []);

  // Move focus to a new live result so keyboard and screen-reader users land on it.
  useEffect(() => {
    if (focusRequest > 0) resultHeading.current?.focus();
  }, [focusRequest]);

  /** Leaving a conversation cancels its request; finished results are kept. */
  function cancelPending() {
    inFlight.current?.abort();
    inFlight.current = null;
    setPending(null);
    setNotice(null);
    setFocusedMessage(null);
    setActiveFinding(null);
  }

  function selectSample(id: string) {
    setMode("sample");
    setSelectedId(id);
    cancelPending();
  }

  function selectCustom() {
    if (mode === "custom" || !liveEnabled) return;
    setMode("custom");
    cancelPending();
  }

  /** Editing the draft makes its previous result stale. */
  function changeDraft(next: Draft) {
    setDraft(next);
    setResults((previous) => {
      const rest = { ...previous };
      delete rest[CUSTOM_KEY];
      return rest;
    });
    if (mode === "custom") cancelPending();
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
    cancelPending();
  }

  function pulse(element: HTMLElement) {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" });
    element.focus({ preventScroll: true });
    // Restart the highlight even if the same element is chosen twice.
    element.classList.remove("evidence-target");
    void element.offsetWidth;
    element.classList.add("evidence-target");
  }

  function jumpToMessage(id: string) {
    const element = document.getElementById(`message-${id}`);
    if (!element) return;
    setFocusedMessage(id);
    pulse(element);
  }

  function showFinding(policyId: string) {
    const index = result?.violations.findIndex((v) => v.policyId === policyId) ?? -1;
    const element = document.getElementById(`finding-${index}`);
    if (index < 0 || !element) return;
    setActiveFinding(index);
    pulse(element);
  }

  async function evaluate() {
    // Guard against double-clicks before React re-renders the disabled button.
    if (inFlight.current || !liveEnabled) return;

    let request: EvaluateRequest;
    if (mode === "sample") {
      if (!sample) return;
      request = { source: "sample", conversationId: sample.id };
    } else {
      if (!customValidation.success) return;
      request = { source: "custom", conversation: customValidation.data };
    }

    const key = currentKey;
    const controller = new AbortController();
    inFlight.current = controller;
    setPending({ key, state: "loading", since: startTime() });
    setNotice(null);
    setFocusedMessage(null);
    setActiveFinding(null);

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

      if (parsed.data.ok) {
        const finished = parsed.data.result;
        setResults((previous) => ({ ...previous, [key]: { result: finished, origin: "live" } }));
        setPending(null);
        setFocusRequest((n) => n + 1);
      } else {
        setPending({ key, state: "error", error: parsed.data.error });
      }
    } catch (failure) {
      if (controller.signal.aborted) return; // superseded by a newer action; nothing to show
      const message =
        failure instanceof DOMException && failure.name === "TimeoutError"
          ? "The evaluation took too long and was stopped."
          : failure instanceof TypeError
            ? "Could not reach the server. Check your connection and try again."
            : failure instanceof Error
              ? failure.message
              : "The evaluation failed.";
      setPending({ key, state: "error", error: clientError(message) });
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }

  const canRun = !loading && (mode === "sample" ? Boolean(sample) : customValidation.success);
  const title = mode === "custom" ? "Custom conversation" : sample ? conversationTopic(sample.id, sample.messages[0].content) : "";
  const savedLabel = savedAt ? `Saved ${dateFormat.format(new Date(savedAt))}` : "Saved";

  return (
    <div className="lg:grid lg:h-[calc(100dvh-3.5rem)] lg:grid-cols-[minmax(0,1fr)_minmax(22rem,26rem)] xl:grid-cols-[18rem_minmax(0,1fr)_minmax(24rem,28rem)]">
      {/* Sidebar: conversations (wide screens) */}
      <aside aria-label="Conversation list" className="pane hidden overflow-y-auto border-r border-rule bg-surface px-3 py-4 xl:block">
        <div className="flex items-baseline justify-between px-1 pb-3">
          <h2 className="text-sm font-semibold">Conversations</h2>
          <span className="text-xs text-ink-faint">{conversations.length} synthetic</span>
        </div>
        <ConversationList
          conversations={conversations}
          selectedId={selectedId}
          customSelected={mode === "custom"}
          verdicts={verdicts}
          showCustom={liveEnabled}
          onSelect={selectSample}
          onSelectCustom={selectCustom}
        />
      </aside>

      {/* Center: transcript */}
      <section aria-labelledby="conversation-heading" className="pane min-w-0 bg-paper lg:overflow-y-auto">
        <div className="sticky top-14 z-10 border-b border-rule bg-surface px-4 py-3 sm:px-6 lg:top-0">
          <label className="mb-3 flex flex-col gap-1 text-xs font-medium text-ink-muted xl:hidden">
            Conversation
            <select
              value={mode === "custom" ? CUSTOM_KEY : selectedId}
              onChange={(e) => (e.target.value === CUSTOM_KEY ? selectCustom() : selectSample(e.target.value))}
              className="rounded-lg border border-rule bg-surface px-3 py-2 text-sm font-normal text-ink focus-visible:outline-2 focus-visible:outline-accent"
            >
              {conversations.map((c) => (
                <option key={c.id} value={c.id}>
                  {conversationTopic(c.id, c.messages[0].content)}
                </option>
              ))}
              {liveEnabled && <option value={CUSTOM_KEY}>Custom conversation</option>}
            </select>
          </label>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <div className="min-w-0 flex-1">
              <h1 id="conversation-heading" className="truncate text-base font-semibold tracking-tight sm:text-lg">
                {title}
              </h1>
              <p className="mt-0.5 text-xs text-ink-faint">
                {mode === "sample" && sample
                  ? `${CHANNEL_LABEL[sample.channel]}, ${sample.messages.length} messages, agent ${sample.agentId}, ${sample.id}`
                  : `${draft.messages.length} messages, written in the editor below`}
              </p>
            </div>
            {liveEnabled && mode === "sample" && (
              <Button onClick={copySampleToEditor} disabled={!sample}>
                Edit a copy
              </Button>
            )}
            {liveEnabled && (
              <Button variant="primary" onClick={evaluate} disabled={!canRun} aria-busy={loading}>
                {loading && (
                  <span
                    className="size-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                )}
                {loading ? "Evaluating…" : result ? "Run live evaluation" : "Evaluate conversation"}
              </Button>
            )}
          </div>
        </div>

        <div className="mx-auto max-w-3xl px-4 py-5 sm:px-6">
          {mode === "sample" ? (
            sample && (
              <Transcript
                messages={sample.messages}
                evidence={evidence}
                highlighted={highlighted}
                selectedId={focusedMessage}
                onShowFinding={showFinding}
              />
            )
          ) : (
            <>
              <p className="mb-4 rounded-lg border border-caution/20 bg-caution-wash px-3.5 py-2.5 text-sm text-caution">
                Avoid real customer data: content is sent to the server&apos;s AI provider (Google Gemini). Message IDs are
                assigned by position.
              </p>
              <CustomEditor
                draft={draft}
                issues={customIssues}
                evidence={evidence}
                highlighted={highlighted}
                selectedId={focusedMessage}
                onChange={changeDraft}
                onAddMessage={addMessage}
              />
            </>
          )}
        </div>
      </section>

      {/* Right: evaluation */}
      <section
        aria-labelledby={result ? "result-heading" : "evaluation-heading"}
        className="pane border-t border-rule bg-surface px-4 py-5 sm:px-6 lg:overflow-y-auto lg:border-t-0 lg:border-l"
      >
        <div className="mb-4 flex items-center gap-2">
          <h2 id="evaluation-heading" className="text-sm font-semibold">
            Evaluation
          </h2>
          {result && !loading && (
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                entry?.origin === "live" ? "bg-pass-wash text-pass" : "bg-subtle text-ink-muted"
              }`}
            >
              {entry?.origin === "live" ? "Live result" : savedLabel}
            </span>
          )}
        </div>

        <div aria-live="polite">
          {loading && pending?.state === "loading" && <LoadingState since={pending.since} />}

          {!loading && error && (
            <div role="alert" className="mb-6 rounded-xl border border-fail/20 bg-fail-wash px-4 py-3 text-sm text-fail">
              <p className="font-semibold">{error.code === "unauthorized" ? "Access code required" : "Evaluation failed"}</p>
              <p className="mt-1">{error.message}</p>
              {error.issues && (
                <ul className="mt-2 list-disc pl-5">
                  {error.issues.map((issue) => (
                    <li key={`${issue.path}-${issue.message}`}>
                      {issue.path ? `${issue.path}: ` : ""}
                      {issue.message}
                    </li>
                  ))}
                </ul>
              )}
              {error.code === "unauthorized" && (
                <AccessCodeForm
                  onSaved={() => {
                    setPending(null);
                    setNotice("Access code saved for this browser tab. Run the evaluation again to continue.");
                  }}
                />
              )}
              {error.retryable && (
                <p className="mt-2 text-ink">
                  {error.retryAfterSeconds
                    ? `You can try again in about ${Math.ceil(error.retryAfterSeconds)} seconds.`
                    : "You can try again."}
                </p>
              )}
            </div>
          )}

          {!loading && notice && <p className="mb-6 rounded-xl bg-pass-wash px-4 py-3 text-sm text-pass">{notice}</p>}

          {!loading && result && (
            <ResultsPanel
              result={result}
              policies={policies}
              headingRef={resultHeading}
              activeFinding={activeFinding}
              onPointFinding={setActiveFinding}
              onJumpToMessage={jumpToMessage}
            />
          )}

          {!loading && !result && !error && <EmptyState liveEnabled={liveEnabled} />}
        </div>
      </section>
    </div>
  );
}
