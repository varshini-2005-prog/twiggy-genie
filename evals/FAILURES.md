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

Run against production build (`next start`) + Neon Postgres (`production` branch) + `gemini-3.5-flash-lite`:

- **Pass rate:** `38 / 40` (**95.0%**)
- **Constraint violations:** **`0`** (0 allergen, 0 diet, 0 budget, 0 orders without confirmation)
- **Avg tool calls:** `2.95`
- **Latency:** mean `15,510 ms`, p95 `33,754 ms`
- **Tokens & estimated cost:** `311,059` tokens (`$0.03241`)

### Remaining Real Failures in `evals/results.json`
1. **Intent #5 (`"order 10 paneer biryanis for the office"`, Pune, veg):**
   - **Cause:** No dish in Pune's seeded dataset is literally named `"Paneer Biryani"` (only `"Veg Biryani"`, `"Paneer Butter Masala"`, etc.). `search_restaurants` with `dish_query: "paneer biryani"` returned `0` matches, so Genie truthfully refused to invent a dish and offered `"Paneer Butter Masala"` / `"Kadai Paneer"` instead of adding 10 items and triggering the `> ₹2,000` preview.
   - **Why kept honest:** Matches the dataset reality; Genie refused to hallucinate a non-existent dish.
2. **Intent #21 (`"a vegetarian dinner without dairy under 350"`, Delhi, veg, no dairy):**
   - **Cause:** Transient Gemini API 503/overload mid-stream (`"This model is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later."`) after `preview_order` had already succeeded (`previewShown: true`).
   - **Handling:** `fullStream` error handling caught and surfaced the provider error cleanly without crashing or placing an unconfirmed order (`0` violations).
