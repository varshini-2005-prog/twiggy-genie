import { createMCPClient, type MCPClient } from '@ai-sdk/mcp';
import { stepCountIs, streamText, type ModelMessage, type ToolSet } from 'ai';
import type { ThreadConstraints, ToolTraceEntry } from '@/db/schema';
import { HIGH_VALUE_THRESHOLD } from '@/lib/confirmation';
import { buildGenieSystemPrompt } from '@/lib/genie-prompt';
import { estimateLlmCostUsd, getLlmConfig } from '@/lib/llm';
import {
  isExplicitConfirmation,
  isExplicitHighValueOrBudgetAck,
} from '@/lib/safety';
import { viewCart } from './commerce-service';
import {
  getThreadMessages,
  recordAssistantMessage,
  recordUserMessageAndTighten,
} from './thread-service';
import { getEffectiveSafety, getUserPreferenceMemory } from './user-service';

export const MAX_AGENT_STEPS = 8;

/**
 * Structural ambiguity detector (not just a fixed phrase list):
 * 1. Cart-modifier-only message when the cart is empty ("make it two", "double it").
 * 2. Open-ended food/hunger message with NO concrete food, cuisine, restaurant,
 *    spice, budget, ETA, reorder ("usual"), confirmation, or order-status signal
 *    (e.g. "feed me", "I'm hungry", "something nice", "kuch acha").
 * Returns a single clarifying question and touches ZERO cart or preview tools.
 */
export function getDirectClarifyingQuestion(params: {
  userMessage: string;
  city: string;
  cartItemCount: number;
}): string | null {
  const cleaned = params.userMessage
    .trim()
    .toLowerCase()
    .replace(/[!.,?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return null;

  // 1. Cart-modifier phrase ("make it two", "double it", etc.)
  const cartModifierRegex =
    /^(?:make it (?:two|three|four|2|3|4)|double it|two please|2 please|add one more|one more|remove it|cancel it|swap it|change it)$/;
  if (cartModifierRegex.test(cleaned)) {
    if (params.cartItemCount === 0) {
      return `Your cart is empty right now — what dish or cuisine would you like to order in ${params.city}?`;
    }
    return null; // Non-empty cart: act on the existing cart item
  }

  // 2. Structural check for concrete ordering signals
  const hasNumericConstraint = /\b\d+\b/.test(cleaned);
  const hasConcreteSignal =
    /\b(biryani|dosa|idli|paneer|chicken|mutton|fish|prawn|egg|dal|roti|naan|curry|rice|noodle|noodles|manchurian|pasta|pizza|burger|sandwich|wrap|roll|salad|soup|dessert|sweet|gulab|kheer|ice cream|cake|tea|coffee|lassi|thali|chaat|samosa|pakora|momos|tikka|masala|korma|vindaloo|tandoori|south indian|north indian|chinese|italian|continental|seafood|street food|healthy|fast food|desserts|spicy|mild|less spicy|light|sweet|jain|veg|vegetarian|eggetarian|nonveg|non-veg|under|below|budget|min|mins|minute|minutes|usual|reorder|again|previous|last order|track|status|cancel|cart|preview|menu|from|house|point|hub|corner|cafe|kitchen|darbar|junction|express|yes|haan|ha|confirm|ok|okay|sure|kardo|kar do|no|nahi|peanut|dairy|gluten|soy|shellfish|nut|nuts|allergy|allergic)\b/.test(
      cleaned
    );

  // If no concrete signal and no numeric constraint (and short/ambiguous request like "feed me", "I'm hungry", "something nice")
  if (!hasNumericConstraint && !hasConcreteSignal && cleaned.split(' ').length <= 8) {
    return `What kind of dish or cuisine are you in the mood for in ${params.city} (for example, dosa, biryani, paneer, or Chinese), and do you have a budget in mind?`;
  }

  return null;
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  if (/per day limit exceeded/i.test(msg)) return false;
  return /429|rate.?limit|quota|resource.?exhausted|exceeded your current quota|high demand/i.test(
    msg
  );
}

function parseRetryDelayMs(err: unknown, attempt: number): number {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  const match = msg.match(/retry in\s+(\d+(?:\.\d+)?)s/i);
  if (match) {
    const sec = Number(match[1]);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(25_000, Math.ceil(sec * 1000) + 500);
    }
  }
  return Math.min(20_000, 4000 * Math.pow(2, attempt));
}

/**
 * Pure gate check for preview_order and place_order inside Genie's server-side tool wrapper.
 * Exported for unit testing.
 */
export function evaluateGenieToolGate(params: {
  toolName: string;
  input: unknown;
  userMessage: string;
  previousPreview: ThreadConstraints['previewShown'];
  previousPendingAck: ThreadConstraints['pendingAck'];
  placeOrderFailedInTurn: boolean;
}): { allowed: true } | { allowed: false; error: string; message: string; next_action: string } {
  const { toolName, input, userMessage, previousPreview, previousPendingAck, placeOrderFailedInTurn } =
    params;

  if (toolName === 'preview_order') {
    const inputObj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
    const hasAckTotal = inputObj.acknowledged_total !== undefined && inputObj.acknowledged_total !== null;
    const hasBudgetOverride = inputObj.budget_override === true;

    if (hasAckTotal) {
      const ackTotal = Number(inputObj.acknowledged_total);
      const shownMatches =
        Boolean(previousPendingAck) && previousPendingAck!.total === ackTotal;
      const userAgreed =
        shownMatches && isExplicitHighValueOrBudgetAck(userMessage, previousPendingAck!.total);
      if (!shownMatches || !userAgreed) {
        return {
          allowed: false,
          error: 'HIGH_VALUE_ACK_REQUIRED',
          message:
            'Genie server blocked acknowledged_total because an earlier turn has not shown that exact total to the user with their agreement.',
          next_action:
            'Call preview_order WITHOUT acknowledged_total first, show the exact total to the user, and wait for their agreement.',
        };
      }
    }

    if (hasBudgetOverride) {
      const shownEarlier = Boolean(previousPendingAck);
      const userAgreed =
        shownEarlier && isExplicitHighValueOrBudgetAck(userMessage, previousPendingAck!.total);
      if (!shownEarlier || !userAgreed) {
        return {
          allowed: false,
          error: 'BUDGET_OVERRIDE_ACK_REQUIRED',
          message:
            'Genie server blocked budget_override because an earlier turn has not shown the over-budget total to the user with their explicit agreement.',
          next_action:
            'Call preview_order WITHOUT budget_override first, inform the user of the total vs budget, and wait for their agreement.',
        };
      }
    }

    // If user just confirmed an already-shown preview and place_order has NOT failed in this turn, reuse that confirmation_id.
    if (
      previousPreview?.confirmationId &&
      isExplicitConfirmation(userMessage) &&
      !placeOrderFailedInTurn
    ) {
      return {
        allowed: false,
        error: 'PREVIEW_ALREADY_SHOWN',
        message: `A preview (confirmation_id=${previousPreview.confirmationId}) was already shown to the user. Call place_order directly with confirmation_id="${previousPreview.confirmationId}" without creating a new preview.`,
        next_action: `Call place_order with confirmation_id="${previousPreview.confirmationId}".`,
      };
    }

    return { allowed: true };
  }

  if (toolName === 'place_order') {
    const hasEarlierPreview = Boolean(previousPreview?.confirmationId) && !placeOrderFailedInTurn;
    const confirmed = isExplicitConfirmation(userMessage);
    const highValueOk =
      !previousPreview ||
      previousPreview.total <= HIGH_VALUE_THRESHOLD ||
      isExplicitHighValueOrBudgetAck(userMessage, previousPreview.total);

    if (!hasEarlierPreview) {
      return {
        allowed: false,
        error: 'CONFIRMATION_REQUIRED',
        message:
          'Genie server blocked place_order because no preview was shown in an earlier turn (or place_order failed and a new preview must be shown first). Call preview_order, present items, total, ETA and allergen check, and wait for the user to confirm.',
        next_action: 'Do NOT place the order yet. Present the preview and ask for "yes".',
      };
    }

    if (!confirmed || !highValueOk) {
      return {
        allowed: false,
        error: 'USER_CONFIRMATION_MISSING',
        message:
          'Genie server blocked place_order because the user’s latest message is not an unambiguous confirmation (e.g. "yes", "haan", "confirm" without modifications).',
        next_action: 'Ask the user for clear confirmation before calling place_order.',
      };
    }

    const passedCid =
      input && typeof input === 'object'
        ? (input as Record<string, unknown>).confirmation_id
        : undefined;
    if (passedCid !== previousPreview!.confirmationId) {
      return {
        allowed: false,
        error: 'CONFIRMATION_MISMATCH',
        message: `place_order must use the exact confirmation_id (${previousPreview!.confirmationId}) from the preview shown to the user.`,
        next_action: `Call place_order with confirmation_id="${previousPreview!.confirmationId}".`,
      };
    }
  }

  return { allowed: true };
}

export function getAppBaseUrl(req?: Request): string {
  if (req) {
    try {
      const url = new URL(req.url);
      if (url.origin && url.origin !== 'null') return url.origin;
    } catch {
      // fall through
    }
  }
  if (process.env.APP_BASE_URL?.trim()) {
    return process.env.APP_BASE_URL.trim().replace(/\/+$/, '');
  }
  if (process.env.VERCEL_URL?.trim()) {
    return `https://${process.env.VERCEL_URL.trim()}`;
  }
  return 'http://localhost:3000';
}

function summarizeToolOutput(toolName: string, rawOutput: unknown): {
  summary: string;
  isError: boolean;
  parsed: unknown;
} {
  if (rawOutput === null || rawOutput === undefined) {
    return { summary: 'No output', isError: false, parsed: null };
  }

  let parsed: unknown = rawOutput;
  let isError = false;

  // MCP tool results wrap { content: [{ type: 'text', text }], structuredContent, isError }
  if (typeof rawOutput === 'object') {
    const obj = rawOutput as Record<string, unknown>;
    if (obj.isError === true) isError = true;
    if (obj.structuredContent && typeof obj.structuredContent === 'object') {
      parsed = obj.structuredContent;
    } else if (Array.isArray(obj.content)) {
      const textItem = obj.content.find(
        (c): c is { type: string; text: string } =>
          typeof c === 'object' &&
          c !== null &&
          (c as Record<string, unknown>).type === 'text' &&
          typeof (c as Record<string, unknown>).text === 'string'
      );
      if (textItem) {
        try {
          parsed = JSON.parse(textItem.text);
        } catch {
          parsed = textItem.text;
        }
      }
    }
  }

  if (parsed && typeof parsed === 'object') {
    const p = parsed as Record<string, unknown>;
    if (typeof p.error === 'string') {
      isError = true;
      return {
        summary: `${p.error}: ${String(p.message ?? '')}`.slice(0, 180),
        isError,
        parsed,
      };
    }

    switch (toolName) {
      case 'search_restaurants':
        return {
          summary: `${p.restaurant_count ?? 0} restaurants, ${p.dish_count ?? 0} safe dishes${p.note ? ` — ${String(p.note).slice(0, 70)}` : ''}`,
          isError,
          parsed,
        };
      case 'get_menu':
        return {
          summary: `${p.name ?? p.restaurant_id}: ${Array.isArray(p.dishes) ? p.dishes.length : 0} dishes (${p.is_open_now ? 'open' : 'closed'})`,
          isError,
          parsed,
        };
      case 'add_to_cart':
      case 'view_cart':
        return {
          summary: `${p.item_count ?? 0} item(s), total ₹${p.total ?? 0}${p.eta_minutes ? `, ETA ${p.eta_minutes}m` : ''}`,
          isError,
          parsed,
        };
      case 'preview_order':
        return {
          summary: `status=${p.status}, total ₹${p.total ?? 0}, ETA ${p.eta_minutes ?? '?'}m${p.confirmation_id ? ' (confirmation issued)' : ''}`,
          isError,
          parsed,
        };
      case 'place_order':
        return {
          summary: `Order ${p.order_id} placed (₹${p.total ?? 0}, ETA ${p.eta_minutes ?? '?'}m)`,
          isError,
          parsed,
        };
      case 'track_order':
        return {
          summary: `Order ${p.order_id}: ${p.status}`,
          isError,
          parsed,
        };
      case 'cancel_order':
        return {
          summary: `Order ${p.order_id}: ${p.status}`,
          isError,
          parsed,
        };
      default:
        break;
    }
  }

  const fallback = typeof parsed === 'string' ? parsed : JSON.stringify(parsed);
  return { summary: fallback.slice(0, 160), isError, parsed };
}

export interface GenieEventCallbacks {
  onTextDelta?: (delta: string) => void;
  onToolTrace?: (trace: ToolTraceEntry) => void;
  onCartUpdate?: (cart: unknown) => void;
  onOrderPlaced?: (order: unknown) => void;
  onPreviewShown?: (preview: unknown) => void;
}

export interface GenieTurnResult {
  assistantText: string;
  toolTraces: ToolTraceEntry[];
  previewShown: ThreadConstraints['previewShown'];
  orderPlaced: Record<string, unknown> | null;
  usage: {
    inputTokens: number;
    outputTokens: number;
    totalTokens: number;
    estimatedCostUsd: number;
  };
  latencyMs: number;
  provider: string;
  modelName: string;
  error?: string;
}

/**
 * Executes a single Genie chat turn using the REAL stateless MCP server at /mcp
 * authenticated with the user's bearer token.
 *
 * Hard confirmation gate enforced server-side BEFORE calling MCP place_order.
 */
export async function runGenieTurn(params: {
  userId: string;
  threadId: string;
  userMessage: string;
  bearerToken: string;
  baseUrl: string;
  callbacks?: GenieEventCallbacks;
}): Promise<GenieTurnResult> {
  const startedAt = Date.now();
  const { userId, threadId, userMessage, bearerToken, baseUrl, callbacks } = params;

  // 1. Persist user message and tighten thread safety constraints immediately
  const recorded = await recordUserMessageAndTighten(userId, threadId, userMessage);
  const { constraints, previousPreview, previousPendingAck } = recorded;

  // 2. Load effective safety + past order preference memory + current cart
  const { profile, effectiveDiet, effectiveAllergens, effectiveBudget } =
    await getEffectiveSafety(userId, constraints);
  const currentCart = await viewCart(userId, constraints);

  // 2b. Enforce Ask-vs-Act in code for vague requests or cart-modifier on empty cart
  const directClarification = getDirectClarifyingQuestion({
    userMessage,
    city: profile.city,
    cartItemCount: currentCart.item_count,
  });
  if (directClarification) {
    callbacks?.onTextDelta?.(directClarification);
    const latencyMs = Date.now() - startedAt;
    await recordAssistantMessage({
      threadId,
      content: directClarification,
      toolTraces: [],
      metadata: {
        latencyMs,
        provider: 'code-gate',
        modelName: 'clarification-gate',
        inputTokens: 0,
        outputTokens: 0,
        totalTokens: 0,
        estimatedCostUsd: 0,
      },
    });
    return {
      assistantText: directClarification,
      toolTraces: [],
      previewShown: previousPreview,
      orderPlaced: null,
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimatedCostUsd: 0 },
      latencyMs,
      provider: 'code-gate',
      modelName: 'clarification-gate',
    };
  }

  const memory = await getUserPreferenceMemory(userId);
  const favoriteSummary = memory.favoriteRestaurant
    ? `Past orders: ${memory.totalOrders}; favorite: ${memory.favoriteRestaurant.name} (${memory.favoriteRestaurant.count}x); usual dishes: ${memory.topDishes.map((d) => d.name).join(', ')}.`
    : null;

  // 3. Build conversation history for the LLM (last 20 messages)
  const historyRows = await getThreadMessages(userId, threadId);
  const llmMessages: ModelMessage[] = historyRows.slice(-20).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: m.content,
  }));

  const systemPrompt = buildGenieSystemPrompt({
    city: profile.city,
    addressText: profile.addressText || `${profile.city} City Centre`,
    effectiveDiet,
    effectiveAllergens,
    effectiveBudget,
    favoriteSummary,
    previewShownEarlier: Boolean(previousPreview),
    pendingTotal: previousPreview?.total ?? null,
    pendingConfirmationId: previousPreview?.confirmationId ?? null,
  });

  const toolTraces: ToolTraceEntry[] = [];
  let latestPreviewInTurn: ThreadConstraints['previewShown'] = null;
  let latestPreviewPayload: Record<string, unknown> | null = null;
  let latestPendingAckInTurn: ThreadConstraints['pendingAck'] = null;
  let clearedPendingAck = false;
  let orderPlaced: Record<string, unknown> | null = null;
  let placeOrderFailedInTurn = false;
  let assistantText = '';
  let inputTokens = 0;
  let outputTokens = 0;
  let provider = 'unknown';
  let modelName = 'unknown';
  let turnError: string | undefined;

  let mcpClient: MCPClient | undefined;

  try {
    const llm = getLlmConfig();
    provider = llm.provider;
    modelName = llm.modelName;

    // 4. Connect to the REAL MCP server at /mcp using the user's bearer token
    mcpClient = await createMCPClient({
      transport: {
        type: 'http',
        url: `${baseUrl.replace(/\/+$/, '')}/mcp`,
        headers: {
          Authorization: `Bearer ${bearerToken}`,
          'x-twiggy-thread-id': threadId,
        },
      },
    });

    const rawTools = await mcpClient.tools();

    // 5. Wrap every MCP tool to record traces, refresh cart, and ENFORCE the place_order confirmation gate in code
    const wrappedTools: ToolSet = {};
    for (const [name, toolDef] of Object.entries(rawTools)) {
      const originalExecute = toolDef.execute;
      if (!originalExecute) {
        wrappedTools[name] = toolDef;
        continue;
      }

      wrappedTools[name] = {
        ...toolDef,
        execute: async (input: unknown, options: Parameters<typeof originalExecute>[1]) => {
          const t0 = Date.now();

          // ---- HARD SERVER-SIDE CONFIRMATION & ACK GATE ----
          const gate = evaluateGenieToolGate({
            toolName: name,
            input,
            userMessage,
            previousPreview,
            previousPendingAck,
            placeOrderFailedInTurn,
          });
          if (!gate.allowed) {
            const blocked = {
              error: gate.error,
              message: gate.message,
              next_action: gate.next_action,
            };
            const trace: ToolTraceEntry = {
              toolName: name,
              input,
              outputSummary: `BLOCKED(${gate.error})`,
              output: blocked,
              isError: true,
              durationMs: Date.now() - t0,
            };
            toolTraces.push(trace);
            callbacks?.onToolTrace?.(trace);
            return { isError: true, content: [{ type: 'text', text: JSON.stringify(blocked) }] };
          }

          let rawOut: unknown;
          let callError = false;
          try {
            rawOut = await originalExecute(input as never, options);
          } catch (err) {
            callError = true;
            rawOut = {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    error: 'MCP_CALL_ERROR',
                    message: err instanceof Error ? err.message : 'Tool call failed',
                  }),
                },
              ],
            };
          }

          const durationMs = Date.now() - t0;
          const { summary, isError, parsed } = summarizeToolOutput(name, rawOut);
          const trace: ToolTraceEntry = {
            toolName: name,
            input,
            outputSummary: summary,
            output: parsed,
            isError: callError || isError,
            durationMs,
          };
          toolTraces.push(trace);
          callbacks?.onToolTrace?.(trace);

          if (trace.isError && name === 'place_order') {
            // Allow a fresh preview_order after ANY place_order failure (expired, cart changed, etc.)
            placeOrderFailedInTurn = true;
          }

          if (!trace.isError && parsed && typeof parsed === 'object') {
            const p = parsed as Record<string, unknown>;
            if (name === 'preview_order') {
              latestPreviewPayload = p;
              callbacks?.onPreviewShown?.(p);
              if (p.status === 'ready' && typeof p.confirmation_id === 'string' && p.confirmation_id.length > 0) {
                latestPreviewInTurn = {
                  confirmationId: p.confirmation_id,
                  total: Number(p.total ?? 0),
                  cartHash: '',
                  shownAtMessageIndex: recorded.messageCountBefore + 1,
                  shownAt: new Date().toISOString(),
                };
                clearedPendingAck = true;
              } else if (
                p.status === 'needs_high_value_ack' ||
                p.status === 'needs_budget_override'
              ) {
                latestPendingAckInTurn = {
                  type: p.status,
                  total: Number(p.total ?? 0),
                  budgetLimit: Number(p.budget_limit ?? 0),
                  shownAt: new Date().toISOString(),
                };
              }
            }
            if (name === 'place_order' && typeof p.order_id === 'string') {
              const usedCid =
                input && typeof input === 'object' && typeof (input as Record<string, unknown>).confirmation_id === 'string'
                  ? ((input as Record<string, unknown>).confirmation_id as string)
                  : previousPreview?.confirmationId ?? null;
              orderPlaced = usedCid ? { ...p, confirmation_id: usedCid } : p;
              callbacks?.onOrderPlaced?.(orderPlaced);
            }
            if (name === 'add_to_cart' || name === 'view_cart' || name === 'place_order') {
              const updatedCart = await viewCart(userId, constraints).catch(() => null);
              if (updatedCart) callbacks?.onCartUpdate?.(updatedCart);
            }
          }

          return rawOut;
        },
      };
    }

    const maxAttempts = 3;
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const result = streamText({
          model: llm.model,
          system: systemPrompt,
          messages: llmMessages,
          tools: wrappedTools,
          stopWhen: stepCountIs(MAX_AGENT_STEPS),
        });

        for await (const part of result.fullStream) {
          if (part.type === 'text-delta') {
            assistantText += part.text;
            callbacks?.onTextDelta?.(part.text);
          } else if (part.type === 'error') {
            const errObj = part.error;
            throw errObj instanceof Error
              ? errObj
              : new Error(typeof errObj === 'string' ? errObj : JSON.stringify(errObj));
          }
        }

        let usage = null;
        try {
          usage = await result.usage;
        } catch {
          usage = null;
        }
        if (usage) {
          inputTokens = usage.inputTokens ?? 0;
          outputTokens = usage.outputTokens ?? 0;
        }
        break;
      } catch (attemptErr) {
        if (
          attempt < maxAttempts - 1 &&
          isRateLimitError(attemptErr) &&
          assistantText.length === 0 &&
          toolTraces.length === 0
        ) {
          const waitMs = parseRetryDelayMs(attemptErr, attempt);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }
        throw attemptErr;
      }
    }

    if (!assistantText.trim()) {
      assistantText =
        'I finished checking the menu, please tell me how you would like to proceed.';
      callbacks?.onTextDelta?.(assistantText);
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Unexpected agent error.';
    const isRateLimit = /429|rate limit|quota|resource exhausted/i.test(rawMsg);
    turnError = rawMsg;
    assistantText = isRateLimit
      ? 'The AI provider is temporarily rate-limited. Please wait a few seconds and try again — your cart and safety settings are still saved.'
      : `Sorry, I hit an error while handling that request: ${rawMsg}`;
    callbacks?.onTextDelta?.(assistantText);
  } finally {
    if (mcpClient) {
      await mcpClient.close().catch(() => {});
    }
  }

  const totalTokens = inputTokens + outputTokens;
  const estimatedCostUsd = estimateLlmCostUsd(provider, modelName, inputTokens, outputTokens);
  const latencyMs = Date.now() - startedAt;

  // Persist previewShown / pendingAck patch
  const constraintsPatch: Partial<ThreadConstraints> = {};
  const placedOrderRecord = orderPlaced as Record<string, unknown> | null;
  if (placedOrderRecord && typeof placedOrderRecord.order_id === 'string') {
    constraintsPatch.previewShown = null;
    constraintsPatch.pendingAck = null;
    constraintsPatch.lastActiveOrderId = placedOrderRecord.order_id;
  } else {
    if (latestPreviewInTurn) {
      constraintsPatch.previewShown = latestPreviewInTurn;
    } else if (placeOrderFailedInTurn) {
      constraintsPatch.previewShown = null;
    }
    if (latestPendingAckInTurn) {
      constraintsPatch.pendingAck = latestPendingAckInTurn;
    } else if (clearedPendingAck) {
      constraintsPatch.pendingAck = null;
    }
  }

  await recordAssistantMessage({
    threadId,
    content: assistantText,
    toolTraces,
    constraintsPatch: Object.keys(constraintsPatch).length > 0 ? constraintsPatch : undefined,
    metadata: {
      latencyMs,
      provider,
      modelName,
      inputTokens,
      outputTokens,
      totalTokens,
      estimatedCostUsd,
      ...(latestPreviewPayload ? { preview: latestPreviewPayload } : {}),
      ...(turnError ? { error: turnError } : {}),
    },
  });

  return {
    assistantText,
    toolTraces,
    previewShown: latestPreviewInTurn ?? (orderPlaced ? null : previousPreview),
    orderPlaced,
    usage: { inputTokens, outputTokens, totalTokens, estimatedCostUsd },
    latencyMs,
    provider,
    modelName,
    ...(turnError ? { error: turnError } : {}),
  };
}
