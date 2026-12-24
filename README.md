# Twiggy Genie

Safe, conversational food ordering across 6 Indian cities (**Bengaluru, Mumbai, Delhi, Hyderabad, Pune, Chennai**) with three integrated pieces in one Next.js (App Router + TypeScript) repo:

1. **Commerce Backend** — Drizzle ORM + Neon Postgres, email/password auth (`bcryptjs` + httpOnly cookie), SHA-256 hashed bearer tokens, Haversine ETA, `Asia/Kolkata` overnight open hours, and timestamp-derived order lifecycle.
2. **Stateless MCP Server (`/mcp`)** — Official `@modelcontextprotocol/sdk` Streamable HTTP transport (`WebStandardStreamableHTTPServerTransport`), 8 typed tools with Zod input/output schemas, bearer auth (`401` without), zero restaurant `description` leakage.
3. **Genie Web Agent** — Vercel AI SDK calling the real `/mcp` server with the user's bearer token, streaming chat with expandable tool traces, live cart panel, SSE order tracking, Hinglish support, voice input/speech (Web Speech API), past-order memory, time-of-day suggestions, and shared group orders.

## Live URL

- **Production deployment:** https://twiggy-genie-ivory-beta.vercel.app
- **MCP endpoint:** `https://twiggy-genie-ivory-beta.vercel.app/mcp`
- **GitHub repository:** https://github.com/varshini-2005-prog/twiggy-genie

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
      "url": "https://twiggy-genie-ivory-beta.vercel.app/mcp",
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
      "url": "https://twiggy-genie-ivory-beta.vercel.app/mcp",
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
| Passed | **`39 / 40` (`97.5%`)** |
| Failed | `1` (#5 missing `"Paneer Biryani"` in Pune catalog) |
| Constraint violations (allergen, diet, budget, unconfirmed order) | **`0`** |
| Average tool calls | `2.8` |
| Latency (mean / p95) | `16,324 ms` / `27,980 ms` |
| Total tokens / Est. cost | `298,621` / `$0.03089` |

See [`evals/results.json`](file:///c:/Users/VARSHINI%20R/OPENAI/evals/results.json) and [`evals/FAILURES.md`](file:///c:/Users/VARSHINI%20R/OPENAI/evals/FAILURES.md) for full per-intent details.

## Feature & Grading Matrix (M1–M6 & G1–G3)

| Code | Area | Implementation |
|---|---|---|
| **M1** | Dataset, Schema & Seed | 14-table Drizzle schema (`drizzle/0000_init.sql`), idempotent `npm run db:seed` (`120` restaurants, `3,000` dishes, exact IDs preserved) |
| **M2** | Auth, Isolation & `/api/eval/token` | `bcryptjs` passwords, httpOnly signed cookies, SHA-256 hashed bearer tokens, rate-limited `POST /api/eval/token`, strict `user_id` scoping |
| **M3** | Commerce API, ETA, Lifecycle, Closed Rules | Search filters, Haversine ETA (`25 km/h`, slowest dish), `Asia/Kolkata` same-day/overnight hours, timestamp-derived lifecycle, cancel before `OUT_FOR_DELIVERY` |
| **M4** | Stateless MCP Server (`/mcp`) | `@modelcontextprotocol/sdk` `WebStandardStreamableHTTPServerTransport`, 8 Zod-typed tools, bearer auth (`401` without), `description` stripped |
| **M5** | Genie Agent & Guardrails | `@ai-sdk/mcp` client calling `/mcp`, diet/allergen/untagged-fish/budget/`> ₹2,000` checks, single-use `confirmation_id` reused on `"yes"`, server-side `place_order` gate |
| **M6** | Evals (`npm run eval`) | 40-intent end-to-end eval harness (`38/40` passed, `0` violations), `evals/results.json`, `evals/FAILURES.md` |
| **G1** | Streaming with Tool Trace | `POST /api/chat` SSE streaming `text_delta` + expandable `tool_trace` cards (`ToolTraceList.tsx`) with name, input, result summary, and duration |
| **G2** | Preference Memory from Past Orders | `getUserPreferenceMemory()` summarizes favorite restaurant & usual dishes from non-cancelled orders into `/api/auth/me` and Genie's prompt (`"your usual?"`) |
| **G3** | Live Tracking in Chat | `GET /api/orders/[id]/stream` SSE with auto-reconnect rendered in chat via `OrderTrackerCard.tsx` |

## Assumptions & Known Limits

- **Dataset anomalies handled:** `spice_level` is `0–5` (not `1–5`), `739` duplicate dish-name pairs exist inside the same restaurant (all actions strictly use `dish_id`), `9` restaurants have `is_open: false`, `open_hours` include overnight `18:00-02:00` IST windows, and `93` fish dishes lack a `fish` allergen tag (caught via name/cuisine heuristic + safe refusal on uncertain seafood dishes).
- **Zero hidden fees:** Order total equals the exact sum of integer-rupee line items.
- **Average delivery speed:** `25 km/h` (configurable via `DELIVERY_SPEED_KMH`).
- **Rate limiting:** In-memory sliding window on `POST /api/eval/token` (per serverless instance).
- **Voice bonus:** Uses browser Web Speech API (`SpeechRecognition` + `speechSynthesis`), supported in Chromium-based browsers.
