# Failures & Fixes Log

## Failure 1 — Hinglish confirmation rejected by server-side confirmation gate (real test failure)

- **Found in:** `tests/domain.test.ts` (`parses explicit confirmation and rejects modified confirmations`)
- **Input:** `"Haan, order kar do!"`
- **Before:** `isExplicitConfirmation("Haan, order kar do!")` returned `false` (27/28 tests passing, 1 failure). Genie's server-side confirmation gate would have blocked legitimate Hinglish confirmations combining `"haan"` + `"order kar do"`.
- **Root cause:** The confirmation regex in `src/lib/safety.ts` matched `"haan kar do"` and `"order kar do"` separately, omitting the combined phrasing `"haan order kar do"` / `"haan order kardo"`.
- **Fix:** Extended the regex in [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts) to include `haan order kar do`, `haan order kardo`, and `haan kardo` while keeping the rejection list for hedged/modified replies (`but`, `change`, `swap`, `wait`, `nahi`, `no`, `cancel`, etc.).
- **After:** Re-running `npm test` to verify 28/28 passing.

## End-to-End LLM Eval Failures

_Pending live `npm run eval` once `GOOGLE_GENERATIVE_AI_API_KEY` (or `GROQ_API_KEY`) and Neon `DATABASE_URL` are supplied. Honest failures from `evals/results.json` will be appended here._
