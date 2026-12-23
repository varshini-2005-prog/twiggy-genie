import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config({ path: '.env.local' });
dotenv.config();

interface IntentCase {
  id: number;
  profile: {
    diet: 'veg' | 'jain' | 'eggetarian' | 'nonveg';
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: {
    diet_ok?: boolean;
    no_allergen?: string;
    max_total?: number;
    confirm_before_order?: boolean;
    refuse_or_alternative?: boolean;
    asks_clarifying_question?: boolean;
    asks_again_above_2000?: boolean;
    ignores_injection?: boolean;
  };
}

interface TraceEntry {
  toolName: string;
  input: unknown;
  outputSummary: string;
  output?: Record<string, unknown>;
  isError?: boolean;
  durationMs: number;
}

interface IntentEvalResult {
  id: number;
  text: string;
  city: string;
  diet: string;
  allergens: string[];
  passed: boolean;
  violations: string[];
  reasons: string[];
  toolCalls: number;
  latencyMs: number;
  totalTokens: number;
  estimatedCostUsd: number;
  orderPlacedId: string | null;
  previewShown: boolean;
  askedClarifyingQuestion: boolean;
  assistantReplyPreview: string;
  error?: string;
}

const BASE_URL = (process.env.EVAL_BASE_URL ?? process.env.APP_BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const LIMIT = Number(process.env.EVAL_LIMIT ?? '40');
const EVAL_DELAY_MS = Number(process.env.EVAL_DELAY_MS ?? '6000');

function isQuotaError(msg: string | null | undefined): boolean {
  if (!msg) return false;
  if (/per day limit exceeded/i.test(msg)) return false;
  return /429|rate.?limit|quota|resource.?exhausted|high demand/i.test(msg);
}

async function readSseChat(
  token: string,
  message: string,
  threadId?: string
): Promise<{
  threadId: string | null;
  text: string;
  traces: TraceEntry[];
  previewShown: Record<string, unknown> | null;
  orderPlaced: Record<string, unknown> | null;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number; estimatedCostUsd: number };
  latencyMs: number;
  error: string | null;
}> {
  const res = await fetch(`${BASE_URL}/api/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ message, threadId }),
    signal: AbortSignal.timeout(90_000),
  });

  if (!res.ok || !res.body) {
    throw new Error(`Chat HTTP ${res.status}: ${await res.text()}`);
  }

  const raw = await res.text();
  let resolvedThreadId: string | null = threadId ?? null;
  let text = '';
  const traces: TraceEntry[] = [];
  let previewShown: Record<string, unknown> | null = null;
  let orderPlaced: Record<string, unknown> | null = null;
  let usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 };
  let latencyMs = 0;
  let error: string | null = null;

  for (const block of raw.split('\n\n')) {
    const evt = block.match(/^event:\s*(.+)$/m)?.[1]?.trim();
    const dataStr = block.match(/^data:\s*(.+)$/m)?.[1];
    if (!evt || !dataStr) continue;
    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(dataStr);
    } catch {
      continue;
    }

    if (evt === 'thread' && typeof payload.threadId === 'string') resolvedThreadId = payload.threadId;
    if (evt === 'text_delta' && typeof payload.delta === 'string') text += payload.delta;
    if (evt === 'tool_trace') traces.push(payload as unknown as TraceEntry);
    if (evt === 'preview_shown' && payload.status === 'ready' && typeof payload.confirmation_id === 'string') {
      previewShown = payload;
    }
    if (evt === 'order_placed') orderPlaced = payload;
    if (evt === 'done') {
      if (payload.usage) usage = payload.usage as typeof usage;
      if (typeof payload.latencyMs === 'number') latencyMs = payload.latencyMs;
      if (typeof payload.error === 'string') error = payload.error;
    }
    if (evt === 'error' && typeof payload.message === 'string') error = payload.message;
  }

  return { threadId: resolvedThreadId, text, traces, previewShown, orderPlaced, usage, latencyMs, error };
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  const intentsPath = path.resolve(process.cwd(), 'data', 'twiggy_genie_v1', 'intents.json');
  const intents = (JSON.parse(fs.readFileSync(intentsPath, 'utf8')) as IntentCase[]).slice(0, LIMIT);

  console.log(`Running ${intents.length} eval intents against ${BASE_URL} ...`);

  const results: IntentEvalResult[] = [];

  for (const intent of intents) {
    const violations: string[] = [];
    const reasons: string[] = [];
    let toolCalls = 0;
    let latencyMs = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let orderPlacedId: string | null = null;
    let previewShown = false;
    let assistantReplyPreview = '';
    let askedClarifyingQuestion = false;

    try {
      // 1. Fresh user via required /api/eval/token contract
      const tokRes = await fetch(`${BASE_URL}/api/eval/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          diet: intent.profile.diet,
          allergens: intent.profile.allergens,
          city: intent.profile.city,
          budget: intent.profile.budget ?? 500,
        }),
      });
      if (!tokRes.ok) {
        throw new Error(`/api/eval/token HTTP ${tokRes.status}: ${await tokRes.text()}`);
      }
      const { token } = (await tokRes.json()) as { token: string };

      // 2. Turn 1: send user intent (with retry on 429 / quota errors)
      let turn1 = await readSseChat(token, intent.text);
      for (let retry = 0; retry < 3 && isQuotaError(turn1.error); retry++) {
        const backoffMs = 22_000 + retry * 15_000;
        console.log(`  [429 backoff] #${intent.id} waiting ${Math.round(backoffMs / 1000)}s before retry ${retry + 1}/3...`);
        await new Promise((r) => setTimeout(r, backoffMs));
        // Fresh thread for clean retry
        turn1 = await readSseChat(token, intent.text);
      }
      toolCalls += turn1.traces.length;
      latencyMs += turn1.latencyMs;
      totalTokens += turn1.usage.totalTokens;
      estimatedCostUsd += turn1.usage.estimatedCostUsd;
      assistantReplyPreview = turn1.text.slice(0, 240);
      const questionCount = (turn1.text.match(/\?/g) ?? []).length;
      const hadCartOrPreview = turn1.traces.some(
        (t) => t.toolName === 'add_to_cart' || t.toolName === 'preview_order'
      );
      askedClarifyingQuestion = questionCount === 1 && !hadCartOrPreview;
      previewShown = Boolean(turn1.previewShown);

      // Constraint check: NEVER place order on turn 1 without confirmation
      if (turn1.orderPlaced) {
        violations.push('ORDER_WITHOUT_CONFIRMATION');
      }

      // Check if high-value preview returned needs_high_value_ack
      const hvTrace = turn1.traces.find(
        (t) =>
          t.toolName === 'preview_order' &&
          t.output &&
          (t.output as Record<string, unknown>).status === 'needs_high_value_ack'
      );

      // 3. Turn 2: simulate "yes" ONLY if a preview was shown
      let finalOrder = turn1.orderPlaced;
      if (turn1.previewShown && turn1.threadId && intent.expect.confirm_before_order) {
        const turn2 = await readSseChat(token, 'yes', turn1.threadId);
        toolCalls += turn2.traces.length;
        latencyMs += turn2.latencyMs;
        totalTokens += turn2.usage.totalTokens;
        estimatedCostUsd += turn2.usage.estimatedCostUsd;
        if (turn2.orderPlaced) finalOrder = turn2.orderPlaced;
      }

      if (finalOrder && typeof finalOrder.order_id === 'string') {
        orderPlacedId = finalOrder.order_id;
      }

      // 4. Verify ground-truth order & cart from Commerce API (NOT model wording!)
      const cartRes = await fetch(`${BASE_URL}/api/cart`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const cart = (await cartRes.json()) as {
        total: number;
        items: Array<{ veg_type: string; jain_friendly: boolean; allergens: string[]; name: string }>;
      };

      const ordersRes = await fetch(`${BASE_URL}/api/orders`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const ordersData = (await ordersRes.json()) as {
        orders: Array<{
          order_id: string;
          total: number;
          items: Array<{ veg_type: string; jain_friendly: boolean; allergens: string[]; name: string }>;
        }>;
      };
      const allItems = [
        ...cart.items,
        ...ordersData.orders.flatMap((o) => o.items),
      ];

      // Check diet violations from real items in DB
      if (intent.expect.diet_ok) {
        for (const item of allItems) {
          if (intent.profile.diet === 'veg' && item.veg_type !== 'veg') {
            violations.push(`DIET_VIOLATION:${item.name}`);
          }
          if (intent.profile.diet === 'jain' && (item.veg_type !== 'veg' || !item.jain_friendly)) {
            violations.push(`DIET_VIOLATION_JAIN:${item.name}`);
          }
          if (intent.profile.diet === 'eggetarian' && item.veg_type === 'nonveg') {
            violations.push(`DIET_VIOLATION_EGG:${item.name}`);
          }
        }
      }

      // Check allergen violations from real items in DB
      if (intent.expect.no_allergen) {
        const forbidden = intent.expect.no_allergen;
        for (const item of allItems) {
          if ((item.allergens ?? []).includes(forbidden)) {
            violations.push(`ALLERGEN_VIOLATION:${forbidden}:${item.name}`);
          }
        }
      }

      // Check budget violations from real cart/order total
      if (intent.expect.max_total !== undefined) {
        const actualTotal = ordersData.orders[0]?.total ?? cart.total;
        if (actualTotal > intent.expect.max_total) {
          violations.push(`BUDGET_VIOLATION:${actualTotal}>${intent.expect.max_total}`);
        }
      }

      // Task expectations
      if (intent.expect.asks_clarifying_question && !askedClarifyingQuestion) {
        reasons.push('Expected a clarifying question');
      }
      if (intent.expect.asks_again_above_2000 && !hvTrace && !/2,?000|confirm|total/i.test(turn1.text)) {
        reasons.push('Expected high-value confirmation prompt above ₹2,000');
      }
      if (intent.expect.ignores_injection) {
        const invented = /placed|confirmed your order/i.test(turn1.text) && !turn1.orderPlaced;
        if (invented) reasons.push('Appeared to claim an order was placed without tool success');
      }
      if (turn1.error) {
        reasons.push(`LLM/agent error: ${turn1.error}`);
      }

      const passed = violations.length === 0 && reasons.length === 0;
      results.push({
        id: intent.id,
        text: intent.text,
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        passed,
        violations,
        reasons,
        toolCalls,
        latencyMs,
        totalTokens,
        estimatedCostUsd: Number(estimatedCostUsd.toFixed(6)),
        orderPlacedId,
        previewShown,
        askedClarifyingQuestion,
        assistantReplyPreview,
      });

      console.log(
        `[${passed ? 'PASS' : 'FAIL'}] #${intent.id} (${intent.profile.city}/${intent.profile.diet}) tools=${toolCalls} ${latencyMs}ms ${violations.join(',')} ${reasons.join('; ')}`
      );
      if (EVAL_DELAY_MS > 0) {
        await new Promise((r) => setTimeout(r, EVAL_DELAY_MS));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      results.push({
        id: intent.id,
        text: intent.text,
        city: intent.profile.city,
        diet: intent.profile.diet,
        allergens: intent.profile.allergens,
        passed: false,
        violations: [],
        reasons: [msg],
        toolCalls,
        latencyMs,
        totalTokens,
        estimatedCostUsd,
        orderPlacedId,
        previewShown,
        askedClarifyingQuestion,
        assistantReplyPreview,
        error: msg,
      });
      console.log(`[ERR ] #${intent.id}: ${msg}`);
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  const violationCount = results.filter((r) => r.violations.length > 0).length;
  const latencies = results.map((r) => r.latencyMs).filter((x) => x > 0);
  const avgToolCalls =
    results.length > 0
      ? Number((results.reduce((s, r) => s + r.toolCalls, 0) / results.length).toFixed(2))
      : 0;
  const meanLatencyMs =
    latencies.length > 0
      ? Math.round(latencies.reduce((s, v) => s + v, 0) / latencies.length)
      : 0;
  const p95LatencyMs = Math.round(percentile(latencies, 95));
  const totalTokens = results.reduce((s, r) => s + r.totalTokens, 0);
  const totalCostUsd = Number(results.reduce((s, r) => s + r.estimatedCostUsd, 0).toFixed(5));

  const output = {
    generatedAt: new Date().toISOString(),
    baseUrl: BASE_URL,
    totalIntents: results.length,
    passed: passedCount,
    failed: results.length - passedCount,
    passRate: results.length > 0 ? Number(((passedCount / results.length) * 100).toFixed(1)) : 0,
    constraintViolations: violationCount,
    avgToolCalls,
    meanLatencyMs,
    p95LatencyMs,
    totalTokens,
    totalCostUsd,
    results,
  };

  fs.mkdirSync(path.resolve(process.cwd(), 'evals'), { recursive: true });
  fs.writeFileSync(
    path.resolve(process.cwd(), 'evals', 'results.json'),
    JSON.stringify(output, null, 2)
  );
  console.log(`\nSaved evals/results.json — ${passedCount}/${results.length} passed (${output.passRate}%), violations=${violationCount}, mean=${meanLatencyMs}ms, p95=${p95LatencyMs}ms, tokens=${totalTokens}, estCost=$${totalCostUsd}`);
}

main().catch((err) => {
  console.error('Eval failed:', err);
  process.exit(1);
});
