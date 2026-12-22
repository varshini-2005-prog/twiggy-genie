# Twiggy Genie

Safe, conversational food ordering across 6 Indian cities (**Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai**) with three integrated pieces in one Next.js (App Router + TypeScript) repo:

1. **Commerce Backend** — Drizzle ORM + Neon Postgres, email/password auth (`bcryptjs` + httpOnly cookie), SHA-256 hashed bearer tokens, Haversine ETA, `Asia/Kolkata` overnight open hours, and timestamp-derived order lifecycle.
2. **Stateless MCP Server (`/mcp`)** — Official `@modelcontextprotocol/sdk` Streamable HTTP transport (`WebStandardStreamableHTTPServerTransport`), 8 typed tools with Zod input/output schemas, bearer auth (`401` without), zero restaurant `description` leakage.
3. **Genie Web Agent** — Vercel AI SDK calling the real `/mcp` server with the user's bearer token, streaming chat with expandable tool traces, live cart panel, SSE order tracking, Hinglish support, voice input/speech (Web Speech API), past-order memory, time-of-day suggestions, and shared group orders.

## Live URL

- **Production deployment:** _Pending Vercel login & Neon `DATABASE_URL` + LLM API key_
- **MCP endpoint:** `<LIVE_URL>/mcp`

## Local Setup

```bash
npm install
cp .env.example .env.local
# Fill DATABASE_URL, SESSION_SECRET, and GOOGLE_GENERATIVE_AI_API_KEY (or GROQ_API_KEY)

npm run db:migrate     # runs drizzle/0000_init.sql against Neon Postgres
npm run db:seed        # idempotently seeds 120 restaurants & 3,000 dishes (exact IDs preserved)
npm run dev            # starts http://localhost:3000
```

## Verification & Tests (no cloud secret required)

Unit, service-layer guardrail, user-isolation, group-order, and 17 MCP hidden-test-style checks run against an in-memory real Postgres engine (`@electric-sql/pglite`):

```bash
npm run typecheck
npm test
npm run build
```

## Required Eval Token Contract (`curl`)

Create a fresh user scoped to a profile and get a bearer token usable against `/mcp` and `/api/chat`:

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:

```json
{"token":"twg_..."}
```

## Connect Claude Desktop, Cursor & MCP Inspector

### MCP Inspector

```bash
npx @modelcontextprotocol/inspector http://localhost:3000/mcp
```

Add request header: `Authorization: Bearer twg_YOUR_TOKEN`.

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "https://<YOUR_LIVE_URL>/mcp",
      "headers": {
        "Authorization": "Bearer twg_YOUR_TOKEN"
      }
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "https://<YOUR_LIVE_URL>/mcp",
      "headers": {
        "Authorization": "Bearer twg_YOUR_TOKEN"
      }
    }
  }
}
```

## Eval Harness (`npm run eval`)

Runs all 40 intents from `data/twiggy_genie_v1/intents.json` end-to-end against fresh users created via `POST /api/eval/token`, simulates `"yes"` only after a preview is shown, verifies outcomes from the database/API (not model wording), and writes `evals/results.json`:

```bash
EVAL_BASE_URL="http://localhost:3000" npm run eval
```

### Eval Results (`gemini-3.5-flash-lite` + Neon Postgres, 40/40 intents)

| Metric | Value |
|---|---|
| Intents run | `40` |
| Passed | **`38 / 40` (`95.0%`)** |
| Failed | `2` (#5 missing `"Paneer Biryani"` in Pune catalog; #21 transient Gemini high-demand error) |
| Constraint violations (allergen, diet, budget, unconfirmed order) | **`0`** |
| Average tool calls | `2.95` |
| Latency (mean / p95) | `15,510 ms` / `33,754 ms` |
| Total tokens / Est. cost | `311,059` / `$0.03241` |

See [`evals/results.json`](file:///c:/Users/VARSHINI%20R/OPENAI/evals/results.json) and [`evals/FAILURES.md`](file:///c:/Users/VARSHINI%20R/OPENAI/evals/FAILURES.md) for full per-intent details.

## Assumptions & Known Limits

- **Dataset anomalies handled:** `spice_level` is `0–5` (not `1–5`), `739` duplicate dish-name pairs exist inside the same restaurant (all actions strictly use `dish_id`), `9` restaurants have `is_open: false`, `open_hours` include overnight `18:00-02:00` IST windows, and `93` fish dishes lack a `fish` allergen tag (caught via name/cuisine heuristic + safe refusal on uncertain seafood dishes).
- **Zero hidden fees:** Order total equals the exact sum of integer-rupee line items.
- **Average delivery speed:** `25 km/h` (configurable via `DELIVERY_SPEED_KMH`).
- **Rate limiting:** In-memory sliding window on `POST /api/eval/token` (per serverless instance).
- **Voice bonus:** Uses browser Web Speech API (`SpeechRecognition` + `speechSynthesis`), supported in Chromium-based browsers.
