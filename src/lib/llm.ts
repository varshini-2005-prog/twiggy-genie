import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import type { LanguageModel } from 'ai';
import { TwiggyError } from './errors';

export interface LlmConfig {
  provider: 'google' | 'groq';
  modelName: string;
  model: LanguageModel;
}

export function getLlmConfig(): LlmConfig {
  const providerRaw = (process.env.LLM_PROVIDER ?? '').trim().toLowerCase();
  const hasGoogle = Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim());
  const hasGroq = Boolean(process.env.GROQ_API_KEY?.trim());

  let provider: 'google' | 'groq';
  if (providerRaw === 'groq') {
    provider = 'groq';
  } else if (providerRaw === 'google' || providerRaw === 'gemini') {
    provider = 'google';
  } else if (hasGoogle) {
    provider = 'google';
  } else if (hasGroq) {
    provider = 'groq';
  } else {
    throw new TwiggyError({
      code: 'LLM_NOT_CONFIGURED',
      message:
        'No LLM API key configured. Set GOOGLE_GENERATIVE_AI_API_KEY (Gemini) or GROQ_API_KEY (Groq) in environment variables.',
      status: 503,
      nextAction: 'Configure LLM_PROVIDER, LLM_MODEL, and the corresponding API key.',
    });
  }

  if (provider === 'google') {
    if (!hasGoogle) {
      throw new TwiggyError({
        code: 'LLM_NOT_CONFIGURED',
        message: 'LLM_PROVIDER is set to google, but GOOGLE_GENERATIVE_AI_API_KEY is missing.',
        status: 503,
      });
    }
    const modelName = process.env.LLM_MODEL?.trim() || 'gemini-3.5-flash-lite';
    const google = createGoogleGenerativeAI({
      apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY,
    });
    return { provider, modelName, model: google(modelName) };
  }

  if (!hasGroq) {
    throw new TwiggyError({
      code: 'LLM_NOT_CONFIGURED',
      message: 'LLM_PROVIDER is set to groq, but GROQ_API_KEY is missing.',
      status: 503,
    });
  }
  const modelName = process.env.LLM_MODEL?.trim() || 'llama-3.3-70b-versatile';
  const groq = createGroq({
    apiKey: process.env.GROQ_API_KEY,
  });
  return { provider, modelName, model: groq(modelName) };
}

/**
 * Rough token cost estimate in USD for eval reporting (free tiers report $0 or list-rate equivalent).
 */
export function estimateLlmCostUsd(
  provider: string,
  modelName: string,
  inputTokens: number,
  outputTokens: number
): number {
  const m = modelName.toLowerCase();
  // Reference list pricing ($ per 1M tokens) for transparent eval comparison
  let inRate = 0.1;
  let outRate = 0.4;
  if (provider === 'google' && m.includes('2.5-flash')) {
    inRate = 0.3;
    outRate = 2.5;
  } else if (provider === 'google' && m.includes('flash')) {
    inRate = 0.1;
    outRate = 0.4;
  } else if (provider === 'groq') {
    inRate = 0.59;
    outRate = 0.79;
  }
  return Number(((inputTokens * inRate + outputTokens * outRate) / 1_000_000).toFixed(6));
}
