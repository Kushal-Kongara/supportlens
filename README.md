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
