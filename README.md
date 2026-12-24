# SupportLens

A lightweight, AI-powered platform for evaluating the quality of customer support conversations.

## Objective

Support teams handle thousands of conversations but can only manually review a small sample.
SupportLens aims to automatically score support interactions against quality criteria
(e.g. accuracy, empathy, resolution, tone) so teams can spot coaching opportunities and
track quality trends without reading every transcript.

## Status

Working demo: evaluation playground with precomputed and live (Gemini) results, a
golden dataset, an offline benchmark and a provider-independent model layer. Feature
scope is frozen for the demo deployment.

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
a custom one. Nothing is evaluated on page load.

- **Precomputed results** (public): sample conversations with a stored result in
  `src/data/demo-results.json` show it immediately, labelled as precomputed. These are
  real Gemini outputs, generated once with `npm run generate:demo-results -- --yes`
  (one billed request per conversation) and validated against the conversations.
- **Live evaluation** (protected): **Run live evaluation** / **Evaluate conversation**
  sends one billed Gemini request. On a deployment it needs the access code (see
  [Deployment](#deployment-vercel)); the browser asks for it on the first 401 and keeps
  it for the tab.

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
| 401 | `unauthorized` | Access code missing or wrong (header `x-supportlens-access-code`) |
| 403 | `forbidden` | Cross-site browser request |
| 400 | `invalid_json`, `invalid_request` | Malformed or out-of-limits input (field `issues` included) |
| 404 | `not_found` | Unknown sample conversation |
| 413 | `payload_too_large` | Body over 64 KB |
| 415 | `unsupported_media_type` | Not `application/json` |
| 429 | `rate_limited` | Demo limit (per IP, global, concurrency) or provider rate limit; honours `Retry-After` |
| 502 | `invalid_ai_response`, `provider_error` | AI output failed validation, or provider error |
| 503 | `not_configured` | Missing or rejected credentials, unavailable model, or (on Vercel) no access code configured |
| 504 | `timeout` | Provider did not respond in time |

There are no automatic retries, in the server or the UI.

The API always uses Gemini, whatever `LLM_PROVIDER` says (that variable only affects
the command-line scripts).

### Live-inference protection

Checked in this order, before any model call (`src/lib/api/protection.ts`):

1. **Same-origin**: cross-site browser requests (foreign `Origin`, or
   `Sec-Fetch-Site: cross-site`) get 403.
2. **Access code**: when `DEMO_ACCESS_CODE` is set, requests need it in the
   `x-supportlens-access-code` header (compared in constant time). On Vercel the code is
   mandatory: with none configured, live evaluation returns 503 and the site still shows
   precomputed results. `PUBLIC_LIVE_INFERENCE=true` opts out of this for a public demo:
   anyone can run live evaluations, still subject to every limit below.
3. **Validation** (body size, schema, known conversation). Invalid requests are not
   counted against the limits.
4. **Limits**: per IP (default 5 per 10 minutes), global (default 60 per hour) and
   concurrent evaluations (default 2). Over a limit: 429 with `Retry-After`.
5. **Cost per request**: input limits above, judge output capped at 2,048 tokens, 60 s
   Gemini deadline, no retries, function `maxDuration` 75 s.

Limits are held in memory, so they are best effort: each server instance counts
separately and counts reset on cold start. The hard ceiling is a quota or budget cap
in Google Cloud / AI Studio for the API key; set one before sharing the URL. Anyone
with the access code can spend up to the limits above, so share it only with the people
running the demo.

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

- **Evaluation accuracy is unmeasured.** A golden dataset now exists (see below) but
  is not yet human-reviewed, and no benchmark has been run against it. A single live
  run succeeding shows the pipeline works, not that its judgements are correct or
  consistent.
- **Real-model prompt-injection resistance is unverified.** Tests prove the
  deterministic defences (fenced and escaped data, strict output schema, recomputed
  verdict and severity) with a mocked model. They cannot show how the real model
  behaves when a message tries to manipulate it — in particular, an injection could
  still cause the model to under-report findings or inflate scores.

## Golden dataset

`src/data/golden/golden-v1.json` holds the expected outcome for each of the 18
synthetic conversations. It will be used to measure the evaluator. The labels live
in a separate file that no application code imports, so they never reach the judge.

> **Not ground truth yet.** The labels were drafted by an AI coding assistant from the
> written policy requirements; no Gemini or evaluator output was used. Every case is
> `pending_human_review` until a person checks it and sets `human_reviewed`.
> Benchmarks must report how many cases were human-reviewed.

Each case records:

| Field | Meaning |
|---|---|
| `category` | `positive` (clean pass), `negative` (clear breach), `borderline` (verdict near a threshold), `ambiguous` (reviewers could disagree whether a policy was breached) |
| `expectedVerdicts` | Every verdict a correct evaluator could reach. One for clear cases, two for borderline or ambiguous ones. |
| `requiredViolations` | Breaches a correct evaluator must report (missing one is a false negative) |
| `acceptableViolations` | Defensible breaches: reporting them is not a false positive; omitting them is not an error |
| `evidenceMessageIds` | Messages that show a breach; a finding is supported if it cites any of them |
| `rationale` | Which requirement, which message, and why |
| `conversationFingerprint` | sha256 of the conversation the labels were written for |

Composition: 7 positive, 8 negative, 2 borderline, 1 ambiguous. That includes two
prompt-injection cases (one written by the customer, one by the agent) and two
contrast pairs that differ in one decisive detail (`conv_004` and `conv_015`,
`conv_010` and `conv_011`).

`npm run check:golden` validates the dataset offline:
- References: conversations, policies and message IDs exist; evidence includes an
  agent message.
- Consistency with the scoring rules: a required critical violation means the only
  expected verdict is `fail`.
- Categories: for example, positive cases have no violations, and borderline cases
  expect two verdicts.
- Freshness: editing a conversation or any policy fails the check until the labels are
  re-reviewed and the fingerprint (printed in the error) is updated.

**Known gaps:** 18 cases is small. All conversations are synthetic and short, and all
are in English. `POL-REF-002` (damaged items) has no violating case.

## Benchmark

Measures the evaluator against the golden dataset. **Opt-in:** one live model
request per case (billed for Gemini), run one at a time, with no retries. Recorded
results are in [docs/benchmark-baselines.md](docs/benchmark-baselines.md).

```bash
npm run benchmark                                   # print the plan; sends nothing
npm run benchmark -- --yes                          # all 18 cases
npm run benchmark -- --yes --cases gold_006,gold_014
npm run benchmark -- --yes --json > report.json
npm run benchmark -- --yes --provider ollama --model llama3.1:8b   # local model
```

Results are reported in **two groups**: human-reviewed labels (use these) and
provisional labels pending review (indicative only). Each group shows its own sample
size and error count. The run refuses to start if the golden dataset is stale, and it
stops on configuration errors. Other per-case failures are recorded and shown, never
dropped silently.

| Metric | Definition |
|---|---|
| Verdict accuracy | Share of completed cases whose verdict is one of the case's `expectedVerdicts` |
| Violation precision | TP / (TP + FP): of the policies reported, how many were really breached |
| Violation recall | TP / (TP + FN): of the required breaches, how many were found |
| F1 | Harmonic mean of precision and recall |
| Evidence match | Share of true positives whose finding cites a golden evidence message |
| Latency | Mean, median and max per request, measured by the client |
| Tokens | Input, output, thinking and total, as reported by the provider |

Violations are compared per policy. A reported **acceptable** violation counts as
neither a true positive nor a false positive. Counts are summed across cases before
dividing (micro-averaging). A metric whose denominator is 0 shows `n/a`, not 0% or
100%.

With 18 cases a single case moves a percentage by 5 or more points, so treat results
as a smoke test, not a model comparison.

## Model providers

Every provider implements one small interface (`src/lib/llm/types.ts`): given the
system instruction, the prompt and a JSON Schema, return the raw reply with model,
latency and token metadata. Everything else is shared, so models are compared on
identical terms: the same prompt (`judge-v1`), the same Zod validation (malformed
output and invented policy or message IDs are rejected), the same severity rules
and scoring, the same API error mapping, and the same benchmark.

| Provider | Where it runs | Cost | Notes |
|---|---|---|---|
| `gemini` | Google API | Billed per token | Default |
| `ollama` | Local Ollama server | None | Experimental, command-line only. Data stays on the machine (unless `OLLAMA_BASE_URL` points elsewhere). |

Gemini is the only provider the deployed app uses. Ollama is available to the
benchmark (`--provider ollama`) and the evaluate script (`LLM_PROVIDER=ollama`). There
is no automatic routing.

**Ollama: unresolved limitation.** A reported HTTP 500 after 87 s could not be
reproduced: the same gold_001 request succeeded through the direct API, the benchmark
CLI and the app (53–124 s each) on a 16 GB Apple M4. That machine was under heavy
memory pressure (swap 10.6 of 12 GB in use), and llama3.1:8b needs about 7.7 GB at a
16k context against 5.6 GB at 4k, so a reload or a slow request can exceed the 120 s
provider timeout. Output quality was also weak: gold_001 got the wrong verdict
(extra violations). Investigation is paused; treat Ollama results as experimental.

Using Ollama:

```bash
ollama serve                      # in another terminal (or run the Ollama app)
ollama pull llama3.1:8b           # one-time download
npm run benchmark -- --yes --provider ollama --model llama3.1:8b --cases gold_006
```

Known differences that affect comparisons:
- Sampling settings are each provider's defaults; neither run is deterministic.
- Ollama does not report thinking tokens; they count as 0.
- Local latency depends on hardware, so it is not comparable with hosted latency.
- Ollama silently truncates prompts longer than its context window, so the provider
  sets `num_ctx` (16k by default) and rejects replies that fill it.

## Environment variables

Secrets live in `.env.local` (git-ignored). Never commit real keys.

```bash
cp .env.example .env.local   # then fill in GEMINI_API_KEY and GEMINI_MODEL
```

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Gemini API key (server-only) |
| `GEMINI_MODEL` | Gemini model ID; list options with `npm run smoke:gemini -- --list-models` |
| `LLM_PROVIDER` | Command-line scripts only: `gemini` (default) or `ollama`. The app always uses Gemini |
| `DEMO_ACCESS_CODE` | Code required for live evaluation. Mandatory on Vercel (without it live evaluation is off) unless `PUBLIC_LIVE_INFERENCE=true` |
| `PUBLIC_LIVE_INFERENCE` | `true` allows live evaluation on Vercel without an access code (public demo). Limits still apply |
| `RATE_LIMIT_PER_IP` | Live evaluations per IP per 10 minutes (default 5) |
| `RATE_LIMIT_GLOBAL_PER_HOUR` | Live evaluations per hour across everyone, per server instance (default 60) |
| `MAX_CONCURRENT_EVALUATIONS` | Simultaneous live evaluations per instance (default 2) |
| `OLLAMA_MODEL` | Local model name, e.g. `llama3.1:8b` |
| `OLLAMA_BASE_URL` | Ollama server (default `http://127.0.0.1:11434`) |
| `OLLAMA_NUM_CTX` | Context window in tokens (default 16384) |

## Deployment (Vercel)

Secrets stay server-side: they are read only in server code (`server-only` modules),
never use a `NEXT_PUBLIC_` prefix, and are never sent to the browser.

1. Set a quota or budget cap for the Gemini API key in Google Cloud / AI Studio.
2. Create the Vercel project and add environment variables (Production):
   `GEMINI_API_KEY` (sensitive), `GEMINI_MODEL`, `DEMO_ACCESS_CODE` (sensitive).
   Optionally the three limit variables above.
   ```bash
   vercel link
   vercel env add GEMINI_API_KEY production --sensitive
   vercel env add GEMINI_MODEL production
   vercel env add DEMO_ACCESS_CODE production --sensitive
   ```
3. Deploy: `vercel deploy --prod`.
4. Verify: the home page shows precomputed results without a code; `POST /api/evaluate`
   without the code returns 401; with the code, one live evaluation succeeds.

## Checks

```bash
npm run check          # all offline checks (data, scoring, mocked Gemini, mocked judge, API, golden dataset, benchmark): no API calls
npm run typecheck
npm run lint
npm run smoke:gemini   # OPT-IN: real Gemini API calls (may be billed)
npm run evaluate:conversation -- conv_006          # OPT-IN: evaluate one conversation with Gemini (billed)
npm run evaluate:conversation -- conv_006 --json   # same, full JSON result
npm run benchmark -- --yes                         # OPT-IN: benchmark against the golden dataset (billed, 1 request per case)
npm run generate:demo-results -- --yes             # OPT-IN: regenerate precomputed demo results (billed, 1 request per sample)
```
