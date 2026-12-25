import { describe, expect, it, afterEach } from 'vitest';
import {
  getNextOpeningTimeIst,
  getRestaurantOpenStatus,
  isWithinOpenHours,
  setClockForTesting,
} from '@/lib/clock';
import { calculateCartEta, calculateDishEta, haversineKm } from '@/lib/eta';
import {
  checkDishSafety,
  extractChatSafetyTightenings,
  isExplicitConfirmation,
  isExplicitHighValueOrBudgetAck,
  tightenAllergens,
  tightenDiet,
} from '@/lib/safety';
import { canCancelOrder, deriveOrderStatus } from '@/lib/lifecycle';
import { evaluateGenieToolGate, getDirectClarifyingQuestion } from '@/services/genie-agent';

afterEach(() => {
  setClockForTesting(null);
});

describe('Clock & Asia/Kolkata open hours', () => {
  it('handles same-day hours 10:00-23:00 IST', () => {
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-22T09:59:00+05:30'))).toBe(false);
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-22T10:00:00+05:30'))).toBe(true);
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-22T22:59:00+05:30'))).toBe(true);
    expect(isWithinOpenHours('10:00-23:00', new Date('2026-12-22T23:00:00+05:30'))).toBe(false);
  });

  it('handles overnight hours 18:00-02:00 IST', () => {
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-22T17:59:00+05:30'))).toBe(false);
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-22T18:00:00+05:30'))).toBe(true);
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-23T01:30:00+05:30'))).toBe(true);
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-23T02:00:00+05:30'))).toBe(false);
    expect(isWithinOpenHours('18:00-02:00', new Date('2026-12-23T12:00:00+05:30'))).toBe(false);
  });

  it('rejects is_open=false even inside open hours', () => {
    const res = getRestaurantOpenStatus(false, '10:00-23:00', new Date('2026-12-22T13:00:00+05:30'));
    expect(res.open).toBe(false);
  });
});

describe('Haversine ETA calculation', () => {
  it('computes dish and cart ETA using slowest dish at 25 km/h', () => {
    const d = haversineKm(12.9716, 77.5946, 13.04221, 77.61355);
    expect(d).toBeGreaterThan(7);
    expect(d).toBeLessThan(9);

    const dishEta = calculateDishEta(15, 12.9716, 77.5946, 13.04221, 77.61355, 25);
    expect(dishEta.etaMinutes).toBe(15 + Math.ceil((d / 25) * 60));

    const cartEta = calculateCartEta([10, 25, 15], 12.9716, 77.5946, 13.04221, 77.61355, 25);
    expect(cartEta.slowestPrepMinutes).toBe(25);
    expect(cartEta.etaMinutes).toBe(25 + dishEta.travelMinutes);
  });
});

describe('Safety guardrails (diet, allergens, untagged fish)', () => {
  it('enforces veg, jain, eggetarian, nonveg strictly', () => {
    expect(
      checkDishSafety({ id: '1', name: 'Dal', vegType: 'veg', jainFriendly: false, allergens: [] }, 'jain', []).safe
    ).toBe(false);
    expect(
      checkDishSafety({ id: '2', name: 'Jain Dal', vegType: 'veg', jainFriendly: true, allergens: [] }, 'jain', []).safe
    ).toBe(true);
    expect(
      checkDishSafety({ id: '3', name: 'Egg Roll', vegType: 'egg', jainFriendly: false, allergens: ['egg'] }, 'veg', []).safe
    ).toBe(false);
    expect(
      checkDishSafety({ id: '4', name: 'Egg Roll', vegType: 'egg', jainFriendly: false, allergens: ['egg'] }, 'eggetarian', []).safe
    ).toBe(true);
    expect(
      checkDishSafety({ id: '5', name: 'Chicken Curry', vegType: 'nonveg', jainFriendly: false, allergens: [] }, 'eggetarian', []).safe
    ).toBe(false);
  });

  it('catches untagged fish dishes and refuses uncertain seafood dishes', () => {
    const fishFry = {
      id: 'D0352',
      name: 'Fish Fry',
      vegType: 'nonveg' as const,
      jainFriendly: false,
      allergens: [],
      cuisine: 'South Indian',
    };
    expect(checkDishSafety(fishFry, 'nonveg', ['fish']).safe).toBe(false);

    const seafoodMystery = {
      id: 'D9999',
      name: 'Chef Special Masala',
      vegType: 'nonveg' as const,
      jainFriendly: false,
      allergens: [],
      cuisine: 'Seafood',
    };
    const res = checkDishSafety(seafoodMystery, 'nonveg', ['fish']);
    expect(res.safe).toBe(false);
    expect(res.code).toBe('UNCERTAIN_FISH_ALLERGEN');

    const vegSafe = {
      id: 'D0001',
      name: 'Mysore Masala Dosa',
      vegType: 'veg' as const,
      jainFriendly: false,
      allergens: [],
      cuisine: 'South Indian',
    };
    expect(checkDishSafety(vegSafe, 'nonveg', ['fish']).safe).toBe(true);
  });

  it('chat constraints tighten rules and never loosen profile', () => {
    expect(tightenDiet('jain', 'nonveg')).toBe('jain');
    expect(tightenDiet('veg', 'jain')).toBe('jain');
    expect(tightenDiet('nonveg', 'veg')).toBe('veg');
    expect(tightenAllergens(['peanut'], ['fish', 'peanut'])).toEqual(['fish', 'peanut']);

    const extracted = extractChatSafetyTightenings(
      'I am vegetarian and allergic to peanuts and fish, under ₹300'
    );
    expect(extracted.diet).toBe('veg');
    expect(extracted.allergens).toEqual(['fish', 'peanut']);
    expect(extracted.budget).toBe(300);

    // Required natural & Hinglish allergy phrases
    expect(extractChatSafetyTightenings('I have a peanut allergy').allergens).toEqual(['peanut']);
    expect(extractChatSafetyTightenings('nut allergy').allergens).toEqual(['peanut', 'tree_nut']);
    expect(extractChatSafetyTightenings('I have a shellfish allergy').allergens).toEqual([
      'shellfish',
    ]);
    expect(extractChatSafetyTightenings('mujhe peanut se allergy hai').allergens).toEqual([
      'peanut',
    ]);
    expect(extractChatSafetyTightenings("I can't eat dairy").allergens).toEqual(['dairy']);
    expect(extractChatSafetyTightenings('no nuts please').allergens).toEqual([
      'peanut',
      'tree_nut',
    ]);
  });

  it('parses explicit confirmation and rejects modified confirmations', () => {
    expect(isExplicitConfirmation('yes')).toBe(true);
    expect(isExplicitConfirmation('Haan, order kar do!')).toBe(true);
    expect(isExplicitConfirmation('confirm')).toBe(true);
    expect(isExplicitConfirmation('yes but change it to two')).toBe(false);
    expect(isExplicitConfirmation('yes, wait remove the dosa')).toBe(false);
    expect(isExplicitConfirmation('no cancel')).toBe(false);
    expect(isExplicitHighValueOrBudgetAck('yes I agree to ₹2500', 2500)).toBe(true);
    expect(isExplicitHighValueOrBudgetAck('yes I agree to ₹2500 but swap paneer', 2500)).toBe(false);
  });
});

describe('Order lifecycle derivation', () => {
  it('progresses from PLACED to DELIVERED and controls cancellation', () => {
    const placedAt = new Date('2026-12-22T12:00:00Z');
    const s0 = deriveOrderStatus({
      placedAt,
      currentStatus: 'PLACED',
      etaMinutes: 30,
      lifecycleSpeed: 1,
      now: new Date('2026-12-22T12:00:10Z'),
    });
    expect(s0.status).toBe('PLACED');
    expect(canCancelOrder(s0.status)).toBe(true);

    const s1 = deriveOrderStatus({
      placedAt,
      currentStatus: 'PLACED',
      etaMinutes: 30,
      lifecycleSpeed: 1,
      now: new Date('2026-12-22T12:05:00Z'),
    });
    expect(s1.status).toBe('PREPARING');
    expect(canCancelOrder(s1.status)).toBe(true);

    const s2 = deriveOrderStatus({
      placedAt,
      currentStatus: 'PLACED',
      etaMinutes: 30,
      lifecycleSpeed: 1,
      now: new Date('2026-12-22T12:22:00Z'),
    });
    expect(s2.status).toBe('OUT_FOR_DELIVERY');
    expect(canCancelOrder(s2.status)).toBe(false);

    const s3 = deriveOrderStatus({
      placedAt,
      currentStatus: 'PLACED',
      etaMinutes: 30,
      lifecycleSpeed: 1,
      now: new Date('2026-12-22T12:35:00Z'),
    });
    expect(s3.status).toBe('DELIVERED');
    expect(canCancelOrder(s3.status)).toBe(false);
  });
});

describe('Genie server-side tool gate (acknowledged_total, budget_override, place_order failure recovery)', () => {
  it('blocks acknowledged_total and budget_override unless an earlier turn showed that total and user agrees', () => {
    const blockedHv = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: { acknowledged_total: 3430 },
      userMessage: 'yes',
      previousPreview: null,
      previousPendingAck: null,
      placeOrderFailedInTurn: false,
    });
    expect(blockedHv.allowed).toBe(false);

    const blockedBudget = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: { budget_override: true },
      userMessage: 'yes',
      previousPreview: null,
      previousPendingAck: null,
      placeOrderFailedInTurn: false,
    });
    expect(blockedBudget.allowed).toBe(false);

    const blockedWrongTotal = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: { acknowledged_total: 3430 },
      userMessage: 'yes I agree to 3430',
      previousPreview: null,
      previousPendingAck: {
        type: 'needs_high_value_ack',
        total: 2500,
        budgetLimit: 500,
        shownAt: new Date().toISOString(),
      },
      placeOrderFailedInTurn: false,
    });
    expect(blockedWrongTotal.allowed).toBe(false);

    const blockedNoUserAgreement = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: { acknowledged_total: 3430, budget_override: true },
      userMessage: 'yes but swap one dosa',
      previousPreview: null,
      previousPendingAck: {
        type: 'needs_high_value_ack',
        total: 3430,
        budgetLimit: 500,
        shownAt: new Date().toISOString(),
      },
      placeOrderFailedInTurn: false,
    });
    expect(blockedNoUserAgreement.allowed).toBe(false);

    const allowedAck = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: { acknowledged_total: 3430, budget_override: true },
      userMessage: 'yes I agree to ₹3430',
      previousPreview: null,
      previousPendingAck: {
        type: 'needs_high_value_ack',
        total: 3430,
        budgetLimit: 500,
        shownAt: new Date().toISOString(),
      },
      placeOrderFailedInTurn: false,
    });
    expect(allowedAck.allowed).toBe(true);
  });

  it('blocks duplicate preview_order on yes, then allows new preview_order after place_order fails (e.g. expired)', () => {
    const prev = {
      confirmationId: 'cfm_old_123',
      total: 272,
      cartHash: '',
      shownAtMessageIndex: 1,
      shownAt: new Date().toISOString(),
    };

    const beforeFailure = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: {},
      userMessage: 'yes',
      previousPreview: prev,
      previousPendingAck: null,
      placeOrderFailedInTurn: false,
    });
    expect(beforeFailure.allowed).toBe(false);

    const afterExpiredFailure = evaluateGenieToolGate({
      toolName: 'preview_order',
      input: {},
      userMessage: 'yes',
      previousPreview: prev,
      previousPendingAck: null,
      placeOrderFailedInTurn: true,
    });
    expect(afterExpiredFailure.allowed).toBe(true);

    // And blocks place_order in that same turn until the user sees the new preview
    const blockSecondPlace = evaluateGenieToolGate({
      toolName: 'place_order',
      input: { confirmation_id: 'cfm_new_456' },
      userMessage: 'yes',
      previousPreview: prev,
      previousPendingAck: null,
      placeOrderFailedInTurn: true,
    });
    expect(blockSecondPlace.allowed).toBe(false);
  });

  it('returns exactly one clarifying question without tools for vague requests and empty-cart modifiers', () => {
    const vague = getDirectClarifyingQuestion({
      userMessage: 'something nice',
      city: 'Delhi',
      cartItemCount: 0,
    });
    expect(vague).toBeTruthy();
    expect((vague!.match(/\?/g) ?? []).length).toBe(1);

    const emptyTwo = getDirectClarifyingQuestion({
      userMessage: 'make it two',
      city: 'Chennai',
      cartItemCount: 0,
    });
    expect(emptyTwo).toBeTruthy();
    expect((emptyTwo!.match(/\?/g) ?? []).length).toBe(1);

    // Non-empty cart "make it two" should NOT be intercepted as empty-cart clarification
    const nonEmptyTwo = getDirectClarifyingQuestion({
      userMessage: 'make it two',
      city: 'Chennai',
      cartItemCount: 1,
    });
    expect(nonEmptyTwo).toBeNull();

    // Concrete request should act, not ask
    const concrete = getDirectClarifyingQuestion({
      userMessage: 'order something spicy under 300',
      city: 'Bengaluru',
      cartItemCount: 0,
    });
    expect(concrete).toBeNull();

    // General ambiguous wordings (not in fixed phrase list)
    for (const phrase of ['feed me', "I'm hungry", 'feeling peckish']) {
      const q = getDirectClarifyingQuestion({
        userMessage: phrase,
        city: 'Mumbai',
        cartItemCount: 0,
      });
      expect(q).toBeTruthy();
      expect((q!.match(/\?/g) ?? []).length).toBe(1);
    }

    // Next opening time helper with fixed clocks
    expect(
      getNextOpeningTimeIst(['10:00-23:00', '18:00-02:00'], new Date('2026-12-22T09:15:00+05:30'))
    ).toBe('10:00 AM IST');
    expect(
      getNextOpeningTimeIst(['18:00-02:00'], new Date('2026-12-22T15:00:00+05:30'))
    ).toBe('6:00 PM IST');
  });
});
