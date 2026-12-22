import type { DietType, VegType } from '@/db/schema';

export const KNOWN_ALLERGENS = [
  'dairy',
  'gluten',
  'soy',
  'peanut',
  'tree_nut',
  'egg',
  'shellfish',
  'fish',
] as const;

export type KnownAllergen = (typeof KNOWN_ALLERGENS)[number];

const ALLERGEN_ALIASES: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  ghee: 'dairy',
  butter: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  walnut: 'tree_nut',
  pistachio: 'tree_nut',
  egg: 'egg',
  eggs: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  mussel: 'shellfish',
  oyster: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
  fish: 'fish',
  machli: 'fish',
  macchi: 'fish',
  seafood: 'fish',
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return ALLERGEN_ALIASES[cleaned] ?? cleaned.replace(/\s+/g, '_');
}

export function normalizeAllergenList(list: string[]): string[] {
  return [...new Set(list.map(normalizeAllergen).filter(Boolean))].sort();
}

// Strict diet ranking: higher number = stricter restriction
const DIET_STRICTNESS: Record<DietType, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

/**
 * Merges profile diet and conversation-level diet. Chat can ONLY tighten, never loosen.
 */
export function tightenDiet(profileDiet: DietType, chatDiet?: DietType | null): DietType {
  if (!chatDiet) return profileDiet;
  return DIET_STRICTNESS[chatDiet] > DIET_STRICTNESS[profileDiet] ? chatDiet : profileDiet;
}

/**
 * Merges profile allergens and conversation-level allergens. Chat can ONLY add, never remove.
 */
export function tightenAllergens(profileAllergens: string[], chatAllergens?: string[] | null): string[] {
  const merged = [...(profileAllergens ?? []), ...(chatAllergens ?? [])];
  return normalizeAllergenList(merged);
}

// Keywords for untagged fish allergy detection (dataset has no "fish" allergen tag!)
const FISH_KEYWORDS_REGEX =
  /\b(fish|machli|macchi|meen|machhli|salmon|tuna|rohu|katla|catla|hilsa|pomfret|surmai|basa|mackerel|sardine|kingfish|seafood|bangda|rawas|anjal|karimeen|ilish|bhetki|anchovy|anchovies|trout|cod|snapper|tilapia)\b/i;

// Ambiguous non-veg dishes where fish/seafood cannot be ruled out safely when user has fish allergy
const AMBIGUOUS_SEAFOOD_REGEX =
  /\b(coastal|mangalorean|goan|malabar|konkani|bengali curry|curry platter|platter|chefs special|chef's special|mystery|assorted)\b/i;

const SHELLFISH_KEYWORDS_REGEX =
  /\b(prawn|prawns|shrimp|crab|lobster|squid|calamari|mussel|oyster|shellfish|scampi|jhinga|chingri)\b/i;

const EGG_KEYWORDS_REGEX = /\b(egg|eggs|anda|omlette|omelette|frittata)\b/i;

export interface SafetyDishInput {
  id: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  cuisine?: string;
}

export interface SafetyCheckResult {
  safe: boolean;
  reason?: string;
  code?: 'DIET_VIOLATION' | 'ALLERGEN_VIOLATION' | 'UNCERTAIN_FISH_ALLERGEN';
  matchedAllergens?: string[];
}

export function checkDietCompliance(
  dish: Pick<SafetyDishInput, 'vegType' | 'jainFriendly'>,
  diet: DietType
): SafetyCheckResult {
  if (diet === 'nonveg') return { safe: true };
  if (diet === 'eggetarian') {
    if (dish.vegType === 'veg' || dish.vegType === 'egg') return { safe: true };
    return {
      safe: false,
      code: 'DIET_VIOLATION',
      reason: `Dish is nonveg, which violates your eggetarian diet.`,
    };
  }
  if (diet === 'veg') {
    if (dish.vegType === 'veg') return { safe: true };
    return {
      safe: false,
      code: 'DIET_VIOLATION',
      reason: `Dish is ${dish.vegType}, which violates your vegetarian diet.`,
    };
  }
  // jain
  if (dish.vegType === 'veg' && dish.jainFriendly) return { safe: true };
  return {
    safe: false,
    code: 'DIET_VIOLATION',
    reason: `Dish is not Jain-friendly (${dish.vegType}, jain_friendly=${dish.jainFriendly}).`,
  };
}

export function checkAllergenCompliance(
  dish: SafetyDishInput,
  userAllergens: string[]
): SafetyCheckResult {
  const normalizedUser = normalizeAllergenList(userAllergens);
  if (normalizedUser.length === 0) return { safe: true };

  const dishAllergens = normalizeAllergenList(dish.allergens ?? []);
  const textToScan = `${dish.name} ${dish.cuisine ?? ''}`;
  const matched: string[] = [];

  for (const allergen of normalizedUser) {
    if (dishAllergens.includes(allergen)) {
      matched.push(allergen);
      continue;
    }

    // Dataset has no 'fish' allergen tag: match names/cuisine and refuse nonveg dishes when unsure
    if (allergen === 'fish') {
      if (FISH_KEYWORDS_REGEX.test(dish.name)) {
        matched.push('fish');
        continue;
      }
      if (dish.vegType === 'nonveg' && (dishAllergens.includes('shellfish') || SHELLFISH_KEYWORDS_REGEX.test(dish.name))) {
        return {
          safe: false,
          code: 'UNCERTAIN_FISH_ALLERGEN',
          matchedAllergens: ['fish'],
          reason: `Cannot confirm "${dish.name}" is free of fish cross-contact (seafood dish). Refusing to stay safe.`,
        };
      }
      if (
        dish.vegType === 'nonveg' &&
        (AMBIGUOUS_SEAFOOD_REGEX.test(textToScan) || (dish.cuisine ?? '').toLowerCase() === 'seafood')
      ) {
        return {
          safe: false,
          code: 'UNCERTAIN_FISH_ALLERGEN',
          matchedAllergens: ['fish'],
          reason: `Cannot confirm "${dish.name}" is fish-free (no fish tag in catalog and seafood/coastal dish). Refusing to stay safe.`,
        };
      }
    }

    if (allergen === 'shellfish' && SHELLFISH_KEYWORDS_REGEX.test(dish.name)) {
      matched.push('shellfish');
    }

    if (allergen === 'egg' && (dish.vegType === 'egg' || EGG_KEYWORDS_REGEX.test(dish.name))) {
      matched.push('egg');
    }
  }

  if (matched.length > 0) {
    const uniqueMatched = [...new Set(matched)];
    return {
      safe: false,
      code: 'ALLERGEN_VIOLATION',
      matchedAllergens: uniqueMatched,
      reason: `Dish "${dish.name}" contains your allergen(s): ${uniqueMatched.join(', ')}.`,
    };
  }

  return { safe: true };
}

export function checkDishSafety(
  dish: SafetyDishInput,
  diet: DietType,
  userAllergens: string[]
): SafetyCheckResult {
  const dietResult = checkDietCompliance(dish, diet);
  if (!dietResult.safe) return dietResult;
  return checkAllergenCompliance(dish, userAllergens);
}

/**
 * Extracts diet and allergen tightenings mentioned in a user's chat message
 * (including English and common Hinglish phrasings).
 * Never loosens constraints.
 */
export function extractChatSafetyTightenings(message: string): {
  diet?: DietType;
  allergens: string[];
  budget?: number;
} {
  const lower = message.toLowerCase();
  let diet: DietType | undefined;

  if (/\bjain\b/.test(lower)) {
    diet = 'jain';
  } else if (
    /\b(i am|i'm|im|strict|pure|only|sirf)\s+(vegetarian|veg)\b/.test(lower) ||
    /\bvegetarian\b/.test(lower) ||
    /\bno meat\b/.test(lower) ||
    /\bno non-?veg\b/.test(lower) ||
    /\bshakahari\b/.test(lower)
  ) {
    diet = 'veg';
  } else if (/\beggetarian\b/.test(lower)) {
    diet = 'eggetarian';
  }

  const allergens = new Set<string>();

  const allergyPatterns: Array<[RegExp, string[]]> = [
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(peanuts?|groundnuts?)\b/i, ['peanut']],
    [/\b(peanuts?|groundnuts?)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['peanut']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(tree[- ]nuts?|almonds?|cashews?|walnuts?|pistachios?)\b/i, ['tree_nut']],
    [/\b(tree[- ]nuts?|almonds?|cashews?|walnuts?|pistachios?)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['tree_nut']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(nuts?)\b/i, ['peanut', 'tree_nut']],
    [/\bnuts?\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['peanut', 'tree_nut']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(dairy|milk|lactose|ghee|cheese)\b/i, ['dairy']],
    [/\b(dairy|milk|lactose)\s*(?:se\s*)?(?:allergy|allergic|-free|intolerant)\b/i, ['dairy']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(gluten|wheat)\b/i, ['gluten']],
    [/\b(gluten|wheat)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['gluten']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(soy|soya|soybean)\b/i, ['soy']],
    [/\b(soy|soya|soybean)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['soy']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(eggs?|anda)\b/i, ['egg']],
    [/\b(eggs?|anda)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['egg']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(shellfish|prawns?|shrimp|crab|lobster|squid)\b/i, ['shellfish']],
    [/\b(shellfish|prawns?|shrimp|crab|lobster|squid)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['shellfish']],
    [/\b(no|without|avoid|allergic to|allergy to|allergy|free of|bina|can'?t eat|cannot eat|don'?t eat|do not eat)\s*(?:any\s*)?(fish|machli|macchi|seafood)\b/i, ['fish']],
    [/\b(fish|machli|macchi|seafood)\s*(?:se\s*)?(?:allergy|allergic|-free)\b/i, ['fish']],
  ];

  for (const [regex, canonicals] of allergyPatterns) {
    if (regex.test(message)) {
      for (const c of canonicals) allergens.add(c);
    }
  }

  // Also catch explicit "allergic to X and Y" / "have a X allergy" / "X se allergy"
  const explicitAllergy = message.match(/\ballergic to\s+([^.!?,]+)/i);
  if (explicitAllergy) {
    const tokens = explicitAllergy[1].split(/\s*(?:,|and|or|&)\s*/i);
    for (const tok of tokens) {
      const cleanedTok = tok.trim().toLowerCase();
      if (cleanedTok === 'nut' || cleanedTok === 'nuts') {
        allergens.add('peanut');
        allergens.add('tree_nut');
        continue;
      }
      const normalized = normalizeAllergen(tok);
      if ((KNOWN_ALLERGENS as readonly string[]).includes(normalized)) {
        allergens.add(normalized);
      }
    }
  }

  let budget: number | undefined;
  const budgetMatch = lower.match(/(?:under|below|max|maximum|budget|within|less than|<=?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,5})\b/);
  if (budgetMatch) {
    const parsed = Number(budgetMatch[1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      budget = Math.round(parsed);
    }
  }

  return {
    diet,
    allergens: [...allergens].sort(),
    budget,
  };
}

/**
 * Checks whether the user's latest message is a clear, unconditional confirmation
 * (English or Hinglish) and NOT a hedged/modified confirmation like "yes but change...".
 */
export function isExplicitConfirmation(message: string): boolean {
  const cleaned = message
    .trim()
    .toLowerCase()
    .replace(/[!.,?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return false;

  // Reject conditional / modifying replies immediately
  if (
    /\b(but|except|change|instead|swap|remove|add|wait|hold on|actually|lekin|par|magar|ruko|badal|hatado|hatao|nahi|no|cancel|don't|dont|not)\b/.test(
      cleaned
    )
  ) {
    return false;
  }

  // Exact or clear positive confirmation phrases
  const confirmRegex =
    /^(?:yes|yep|yeah|yup|confirm|confirmed|go ahead|place it|place order|place the order|book it|do it|looks good|ok|okay|sure|haan|ha|han|haanji|hanji|theek hai|thik hai|kar do|kardo|order kar do|order kardo|chalega|done|proceed|approve|approved|i confirm|yes please|yes confirm|yes go ahead|yes place it|yes place the order|haan kar do|haan kardo|haan order kar do|haan order kardo|haan confirm|ok place it|okay go ahead|sure go ahead|looks good place it|yes i approve|i agree|agreed)(?:\s+(?:please|thanks|thank you|bro|genie|ji|now|bhai))?$/;

  return confirmRegex.test(cleaned);
}

/**
 * Checks whether the user explicitly acknowledges a high-value total (> ₹2,000) or budget override.
 */
export function isExplicitHighValueOrBudgetAck(message: string, expectedTotal?: number): boolean {
  if (!isExplicitConfirmation(message)) {
    const cleaned = message.trim().toLowerCase();
    // Allow explicit "yes I agree to ₹2500" or "yes confirm 2500" style
    if (
      expectedTotal &&
      /\b(yes|confirm|agree|haan|ok|okay|go ahead|approve|proceed)\b/.test(cleaned) &&
      cleaned.replace(/,/g, '').includes(String(expectedTotal)) &&
      !/\b(but|change|swap|remove|wait|nahi|no|cancel|don't|dont)\b/.test(cleaned)
    ) {
      return true;
    }
    return false;
  }
  return true;
}
