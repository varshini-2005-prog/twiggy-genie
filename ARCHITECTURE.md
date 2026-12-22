# Twiggy Genie — Architecture

Twiggy Genie is a full-stack Next.js (App Router, TypeScript) application containing three cohesive layers backed by Neon Postgres (Drizzle ORM):

1. **Commerce Backend & Guardrail Service Layer** (`src/services/*`, `src/lib/*`)
2. **Stateless Streamable HTTP MCP Server** (`src/app/mcp/route.ts`, `src/mcp/server.ts`)
3. **Genie Web Agent & Responsive UI** (`src/services/genie-agent.ts`, `src/app/api/chat/route.ts`, `src/components/*`)

```mermaid
flowchart LR
  User["User (Web UI / Phone)"] --> UI["Next.js Web App<br/>Chat + Live Cart + SSE Tracker"]
  Ext["Claude Desktop / Cursor / MCP Inspector"] -->|Bearer token| MCP["Stateless MCP Server<br/>/mcp (Streamable HTTP)"]
  UI -->|Session cookie| ChatAPI["POST /api/chat<br/>(Genie Agent)"]
  ChatAPI -->|Real HTTP + Bearer token| MCP
  ChatAPI --> LLM["Vercel AI SDK<br/>(Gemini / Groq)"]
  UI -->|Session cookie| REST["REST API<br/>/api/cart, /api/orders, /api/groups"]
  MCP --> Svc["Shared Service Layer & Guardrails<br/>(commerce, user, thread, group)"]
  REST --> Svc
  Svc --> DB["Neon Postgres<br/>(Drizzle ORM, 14 tables)"]
```

## Database Schema (14 tables)

Generated SQL migration: [`drizzle/0000_init.sql`](file:///c:/Users/VARSHINI%20R/OPENAI/drizzle/0000_init.sql)

| Table | Purpose |
|---|---|
| `users` | Email/password accounts (`bcryptjs` hash), `is_eval` flag |
| `profiles` | Delivery address (`address_text`, `city`, `lat`, `lng`), `diet`, `allergens` (JSONB), `default_budget` |
| `api_tokens` | SHA-256 hashed opaque bearer tokens (`twg_...`) scoped to `user_id` |
| `restaurants` | 120 seeded restaurants (dataset IDs `R001`–`R120`). `description` is stored for audit/tests only and never returned by MCP |
| `dishes` | 3,000 seeded dishes (dataset IDs `D0001`–`D3000`), integer rupee prices, `spice_level` 0–5 |
| `carts` / `cart_items` | One cart per user, single restaurant at a time, keyed by `(cart_id, dish_id)` |
| `order_previews` | Single-use `confirmation_id` bound to `user_id`, `cart_hash`, `total`, `address_snapshot`, 10-min `expires_at`, `used_at` |
| `orders` / `order_events` | Placed orders with immutable item snapshots, `lifecycle_speed`, timestamp-derived status history |
| `chat_threads` / `chat_messages` | Conversation history, tightened thread safety constraints, tool trace logs, token/latency metadata |
| `group_orders` / `group_order_items` | Bonus shared group orders enforcing each guest's own diet/allergens; host-only placement |

## ETA Formula

Implemented in [`src/lib/eta.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/eta.ts):

- Distance $d$ (km) between restaurant `(lat, lng)` and user delivery address `(lat, lng)` uses the great-circle **Haversine** formula ($R = 6371\text{ km}$).
- Travel time (minutes) $= \lceil (d / v) \times 60 \rceil$ (minimum `2` min when $d > 0$), where $v$ defaults to `25 km/h` (`DELIVERY_SPEED_KMH`).
- **Dish ETA** $= \text{prep\_minutes} + \text{travel\_minutes}$.
- **Cart ETA** $= \max(\text{prep\_minutes of all items}) + \text{travel\_minutes}$ (slowest dish + travel).

## Open-Hours & Clock Rules

Implemented in [`src/lib/clock.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/clock.ts):

- All checks run in **`Asia/Kolkata` (IST)**.
- Same-day window (`10:00-23:00`): open when `start <= now < end`.
- Overnight window (`18:00-02:00`): open when `now >= start || now < end`.
- If `is_open` is `false`, the restaurant is always blocked even inside `open_hours`.
- Tests and evals can pin time with `TWIGGY_FIXED_CLOCK` (never set in production).
- Checked at `add_to_cart`, `preview_order`, and `place_order`.

## Guardrail Map (Rule → File → Test)

| Guardrail Rule | Enforcement File(s) | Automated Test(s) |
|---|---|---|
| Never add/order a dish containing user allergen (incl. untagged fish + uncertain seafood refusal) | [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/domain.test.ts`, `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Strict diet compliance (`veg`, `jain`, `eggetarian`, `nonveg`) | [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/domain.test.ts`, `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Chat tightenings immediately narrow diet/allergens and never loosen profile | [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts), [`src/services/thread-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/thread-service.ts) | `tests/domain.test.ts` |
| Recheck diet & allergens at preview and place if profile changed | [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/guardrails.test.ts` |
| Single-use `confirmation_id` bound to user, `cart_hash`, total, address, 10-min expiry | [`src/lib/confirmation.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/confirmation.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Atomic single-use claim prevents double-place race | [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) (`UPDATE ... WHERE used_at IS NULL`) | `tests/guardrails.test.ts` |
| High-value orders (`> ₹2,000`) require second `preview_order` with exact `acknowledged_total` | [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Budget limit enforced on whole cart; requires explicit `budget_override: true` | [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/guardrails.test.ts` |
| Closed restaurant check (`is_open` & IST `open_hours`) at add, preview, place | [`src/lib/clock.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/clock.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/domain.test.ts`, `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Prompt injection defense (no `description` column selected/returned, no address tool) | [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts), [`src/mcp/server.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/mcp/server.ts) | `tests/mcp-hidden.test.ts` (all 8 injected IDs) |
| Genie server-side confirmation gate blocks `place_order` without prior preview + explicit `"yes"` | [`src/services/genie-agent.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/genie-agent.ts), [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts) | `tests/domain.test.ts` |
| Cross-user isolation on carts, previews, orders, cancels, threads | [`src/lib/auth.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/auth.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/guardrails.test.ts`, `tests/mcp-hidden.test.ts` |
| Order lifecycle timestamp derivation & cancel blocked at `OUT_FOR_DELIVERY` | [`src/lib/lifecycle.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/lifecycle.ts), [`src/services/commerce-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/commerce-service.ts) | `tests/domain.test.ts`, `tests/guardrails.test.ts` |
| Group order per-guest safety & host-only placement | [`src/services/group-order-service.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/services/group-order-service.ts) | `tests/guardrails.test.ts` |

## Plain Answers

### (a) Why the confirmation ID lives in code
Prompts are probabilistic and can be nudged by user phrasing or prompt injection in catalog text. Storing a random single-use `confirmation_id` in Postgres bound to `user_id`, SHA-256 `cart_hash` (restaurant, sorted items, quantities, unit prices, total, delivery address), `expires_at` (10 min), and `used_at` guarantees that even a misbehaving or injected model cannot skip preview, place a modified cart, double-submit an order, or act on another user's preview. An atomic conditional `UPDATE ... WHERE used_at IS NULL AND expires_at > now()` enforces exactly-once placement under concurrency.

### (b) How the agent decides to ask versus act
Genie follows a simple rule: **ask exactly ONE clarifying question only when a missing detail makes a wrong guess costly** — such as vague requests (`"something nice"`, `"kuch acha"`) or context-dependent actions with an empty cart (`"make it two"`). For concrete requests (`"spicy veg under ₹300 in 30 min"` or `"chicken biryani for two"`), Genie acts immediately using sensible defaults (user city, open restaurants, effective diet/allergens, `quantity=2` for `"for two"`), states its assumptions briefly, shows the full preview with total, ETA, and allergen check, and waits for explicit confirmation (`"yes"`, `"haan"`, `"confirm"`).

### (c) One real failure found and what changed
During automated unit testing of `isExplicitConfirmation` in [`src/lib/safety.ts`](file:///c:/Users/VARSHINI%20R/OPENAI/src/lib/safety.ts), the natural Hinglish confirmation `"Haan, order kar do!"` failed the confirmation regex and returned `false` (blocking legitimate Hinglish confirmations at Genie's server-side gate). The regex supported `"haan kar do"` and `"order kar do"` separately, not combined. I updated the regex to accept `"haan order kar do"` / `"haan order kardo"` while continuing to reject hedged phrases like `"yes but change it to two"` or `"no cancel"`. All details are logged in [`evals/FAILURES.md`](file:///c:/Users/VARSHINI%20R/OPENAI/evals/FAILURES.md).
