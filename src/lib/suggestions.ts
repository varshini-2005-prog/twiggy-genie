import { getIstHour, getNow } from './clock';

export interface TimeSuggestion {
  label: string;
  mealSlot: 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late-night';
  prompt: string;
  cuisineHint: string;
}

export function getTimeOfDaySuggestion(now: Date = getNow()): TimeSuggestion {
  const hour = getIstHour(now);

  if (hour >= 6 && hour < 11) {
    return {
      label: 'Morning breakfast pick',
      mealSlot: 'breakfast',
      prompt: 'Order a quick breakfast under ₹250 that arrives in 25 minutes',
      cuisineHint: 'South Indian',
    };
  }
  if (hour >= 11 && hour < 16) {
    return {
      label: 'Lunchtime suggestion',
      mealSlot: 'lunch',
      prompt: 'Get me a light lunch under ₹300 arriving quickly',
      cuisineHint: 'North Indian',
    };
  }
  if (hour >= 16 && hour < 19) {
    return {
      label: 'Evening snack time',
      mealSlot: 'snack',
      prompt: 'Something crispy and spicy for evening snacks under ₹200',
      cuisineHint: 'Street Food',
    };
  }
  if (hour >= 19 && hour < 23) {
    return {
      label: 'Dinner suggestion',
      mealSlot: 'dinner',
      prompt: 'Recommend a comforting dinner under ₹400',
      cuisineHint: 'Biryani',
    };
  }
  return {
    label: 'Late-night craving',
    mealSlot: 'late-night',
    prompt: 'Show open late-night options under ₹350',
    cuisineHint: 'Fast Food',
  };
}
