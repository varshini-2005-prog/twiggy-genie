import crypto from 'node:crypto';
import type { OrderItemSnapshot } from '@/db/schema';

export const HIGH_VALUE_THRESHOLD = 2000;
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000; // 10 minutes

export function generateOpaqueToken(prefix = 'twg'): string {
  return `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function generateConfirmationId(): string {
  return `cfm_${crypto.randomBytes(16).toString('base64url')}`;
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(10).toString('hex')}`;
}

/**
 * Deterministic hash binding user, restaurant, cart items (sorted by dish_id), total, and address.
 */
export function computeCartHash(params: {
  userId: string;
  restaurantId: string;
  items: Pick<OrderItemSnapshot, 'dish_id' | 'quantity' | 'unit_price'>[];
  total: number;
  address: { addressText: string; city: string; lat: number; lng: number };
}): string {
  const sortedItems = [...params.items]
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
    .map((item) => ({
      dish_id: item.dish_id,
      quantity: item.quantity,
      unit_price: item.unit_price,
    }));

  const payload = JSON.stringify({
    userId: params.userId,
    restaurantId: params.restaurantId,
    items: sortedItems,
    total: Math.round(params.total),
    address: {
      addressText: params.address.addressText,
      city: params.address.city,
      lat: Number(params.address.lat.toFixed(6)),
      lng: Number(params.address.lng.toFixed(6)),
    },
  });

  return crypto.createHash('sha256').update(payload).digest('hex');
}
