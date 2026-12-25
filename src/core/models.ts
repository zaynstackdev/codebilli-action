/** A provider's list of models. Used when a key is saved (the website's API) and when a list is refreshed (this Worker). */
import { compatible, isCustom } from './catalog.ts';

/** [id, dollars in, dollars out per million tokens, 1 if the customer typed the price]. Null: the list gives no price. */
export type StoredModel = [id: string, input: number | null, output: number | null, own?: 1];
export type ListAsk = { url: string; headers: Record<string, string>; chat?: string };
const NATIVE: Record<string, (key: string) => ListAsk> = {
  anthropic: (key) => ({ url: "https://api.anthropic.com/v1/models?limit=1000", headers: { "x-api-key": key, "anthropic-version": "2026-10-21" } }),
  openai: (key) => ({ url: "https://api.openai.com/v1/models", headers: { authorization: `Bearer ${key}` } }),
  gemini: (key) => ({ url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000", headers: { "x-goog-api-key": key } }),
  deepseek: (key) => ({ url: "https://api.deepseek.com/models", headers: { authorization: `Bearer ${key}` } }),
  openrouter: (key) => ({ url: "https://openrouter.ai/api/v1/models", headers: { authorization: `Bearer ${key}` }, chat: "https://openrouter.ai/api/v1/chat/completions" }),
};
/** Where a provider's list is, and how to ask for it. `base` is the address of a server the customer added. */
export function listAsk(provider: string, key: string, base?: string | null): ListAsk | null {
  const at = isCustom(provider) ? base : compatible(provider)?.base;
  return at ? { url: `${at}/models`, headers: { authorization: `Bearer ${key}` }, chat: `${at}/chat/completions` } : NATIVE[provider]?.(key) ?? null;
}

const MAX_MODELS = 1500;
export const MAX_LIST_BYTES = 12_000_000;
const NOT_TEXT = /embed|rerank|whisper|(^|[/_-])(tts|stt|asr|ocr|image|video|audio|speech|voice|music|moderation|guard|realtime|transcribe|diffusion|flux|imagen|veo|sora|lyria|dall-e)([/_.-]|\d|$)/i;
type J = Record<string, any>;
/** Lists give dollars per token or per million. Nothing real costs over $1000 a million, so tiny numbers are per token. */
function perMillion(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round((n > 0 && n < 0.001 ? n * 1e6 : n) * 1e6) / 1e6;
}
function pricesOf(m: J): [number | null, number | null] {
  const p = m.pricing ?? m.price ?? m.metadata?.pricing ?? m.wafer?.pricing ?? {}, zen = m.cost?.text, z = m.pricings;
  const one = (...all: unknown[]) => { for (const v of all) { const n = perMillion(v); if (n !== null) return n; } return null; };
  const tier = (list: unknown) => Array.isArray(list) ? Math.max(...list.filter((t: J) => t?.unit === "perMTokens" && t?.currency === "USD").map((t: J) => Number(t.value))) : NaN;
  const cents = (v: unknown) => typeof v === "number" ? v / 100 : undefined;
  if (p.currency && String(p.currency).toUpperCase() !== "USD") return [null, null];
  return [
    one(zen?.input?.price, p.prompt_per_million, p.prompt?.price_per_m_decimal, p.prompt, p.input_tokens, p.input?.usd, p.input, cents(p.input_cents_per_million), tier(z?.prompt)),
    one(zen?.output?.price, p.completion_per_million, p.completion?.price_per_m_decimal, p.completion, p.output_tokens, p.output?.usd, p.output, cents(p.output_cents_per_million), tier(z?.completion)),
  ];
}
export function readModels(json: unknown): StoredModel[] {
  const j = json as J | null, list: unknown[] = Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  const out = new Map<string, StoredModel>();
  for (const x of list) {
    const m = (x ?? {}) as J, id = String(m.id ?? m.name ?? "").replace(/^models\//, "");
    if (!/^[\w.@+/:-]{2,120}$/.test(id) || NOT_TEXT.test(id)) continue;
    const makes = m.architecture?.output_modalities ?? m.output_modalities ?? m.modalities?.output;
    if (Array.isArray(makes) && !makes.includes("text")) continue;
    if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue;
    if (/embed|image|video|audio|rerank|speech|transcri/i.test(`${m.type ?? ""} ${m.model_type ?? ""}`)) continue;
    const [i, o] = pricesOf(m);
    const free = /[:/-]free$/i.test(id) || (i === 0 && o === 0); // the reviewer keeps these to public repositories
    out.set(id, free ? [id, 0, 0] : i && o ? [id, i, o] : [id, null, null]);
  }
  return [...out.values()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, MAX_MODELS);
}
/** The new list, with the prices the customer typed kept where the provider still gives none. */
export function keepTyped(fresh: StoredModel[], old: StoredModel[]): StoredModel[] {
  const typed = new Map(old.filter((m) => m[3]).map((m) => [m[0], m])), names = new Set(fresh.map((m) => m[0]));
  return [...fresh.map((m) => m[1] === null ? typed.get(m[0]) ?? m : m), ...[...typed.values()].filter((m) => !names.has(m[0]))].slice(0, MAX_MODELS);
}
