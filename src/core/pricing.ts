import { isProvider } from './catalog.ts';
import type { ModelRef, Usage } from './types.ts';

/** USD per million tokens, read on the providers' own pages on 2026-12-23. */
export interface Price { input: number; cached: number; write: number; output: number; longOver?: number; longInput?: number; longOutput?: number }
export const PRICES: Record<string, Price> = {
  'anthropic/claude-haiku-5-5': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5, longOver: 100_000, longInput: 5, longOutput: 5 },
  'anthropic/claude-sonnet-5-6': { input: 2, cached: 0.1, write: 2.5, output: 10 },
  'anthropic/claude-opus-5-6': { input: 4, cached: 0.2, write: 5, output: 20 },
  'openai/gpt-6-luna': { input: 0.1, cached: 0.01, write: 0.125, output: 0.5, longOver: 272_000, longInput: 2, longOutput: 1.5 },
  'openai/gpt-6.1-terra': { input: 1, cached: 0.05, write: 1.25, output: 5, longOver: 272_000, longInput: 2, longOutput: 1.5 },
  'openai/gpt-6.2-sol': { input: 2, cached: 0.1, write: 2.5, output: 10, longOver: 272_000, longInput: 2, longOutput: 1.5 },
  'gemini/gemini-3.5-flash-lite': { input: 0.3, cached: 0.03, write: 0.3, output: 2.5 },
  'gemini/gemini-4-hydrogen': { input: 1.5, cached: 0.075, write: 1.875, output: 7.5 },
  // DeepSeek doubles its price at peak hours. Always count the peak price.
  'deepseek/deepseek-flash': { input: 0.3, cached: 0.006, write: 0.3, output: 1.2 },
  // The same model through tokenharbor.ai (DEEPSEEK_BASE_URL). Peak price there on 2026-12-23.
  'deepseek/deepseek-v4.1-flash': { input: 0.3, cached: 0.0015, write: 0.3, output: 1.2 },
  'deepseek/deepseek-v4.1-flash:free': { input: 0, cached: 0, write: 0, output: 0 },
  'tokenharbor/deepseek-v4.1-flash': { input: 0.3, cached: 0.0015, write: 0.3, output: 1.2 },
  'tokenharbor/deepseek-v4.1-flash:free': { input: 0, cached: 0, write: 0, output: 0 },
  'deepseek/deepseek-v4-pro': { input: 1.32, cached: 0.044, write: 1.32, output: 3.96 },
};
export const refKey = (m: ModelRef): string => `${m.provider}/${m.model}`;
export function parseModel(text: string): ModelRef {
  const at = text.indexOf('/'), provider = text.slice(0, at), model = text.slice(at + 1);
  if (!isProvider(provider) || !/^[\w.@+/:-]{2,120}$/.test(model))
    throw new Error('Model must look like anthropic/claude-haiku-5-5');
  return { provider, model };
}
/** Free routes may log prompts, let staff read them and train on them. */
export function refuseFree(ref: ModelRef): void {
  if (/[:/-]free$/i.test(ref.model)) throw new Error(`${refKey(ref)} is a free route: prompts can be kept, read and trained on. It is allowed for test cases only.`);
}
/** Free by name or by price. Its prompts may be kept and trained on, so it may only see code that is public anyway. */
export const isFree = (ref: ModelRef, price?: Price): boolean => /[:/-]free$/i.test(ref.model) || (!!price && price.input === 0 && price.output === 0);
/** Without a price the spend cap cannot work, so an unknown model is refused. */
export function priceOf(ref: ModelRef, extra: Record<string, Price> = {}): Price {
  const p = extra[refKey(ref)] ?? PRICES[refKey(ref)];
  if (!p) throw new Error(`No price known for ${refKey(ref)}. Add it to EXTRA_PRICES.`);
  if (![p.input, p.cached, p.write, p.output].every((n) => typeof n === 'number' && n >= 0)) throw new Error('Bad price entry');
  return p;
}
/** What a customer's own list says a model costs. Its cache discount isn't known, so cached text counts in full. */
export const listed = (input: number, output: number): Price => ({ input, cached: input, write: input, output });
/** Micro-dollars: tokens times USD per million. */
export function costOf(price: Price, u: Usage): number {
  const total = u.input + u.cachedInput + u.cacheWrite;
  const long = price.longOver !== undefined && total > price.longOver;
  const i = long ? price.longInput ?? 1 : 1, o = long ? price.longOutput ?? 1 : 1;
  return Math.ceil((u.input * price.input + u.cachedInput * price.cached + u.cacheWrite * price.write) * i + u.output * price.output * o);
}
export const worstCost = (price: Price, inputTokens: number, outputTokens: number): number =>
  costOf({ ...price, input: Math.max(price.input, price.write) }, { input: inputTokens, cachedInput: 0, cacheWrite: 0, output: outputTokens });
