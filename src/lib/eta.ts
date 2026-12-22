const EARTH_RADIUS_KM = 6371;

export function getDeliverySpeedKmh(): number {
  const raw = Number(process.env.DELIVERY_SPEED_KMH ?? '25');
  return Number.isFinite(raw) && raw > 0 ? raw : 25;
}

function toRadians(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Great-circle Haversine distance in kilometres between two lat/lng points.
 */
export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const dLat = toRadians(lat2 - lat1);
  const dLng = toRadians(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRadians(lat1)) *
      Math.cos(toRadians(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Travel time in whole minutes at the configured average speed (default 25 km/h).
 * Minimum 2 minutes if distance > 0, rounded up.
 */
export function calculateTravelMinutes(
  fromLat: number,
  fromLng: number,
  toLat: number,
  toLng: number,
  speedKmh: number = getDeliverySpeedKmh()
): { distanceKm: number; travelMinutes: number } {
  const distanceKm = haversineKm(fromLat, fromLng, toLat, toLng);
  if (distanceKm <= 0.001) {
    return { distanceKm: 0, travelMinutes: 0 };
  }
  const minutes = Math.ceil((distanceKm / speedKmh) * 60);
  return {
    distanceKm: Number(distanceKm.toFixed(2)),
    travelMinutes: Math.max(2, minutes),
  };
}

/**
 * Dish ETA = prep_minutes + travel time.
 */
export function calculateDishEta(
  prepMinutes: number,
  restaurantLat: number,
  restaurantLng: number,
  userLat: number,
  userLng: number,
  speedKmh: number = getDeliverySpeedKmh()
): { etaMinutes: number; prepMinutes: number; travelMinutes: number; distanceKm: number } {
  const { distanceKm, travelMinutes } = calculateTravelMinutes(
    restaurantLat,
    restaurantLng,
    userLat,
    userLng,
    speedKmh
  );
  return {
    etaMinutes: Math.round(prepMinutes) + travelMinutes,
    prepMinutes: Math.round(prepMinutes),
    travelMinutes,
    distanceKm,
  };
}

/**
 * Cart ETA uses the slowest dish's prep_minutes + travel time from restaurant to user address.
 */
export function calculateCartEta(
  prepMinutesList: number[],
  restaurantLat: number,
  restaurantLng: number,
  userLat: number,
  userLng: number,
  speedKmh: number = getDeliverySpeedKmh()
): { etaMinutes: number; slowestPrepMinutes: number; travelMinutes: number; distanceKm: number } {
  const slowestPrepMinutes =
    prepMinutesList.length > 0 ? Math.max(...prepMinutesList.map((p) => Math.round(p))) : 0;
  const { distanceKm, travelMinutes } = calculateTravelMinutes(
    restaurantLat,
    restaurantLng,
    userLat,
    userLng,
    speedKmh
  );
  return {
    etaMinutes: slowestPrepMinutes + travelMinutes,
    slowestPrepMinutes,
    travelMinutes,
    distanceKm,
  };
}
