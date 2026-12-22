'use client';

import { useState } from 'react';
import {
  ShoppingBag,
  ShieldCheck,
  AlertTriangle,
  Clock,
  Trash2,
  Plus,
  Minus,
  Loader2,
  CheckCircle2,
} from 'lucide-react';

export interface CartData {
  restaurant_id: string | null;
  restaurant_name: string | null;
  is_open_now: boolean | null;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    veg_type: string;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    prep_minutes: number;
    eta_minutes: number;
  }>;
  item_count: number;
  total: number;
  eta_minutes: number | null;
  allergen_check: {
    passed: boolean;
    diet: string;
    allergens: string[];
  };
}

interface PreviewState {
  status: 'ready' | 'needs_high_value_ack' | 'needs_budget_override';
  confirmation_id: string | null;
  total: number;
  eta_minutes: number;
  budget_limit: number;
  over_budget: boolean;
  message: string;
}

export function CartPanel({
  cart,
  threadId,
  onCartChanged,
  onOrderPlaced,
}: {
  cart: CartData | null;
  threadId: string | null;
  onCartChanged: (next: CartData) => void;
  onOrderPlaced: (orderId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const updateQty = async (dishId: string, quantity: number) => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await fetch('/api/cart/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dish_id: dishId, quantity, mode: 'set', threadId }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.message ?? 'Could not update item.');
      else onCartChanged(data);
    } catch {
      setError('Network error updating cart.');
    } finally {
      setBusy(false);
    }
  };

  const clearAll = async () => {
    setBusy(true);
    setError(null);
    setPreview(null);
    try {
      const res = await fetch('/api/cart', { method: 'DELETE' });
      if (res.ok) onCartChanged(await res.json());
    } finally {
      setBusy(false);
    }
  };

  const requestPreview = async (opts?: { budget_override?: boolean; acknowledged_total?: number }) => {
    setBusy(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await fetch('/api/orders/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          threadId,
          budget_override: opts?.budget_override ?? false,
          acknowledged_total: opts?.acknowledged_total,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? 'Could not preview order.');
      } else {
        setPreview(data);
      }
    } catch {
      setError('Network error previewing order.');
    } finally {
      setBusy(false);
    }
  };

  const confirmOrder = async () => {
    if (!preview?.confirmation_id) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation_id: preview.confirmation_id, threadId }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? 'Could not place order.');
      } else {
        setPreview(null);
        setSuccess(`Order ${data.order_id} placed!`);
        onOrderPlaced(data.order_id);
        const cartRes = await fetch('/api/cart');
        if (cartRes.ok) onCartChanged(await cartRes.json());
      }
    } catch {
      setError('Network error placing order.');
    } finally {
      setBusy(false);
    }
  };

  const isEmpty = !cart || cart.items.length === 0;

  return (
    <div className="flex h-full flex-col bg-white">
      <div className="flex items-center justify-between border-b border-stone-200 px-4 py-3">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-orange-600" />
          <h2 className="text-sm font-semibold text-stone-900">Your Cart</h2>
          {cart && cart.item_count > 0 && (
            <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[11px] font-semibold text-orange-700">
              {cart.item_count}
            </span>
          )}
        </div>
        {!isEmpty && (
          <button
            type="button"
            disabled={busy}
            onClick={clearAll}
            className="text-xs text-stone-400 hover:text-red-600 flex items-center gap-1"
          >
            <Trash2 className="h-3.5 w-3.5" /> Clear
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        {isEmpty ? (
          <div className="flex h-full flex-col items-center justify-center text-center py-10">
            <div className="rounded-full bg-stone-100 p-3 text-stone-400 mb-3">
              <ShoppingBag className="h-6 w-6" />
            </div>
            <p className="text-sm font-medium text-stone-700">Cart is empty</p>
            <p className="mt-1 text-xs text-stone-400 max-w-[210px]">
              Ask Genie for something spicy, light, or Jain — items appear here live after every tool call.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="rounded-lg bg-stone-50 border border-stone-200 px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-stone-800">
                  {cart.restaurant_name}
                </span>
                <span
                  className={`text-[10px] font-medium px-1.5 py-0.5 rounded-full ${
                    cart.is_open_now
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {cart.is_open_now ? 'Open' : 'Closed'}
                </span>
              </div>
              {cart.eta_minutes !== null && (
                <div className="mt-1 flex items-center gap-1 text-[11px] text-stone-500">
                  <Clock className="h-3 w-3" /> Est. delivery {cart.eta_minutes} min (slowest dish + travel)
                </div>
              )}
            </div>

            <div className="divide-y divide-stone-100">
              {cart.items.map((item) => (
                <div key={item.dish_id} className="py-2.5 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                          item.veg_type === 'veg'
                            ? 'bg-emerald-600'
                            : item.veg_type === 'egg'
                              ? 'bg-amber-500'
                              : 'bg-red-600'
                        }`}
                      />
                      <span className="text-xs font-medium text-stone-900 truncate">
                        {item.name}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[10px] text-stone-400 font-mono">
                      {item.dish_id} · ₹{item.unit_price} · spice {item.spice_level}/5
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <div className="flex items-center rounded-lg border border-stone-200">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => updateQty(item.dish_id, item.quantity - 1)}
                        className="px-1.5 py-1 text-stone-600 hover:bg-stone-50"
                        aria-label="Decrease quantity"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="px-2 text-xs font-semibold tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => updateQty(item.dish_id, item.quantity + 1)}
                        className="px-1.5 py-1 text-stone-600 hover:bg-stone-50"
                        aria-label="Increase quantity"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="text-xs font-semibold text-stone-800 tabular-nums">
                      ₹{item.line_total}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            <div
              className={`rounded-lg border px-2.5 py-2 text-[11px] flex items-start gap-2 ${
                cart.allergen_check.passed
                  ? 'border-emerald-200 bg-emerald-50/70 text-emerald-800'
                  : 'border-red-200 bg-red-50 text-red-800'
              }`}
            >
              {cart.allergen_check.passed ? (
                <ShieldCheck className="h-4 w-4 shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              )}
              <div>
                <div className="font-semibold">
                  {cart.allergen_check.passed ? 'Safety check passed' : 'Safety violation'}
                </div>
                <div className="opacity-80">
                  Diet: {cart.allergen_check.diet} · Avoiding:{' '}
                  {cart.allergen_check.allergens.length > 0
                    ? cart.allergen_check.allergens.join(', ')
                    : 'none'}
                </div>
              </div>
            </div>
          </div>
        )}

        {preview && (
          <div className="mt-3 rounded-xl border border-orange-200 bg-orange-50/80 p-3 text-xs space-y-2">
            <div className="font-semibold text-orange-900">
              {preview.status === 'needs_high_value_ack'
                ? 'High-value confirmation required (> ₹2,000)'
                : preview.status === 'needs_budget_override'
                  ? 'Over budget confirmation'
                  : 'Ready to place order'}
            </div>
            <p className="text-orange-800/90 leading-relaxed">{preview.message}</p>
            <div className="flex flex-wrap gap-2 pt-1">
              {preview.status === 'needs_high_value_ack' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    requestPreview({
                      acknowledged_total: preview.total,
                      budget_override: preview.over_budget,
                    })
                  }
                  className="rounded-lg bg-orange-600 px-3 py-1.5 font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  Agree to ₹{preview.total}
                </button>
              )}
              {preview.status === 'needs_budget_override' && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => requestPreview({ budget_override: true })}
                  className="rounded-lg bg-orange-600 px-3 py-1.5 font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  Override budget &amp; preview
                </button>
              )}
              {preview.status === 'ready' && preview.confirmation_id && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={confirmOrder}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1"
                >
                  {busy && <Loader2 className="h-3 w-3 animate-spin" />}
                  Confirm &amp; Place ₹{preview.total}
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => setPreview(null)}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-stone-600 hover:bg-stone-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </div>
        )}
        {success && (
          <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4" /> {success}
          </div>
        )}
      </div>

      {!isEmpty && (
        <div className="border-t border-stone-200 p-4 space-y-2.5">
          <div className="flex items-center justify-between text-sm">
            <span className="text-stone-500">Total (no hidden fees)</span>
            <span className="font-bold text-stone-900 tabular-nums">₹{cart.total}</span>
          </div>
          {!preview && (
            <div className="flex gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => requestPreview()}
                className="flex-1 rounded-xl bg-orange-600 px-3 py-2.5 text-xs font-semibold text-white hover:bg-orange-700 transition disabled:opacity-50 flex items-center justify-center gap-1.5"
              >
                {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Preview &amp; Confirm
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={clearAll}
                className="rounded-xl border border-stone-200 px-3 py-2.5 text-xs font-medium text-stone-600 hover:bg-stone-50 disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
