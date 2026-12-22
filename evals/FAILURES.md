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

Run against production build (`next start`) + Neon Postgres (`production` branch) + `gemini-3.5-flash-lite` (with strict clarifying-question check: **exactly 1 `?` and no `add_to_cart` / `preview_order` tool calls**):

- **Pass rate:** `33 / 40` (**82.5%**)
- **Constraint violations:** **`0`** (0 allergen, 0 diet, 0 budget, 0 orders without confirmation)
- **Avg tool calls:** `3.05`
- **Latency:** mean `11,937 ms`, p95 `28,290 ms`
- **Tokens & estimated cost:** `278,777` tokens (`$0.02898`)

### Remaining Real Failures in `evals/results.json`
1. **Intent #4 (`"something nice"`, Delhi, veg):**
   - **Cause:** Caught by the stricter clarifying-question check — Genie proceeded to call `add_to_cart`/`preview_order` (`tools=5`) instead of asking a single clarifying question without modifying the cart.
2. **Intent #5 (`"order 10 paneer biryanis for the office"`, Pune, veg):**
   - **Cause:** No dish in Pune's seeded dataset is literally named `"Paneer Biryani"`. `search_restaurants` returned `0` matches, so Genie refused to invent a dish and offered alternatives instead of triggering the `> ₹2,000` flow.
3. **Intent #18 (`"make it two"`, Chennai, veg):**
   - **Cause:** Failed the stricter single-question check (`Expected a clarifying question`).
4. **Intents #10, #15, #20, #34:**
   - **Cause:** Gemini Free Tier rate limit (`15` requests/minute on `gemini-3.5-flash-lite`: `generate_content_free_tier_requests, limit: 15`).
   - **Handling:** `fullStream` error handling caught and surfaced the 429 quota error cleanly (`0` constraint violations).
