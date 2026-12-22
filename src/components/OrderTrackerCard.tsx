'use client';

import { useEffect, useState } from 'react';
import { Clock, MapPin, XCircle, CheckCircle2, Truck, ChefHat, Radio } from 'lucide-react';

export interface TrackedOrder {
  order_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';
  total: number;
  eta_minutes: number;
  can_cancel: boolean;
  placed_at: string;
  cancelled_at: string | null;
  items: Array<{
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }>;
  events: Array<{ status: string; note: string; at: string }>;
}

const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

const STAGE_LABELS: Record<string, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export function OrderTrackerCard({
  orderId,
  onCancelled,
}: {
  orderId: string;
  onCancelled?: (order: TrackedOrder) => void;
}) {
  const [order, setOrder] = useState<TrackedOrder | null>(null);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    let closed = false;
    let es: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      es = new EventSource(`/api/orders/${encodeURIComponent(orderId)}/stream`);
      es.onopen = () => {
        setConnected(true);
        setError(null);
      };
      es.addEventListener('order_update', (evt) => {
        try {
          const data = JSON.parse((evt as MessageEvent).data) as TrackedOrder;
          setOrder(data);
        } catch {
          // ignore parse errors
        }
      });
      es.addEventListener('done', () => {
        setConnected(false);
        es?.close();
      });
      es.addEventListener('reconnect', () => {
        setConnected(false);
        es?.close();
        retryTimer = setTimeout(connect, 1500);
      });
      es.onerror = () => {
        setConnected(false);
        es?.close();
        if (!closed) {
          retryTimer = setTimeout(connect, 3000);
        }
      };
    };

    connect();

    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      es?.close();
    };
  }, [orderId]);

  const handleCancel = async () => {
    if (!order || !order.can_cancel) return;
    setCancelling(true);
    setError(null);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.order_id)}/cancel`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.message ?? 'Could not cancel order.');
      } else {
        const refreshed = await fetch(`/api/orders/${encodeURIComponent(order.order_id)}`);
        if (refreshed.ok) {
          const updated = (await refreshed.json()) as TrackedOrder;
          setOrder(updated);
          onCancelled?.(updated);
        }
      }
    } catch {
      setError('Network error while cancelling.');
    } finally {
      setCancelling(false);
    }
  };

  if (!order) {
    return (
      <div className="rounded-xl border border-orange-200 bg-orange-50/50 p-3 text-xs text-stone-600">
        Connecting to live tracking for <span className="font-mono">{orderId}</span>…
      </div>
    );
  }

  const stageIdx = STAGES.indexOf(order.status as (typeof STAGES)[number]);
  const isCancelled = order.status === 'CANCELLED';

  return (
    <div className="rounded-xl border border-stone-200 bg-white p-3.5 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold text-stone-900">{order.restaurant_name}</span>
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                isCancelled
                  ? 'bg-red-100 text-red-700'
                  : order.status === 'DELIVERED'
                    ? 'bg-emerald-100 text-emerald-700'
                    : 'bg-orange-100 text-orange-700'
              }`}
            >
              {order.status === 'PREPARING' && <ChefHat className="h-3 w-3" />}
              {order.status === 'OUT_FOR_DELIVERY' && <Truck className="h-3 w-3" />}
              {order.status === 'DELIVERED' && <CheckCircle2 className="h-3 w-3" />}
              {isCancelled && <XCircle className="h-3 w-3" />}
              {STAGE_LABELS[order.status] ?? order.status}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-3 text-[11px] text-stone-500">
            <span className="font-mono">{order.order_id}</span>
            <span className="inline-flex items-center gap-1">
              <Clock className="h-3 w-3" /> ~{order.eta_minutes} min
            </span>
            <span className="font-semibold text-stone-700">₹{order.total}</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {connected && (
            <span className="inline-flex items-center gap-1 text-[10px] font-medium text-emerald-600">
              <Radio className="h-3 w-3 animate-pulse" /> LIVE
            </span>
          )}
          {order.can_cancel && (
            <button
              type="button"
              disabled={cancelling}
              onClick={handleCancel}
              className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:opacity-50"
            >
              {cancelling ? 'Cancelling…' : 'Cancel order'}
            </button>
          )}
        </div>
      </div>

      {!isCancelled && (
        <div className="mt-3 grid grid-cols-5 gap-1">
          {STAGES.map((stage, i) => (
            <div key={stage} className="space-y-1">
              <div
                className={`h-1.5 rounded-full transition-all ${
                  i <= stageIdx ? 'bg-orange-500' : 'bg-stone-200'
                }`}
              />
              <div
                className={`text-[10px] truncate ${
                  i <= stageIdx ? 'font-medium text-stone-800' : 'text-stone-400'
                }`}
              >
                {STAGE_LABELS[stage]}
              </div>
            </div>
          ))}
        </div>
      )}

      {order.events.length > 0 && (
        <div className="mt-2.5 border-t border-stone-100 pt-2 text-[11px] text-stone-500 flex items-center gap-1.5">
          <MapPin className="h-3 w-3 shrink-0 text-orange-500" />
          <span>{order.events[order.events.length - 1].note}</span>
        </div>
      )}

      {error && <div className="mt-2 text-xs text-red-600">{error}</div>}
    </div>
  );
}
