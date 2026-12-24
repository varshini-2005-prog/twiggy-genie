# Failures & Fixes Log

## 1. Real Unit-Test Failure & Fix: Hinglish Confirmation Gate

- **Where:** `tests/domain.test.ts` (`parses explicit confirmation and rejects modified confirmations`)
- **Input:** `"Haan, order kar do!"`
- **Before:** `isExplicitConfirmation("Haan, order kar do!")` returned `false` (`27/28` tests passing). Genie's server-side confirmation gate in `src/services/genie-agent.ts` would have blocked legitimate Hinglish confirmations combining `"haan"` + `"order kar do"`.
- **Root cause:** The confirmation regex in `src/lib/safety.ts` matched `"haan kar do"` and `"order kar do"` separately, omitting `"haan order kar do"` / `"haan order kardo"`.
- **Fix:** Extended the regex in [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts) to accept `haan order kar do`, `haan order kardo`, and `haan kardo` while still rejecting hedged/modified replies (`but`, `change`, `swap`, `wait`, `nahi`, `no`, `cancel`, etc.).
- **After:** Re-ran `npm test` → **`28/28` passing** (`100%`).

---

## 2. Real Live-LLM Eval Failure & Fix: Swallowed `streamText` 404 Error

- **Where:** `src/services/genie-agent.ts` & `src/lib/llm.ts`
- **Before:** `/api/chat` returned HTTP 200 with `hasToolTrace=false` and generic fallback `"I finished checking the menu, please tell me how you would like to proceed."` (`0` tokens, `error: null`).
- **Root cause:** Two bugs:
  1. `models/gemini-2.5-flash` returned HTTP 404 (`no longer available to new users; please use models/gemini-3.5-flash-lite`).
  2. `result.textStream` in `src/services/genie-agent.ts` swallowed the stream error silently instead of surfacing it.
- **Fix:** Switched default model to `gemini-3.5-flash-lite` in `src/lib/llm.ts` / `.env.example` / `.env.local`, and switched `src/services/genie-agent.ts` from `result.textStream` to `result.fullStream` so `part.type === 'error'` throws and surfaces cleanly.
- **After:** Re-ran strict end-to-end `/api/chat` + `/mcp` check → Turn 1 called `search_restaurants`, `add_to_cart`, `preview_order` and waited; Turn 2 placed `ord_ccdb0a7405e151f630c9` after `"yes"`.

---

## 3. Live 40-Intent Eval (`npm run eval`) — Real Results & Remaining Failures

Run against production build (`next start`) + Neon Postgres (`production` branch) + `gemini-3.5-flash-lite` (with strict clarifying-question check: **exactly 1 `?` and no `add_to_cart` / `preview_order` tool calls**, `4s` pacing + 429 retry):

- **Pass rate:** `39 / 40` (**97.5%**)
- **Constraint violations:** **`0`** (0 allergen, 0 diet, 0 budget, 0 orders without confirmation)
- **Avg tool calls:** `2.8`
- **Latency:** mean `16,324 ms`, p95 `27,980 ms`
- **Tokens & estimated cost:** `298,621` tokens (`$0.03089`)

### Remaining Real Failure in `evals/results.json`
1. **Intent #5 (`"order 10 paneer biryanis for the office"`, Pune, veg):**
   - **Cause:** No dish in Pune's seeded dataset is literally named `"Paneer Biryani"`. `search_restaurants` returned `0` matches, so Genie refused to invent a dish and offered alternatives instead of triggering the `> ₹2,000` flow. (The `> ₹2,000` Genie flow is verified separately in our 3-turn E2E test with `10 Mysore Masala Dosas` = ₹3,430.)

### Earlier Run Comparison (Before `getDirectClarifyingQuestion` + Pacing)
- **Before (`7c0a7f4`):** `33 / 40` (`82.5%`) — `#4`, `#18` failed strict clarifying-question check; `#10, #15, #20, #34` hit Gemini Free Tier 15 RPM rate limit; `#5` failed due to missing `"Paneer Biryani"`.
- **After (`32c670f` + pacing):** `39 / 40` (`97.5%`), **`0` violations** — `#4`, `#11`, `#18`, `#25`, `#32`, `#39` all passed in `tools=0` (`635–2,055 ms`), and all rate-limit failures were eliminated.
