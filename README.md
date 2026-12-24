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
npm run check          # all offline checks (data, scoring, mocked Gemini) — no API calls
npm run typecheck
npm run lint
npm run smoke:gemini   # OPT-IN: real Gemini API calls (may be billed)
```
