'use client';

import { Clock, ShieldCheck, AlertTriangle, CheckCircle2 } from 'lucide-react';

export interface PreviewCardData {
  status: 'ready' | 'needs_high_value_ack' | 'needs_budget_override';
  confirmation_id: string | null;
  expires_at: string | null;
  restaurant_id: string;
  restaurant_name: string;
  items: Array<{
    dish_id: string;
    name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    veg_type: string;
    spice_level: number;
  }>;
  total: number;
  eta_minutes: number;
  address?: { address_text: string; city: string };
  budget_limit: number;
  over_budget: boolean;
  allergen_check: {
    passed: boolean;
    diet: string;
    allergens: string[];
  };
  message?: string;
}

export function isPreviewConfirmable(preview: PreviewCardData | null | undefined): boolean {
  return Boolean(
    preview &&
      preview.status === 'ready' &&
      typeof preview.confirmation_id === 'string' &&
      preview.confirmation_id.length > 0
  );
}

export function isPreviewConfirmed(
  preview: PreviewCardData | null | undefined,
  confirmedPreviewIds: string[]
): boolean {
  return Boolean(
    preview?.confirmation_id && confirmedPreviewIds.includes(preview.confirmation_id)
  );
}

export function OrderPreviewCard({
  preview,
  disabled,
  alreadyConfirmed,
  onConfirm,
}: {
  preview: PreviewCardData;
  disabled?: boolean;
  alreadyConfirmed?: boolean;
  onConfirm?: () => void;
}) {
  const confirmable = isPreviewConfirmable(preview);

  return (
    <div
      data-testid="order-preview-card"
      data-total={preview.total}
      data-confirmable={confirmable ? 'true' : 'false'}
      className="mt-2.5 rounded-xl border border-stone-200 bg-stone-50/80 p-3.5 text-xs space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-stone-900 text-sm">{preview.restaurant_name}</span>
        <span className="inline-flex items-center gap-1 rounded-full bg-white border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-600">
          <Clock className="h-3 w-3 text-orange-600" /> ~{preview.eta_minutes} min
        </span>
      </div>

      <div className="divide-y divide-stone-200/70 rounded-lg bg-white border border-stone-200/80 px-2.5">
        {preview.items.map((item) => (
          <div key={item.dish_id} className="py-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <span
                className={`inline-block h-2 w-2 rounded-full shrink-0 ${
                  item.veg_type === 'veg'
                    ? 'bg-emerald-600'
                    : item.veg_type === 'egg'
                      ? 'bg-amber-500'
                      : 'bg-red-600'
                }`}
              />
              <span className="font-medium text-stone-800 truncate">{item.name}</span>
              <span className="text-stone-400 shrink-0">× {item.quantity}</span>
            </div>
            <span className="font-semibold text-stone-800 tabular-nums shrink-0">
              ₹{item.line_total}
            </span>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between text-sm pt-0.5">
        <span className="text-stone-600 font-medium">Order Total (no hidden fees)</span>
        <span data-testid="preview-total" className="font-bold text-stone-900 tabular-nums">
          ₹{preview.total}
        </span>
      </div>

      <div
        className={`rounded-lg border px-2.5 py-1.5 flex items-center gap-2 text-[11px] ${
          preview.allergen_check.passed
            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
            : 'border-red-200 bg-red-50 text-red-800'
        }`}
      >
        {preview.allergen_check.passed ? (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>
          {preview.allergen_check.passed ? 'Allergen & diet check passed' : 'Safety check failed'} (
          {preview.allergen_check.diet}
          {preview.allergen_check.allergens.length > 0
            ? `, avoiding ${preview.allergen_check.allergens.join(', ')}`
            : ', no allergens'}
          )
        </span>
      </div>

      {!confirmable && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
          {preview.status === 'needs_high_value_ack'
            ? `High-value order (> ₹2,000): reply to acknowledge ₹${preview.total} before confirming.`
            : `Over budget (limit ₹${preview.budget_limit}): reply to confirm budget override or adjust items.`}
        </div>
      )}

      {confirmable && !alreadyConfirmed && onConfirm && (
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="w-full rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 transition disabled:opacity-50"
        >
          Confirm &amp; Place Order (₹{preview.total})
        </button>
      )}

      {confirmable && alreadyConfirmed && (
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
          <CheckCircle2 className="h-3.5 w-3.5" /> Confirmed
        </div>
      )}
    </div>
  );
}
