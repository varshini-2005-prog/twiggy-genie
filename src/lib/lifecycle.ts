import type { OrderStatus } from '@/db/schema';

export const ACTIVE_LIFECYCLE_STAGES: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

/**
 * Thresholds in simulated minutes from placedAt:
 * - 0m: PLACED
 * - 1m: ACCEPTED
 * - 3m: PREPARING
 * - 15m (or 60% of ETA): OUT_FOR_DELIVERY
 * - etaMinutes: DELIVERED
 */
export function getLifecycleThresholdsMinutes(etaMinutes: number): Array<{
  status: OrderStatus;
  atMinutes: number;
  note: string;
}> {
  const eta = Math.max(5, etaMinutes);
  const accepted = Math.min(1, eta * 0.1);
  const preparing = Math.min(3, eta * 0.25);
  const outForDelivery = Math.max(preparing + 1, eta * 0.65);

  return [
    { status: 'PLACED', atMinutes: 0, note: 'Order placed with restaurant.' },
    { status: 'ACCEPTED', atMinutes: accepted, note: 'Restaurant accepted your order.' },
    { status: 'PREPARING', atMinutes: preparing, note: 'Kitchen is preparing your dishes.' },
    {
      status: 'OUT_FOR_DELIVERY',
      atMinutes: outForDelivery,
      note: 'Delivery partner picked up your order and is on the way.',
    },
    { status: 'DELIVERED', atMinutes: eta, note: 'Order delivered. Enjoy your meal!' },
  ];
}

export function getConfiguredLifecycleSpeed(): number {
  const raw = Number(process.env.ORDER_LIFECYCLE_SPEED ?? '1');
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/**
 * Derives current order status from timestamps and speed multiplier.
 */
export function deriveOrderStatus(params: {
  placedAt: Date;
  currentStatus: OrderStatus;
  etaMinutes: number;
  lifecycleSpeed: number;
  now: Date;
}): {
  status: OrderStatus;
  reachedStages: Array<{ status: OrderStatus; at: Date; note: string }>;
} {
  if (params.currentStatus === 'CANCELLED') {
    return { status: 'CANCELLED', reachedStages: [] };
  }

  const speed = Math.max(0.01, params.lifecycleSpeed);
  const elapsedMs = Math.max(0, params.now.getTime() - params.placedAt.getTime());
  const simulatedMinutes = (elapsedMs / 60000) * speed;

  const thresholds = getLifecycleThresholdsMinutes(params.etaMinutes);
  const reachedStages = thresholds
    .filter((t) => simulatedMinutes >= t.atMinutes)
    .map((t) => ({
      status: t.status,
      at: new Date(params.placedAt.getTime() + (t.atMinutes * 60000) / speed),
      note: t.note,
    }));

  const latest =
    reachedStages.length > 0 ? reachedStages[reachedStages.length - 1].status : 'PLACED';

  return { status: latest, reachedStages };
}

export function canCancelOrder(status: OrderStatus): boolean {
  return status === 'PLACED' || status === 'ACCEPTED' || status === 'PREPARING';
}
