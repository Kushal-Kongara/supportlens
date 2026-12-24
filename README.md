# SupportLens

A lightweight, AI-powered platform for evaluating the quality of customer support conversations.

## Objective

Support teams handle thousands of conversations but can only manually review a small sample.
SupportLens aims to automatically score support interactions against quality criteria
(e.g. accuracy, empathy, resolution, tone) so teams can spot coaching opportunities and
track quality trends without reading every transcript.

## Status

Early setup. Project scaffolding only — no features yet.

## Tech stack

- [Next.js](https://nextjs.org) (App Router) + TypeScript
- Tailwind CSS
- ESLint

## Getting started

Requires Node.js 22+.

```bash
npm install
npm run dev      # start dev server at http://localhost:3000
npm run build    # production build
npm start        # serve the production build
npm run lint     # lint the codebase
```

## Playground

`npm run dev`, then open http://localhost:3000. Pick a sample conversation or write
a custom one, then select **Evaluate conversation**. Nothing is evaluated on page load;
each click is one live, billed Gemini request.

### `POST /api/evaluate`

Contract: `src/lib/api/evaluate-contract.ts` (shared by server and browser).

```jsonc
{ "source": "sample", "conversationId": "conv_006" }
{ "source": "custom", "conversation": { "channel": "chat",
  "messages": [{ "role": "customer", "content": "…" }, { "role": "agent", "content": "…" }] } }
```

Limits: 64 KB body, 2–40 messages, 2,000 characters per message, 20,000 in total, at
least one customer and one agent message. Custom message IDs are assigned by position
(`msg_001`, `msg_002`, …).

| Status | Code | Meaning |
|---|---|---|
| 200 | — | `{ ok: true, result }` |
| 400 | `invalid_json`, `invalid_request` | Malformed or out-of-limits input (field `issues` included) |
| 404 | `not_found` | Unknown sample conversation |
| 413 | `payload_too_large` | Body over 64 KB |
| 415 | `unsupported_media_type` | Not `application/json` |
| 429 | `rate_limited` | Provider rate limit; honours `Retry-After` |
| 502 | `invalid_ai_response`, `provider_error` | AI output failed validation, or provider error |
| 503 | `not_configured` | Missing or rejected credentials, or unavailable model |
| 504 | `timeout` | Provider did not respond in time |

There are no automatic retries, in the server or the UI.

> **Not safe to deploy publicly as-is.** Anyone who can reach `/api/evaluate` can spend
> your Gemini quota. Before deploying, add authentication, per-user rate limiting and
> bot protection, and set a spending cap with the provider. The request limits above
> bound the cost of one request, not the number of requests.

### Manual test: browser to Gemini

1. Set `GEMINI_API_KEY` and `GEMINI_MODEL` in `.env.local`, then `npm run dev`.
2. Open http://localhost:3000. In DevTools → Network, confirm **no** `/api/evaluate`
   request appears on load.
3. Select `conv_006`, then **Evaluate conversation** (one billed request). Expect the
   button to disable and show "Evaluating…", then a **Fail** verdict with critical
   findings for POL-SEC-001 and POL-IDV-001, and the finding count shown separately
   from the unique policy count.
4. Click an evidence ID (e.g. `msg_006_02`): the transcript scrolls to that message,
   highlights it, and moves keyboard focus to it.
5. Check run details: latency, token counts, requested and served model, prompt version.
6. Double-click **Evaluate conversation** quickly on another sample: only one request
   appears in the Network tab.
7. Switch to **Custom**: an agent-only conversation shows "Include at least one
   customer message" and the button stays disabled. Use **Edit a copy** on a sample,
   evaluate it, and confirm evidence IDs (`msg_00N`) jump to editor rows.
8. Change the conversation after a result: the result clears (it no longer matches).
9. Error path without spending tokens: stop the server, run
   `GEMINI_API_KEY= GEMINI_MODEL= npm run dev`, and evaluate. Expect "The AI provider
   is not configured…" (HTTP 503).

### Manual test results (2026-12-24)

Tested against a production build (`npm run build && npm start`) with live Gemini:

| Check | Result |
|---|---|
| Evaluate `conv_001` | Passed: evaluation completed and results displayed |
| Evaluate `conv_006` | Passed: evaluation completed and results displayed |
| Evidence navigation (click a message ID) | Passed |
| Switching conversations clears the previous result | Passed |
| Missing credentials show the "not configured" error | Passed |

### Known issue: development-mode WebSocket

An unresolved WebSocket issue was observed when running the development server
(`npm run dev`). It was not seen with the production build above. The root cause
has not been investigated yet, and the exact error was not recorded here. Until it
is resolved, use the production build for end-to-end testing.

## Evaluation engine

Each conversation is judged by Gemini (LLM-as-a-judge), then deterministic code
decides the outcome:

- **Gemini returns** per-criterion scores and rationales, policy findings (policy ID +
  supporting message IDs), a summary and coaching. Policy and message IDs are
  restricted to the knowledge base and the conversation being evaluated; anything
  else is rejected.
- **Code computes** each violation's severity (from `src/data/policies.json` only), the
  weighted overall score, and the verdict. Any critical violation is an automatic fail.
- **Metadata** records the prompt version, requested and served model, latency and
  token usage for every result.

### Findings vs. violated policies

`violations` lists individual **findings**, not unique policies. One policy can be
breached several times, in different ways or messages, so "4 findings across 2
policies" is normal. Count unique `policyId`s for "which policies were violated".
The number of findings does not change the verdict or the overall score.

### Known limitations (not yet verified)

- **Evaluation accuracy is unmeasured.** Scores and findings have not been compared
  against human-labelled expectations; a single live run succeeding shows the
  pipeline works, not that its judgements are correct or consistent.
- **Real-model prompt-injection resistance is unverified.** Tests prove the
  deterministic defences (fenced and escaped data, strict output schema, recomputed
  verdict and severity) with a mocked model. They cannot show how the real model
  behaves when a message tries to manipulate it — in particular, an injection could
  still cause the model to under-report findings or inflate scores.

## Environment variables

Secrets live in `.env.local` (git-ignored). Never commit real keys.

```bash
cp .env.example .env.local   # then fill in GEMINI_API_KEY and GEMINI_MODEL
```

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Gemini API key (server-only) |
| `GEMINI_MODEL` | Gemini model ID; list options with `npm run smoke:gemini -- --list-models` |

## Checks

```bash
npm run check          # all offline checks (data, scoring, mocked Gemini, mocked judge) — no API calls
npm run typecheck
npm run lint
npm run smoke:gemini   # OPT-IN: real Gemini API calls (may be billed)
npm run evaluate:conversation -- conv_006          # OPT-IN: evaluate one conversation with Gemini (billed)
npm run evaluate:conversation -- conv_006 --json   # same, full JSON result
```
