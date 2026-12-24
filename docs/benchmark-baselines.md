# Benchmark baselines

Results of `npm run benchmark` against the golden dataset, kept so later models and
prompt versions can be compared under the same conditions (same dataset version,
same prompt version, same scoring code).

**Read every result here with its review status.** Until golden labels are human
reviewed, results measure agreement with draft labels, not accuracy.

## Baseline 1: Gemini, provisional (manually reported)

| | |
|---|---|
| Status | **Provisional.** Every completed case has a label pending human review. |
| Source | Run manually by the project owner and reported on 2026-12-24. The raw JSON report was not saved, so per-case results are not available. |
| Provider / model | Gemini / `gemini-3.1-flash-lite` (served model not recorded) |
| Provider layer | Run before the provider abstraction (Step 8). Gemini requests are unchanged by it, so later Gemini runs remain comparable. |
| Dataset | `golden-v1` (18 cases) |
| Prompt | `judge-v1` |
| Benchmark code | commit `75a5976` |

### Results

| Group | Cases | Completed | Errors |
|---|---|---|---|
| Human-reviewed | 1 | 0 | 1 |
| Provisional | 17 | 17 | 0 |

The only human-reviewed case (gold_014) failed with a provider error, so **there is
no human-reviewed result**. All numbers below come from the 17 provisional cases.

| Metric | Value |
|---|---|
| Verdict accuracy | 82.4% (14/17) |
| Violation precision | 80.0% (TP 16, FP 4) |
| Violation recall | 100% (TP 16, FN 0) |
| F1 | 88.9% |
| Evidence match | 100% of true positives |
| Mean latency | 3,157 ms |
| Total tokens (completed cases) | 69,204 (about 4,071 per case) |

Error: `gold_014` failed with a provider error, HTTP 503 (model under high demand).
The run does not retry, so the case was recorded as an error and excluded from the
metrics.

### Consistency check

The reported numbers agree with each other: 16 / (16 + 4) = 80% precision,
16 / (16 + 0) = 100% recall, F1 = 2 × 0.8 × 1 / 1.8 = 88.9%, and 14 / 17 = 82.4%.
The 16 true positives with no false negatives match the 16 required violations
in the 17 completed cases.

### Interpretation and limits

- The model found every required violation (recall 100%) but reported 4 violations
  that the draft labels do not list as required or acceptable. Without per-case
  output it is unknown which cases and policies those were. They may be model
  errors or missing acceptable violations in the labels.
- 3 of 17 verdicts did not match. Which cases is not recorded.
- 17 cases, single run: one case changes verdict accuracy by about 6 points.
  Run-to-run variation has not been measured.
- The one critical-policy case decided by human review (gold_014) is not covered.

### To reproduce with per-case detail

```bash
npm run benchmark -- --yes --json > baseline-gemini.json   # 18 billed requests
```

Keep the JSON (outside the repository if it should stay private) so false positives
and verdict misses can be inspected per case.
