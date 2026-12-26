import { COMPATIBLE, isPlain } from '../core/catalog.ts';
import type { ModelRef, ProviderName, Usage } from '../core/types.ts';

/**
 * One JSON call to each provider over plain fetch. No SDK: the code has to run in a Worker, treat all
 * providers the same way, and keep the path a key travels short enough to read in one sitting.
 */
export interface JsonRequest {
  ref: ModelRef; key: string; system: string; user: string;
  schemaName: string; schema: Record<string, unknown>;
  maxOutputTokens: number; effort: 'low' | 'medium' | 'high'; timeoutMs?: number;
  /** False: answer straight away. Only OpenRouter listens to it. */
  thinking?: boolean;
}
export interface JsonResponse { value: unknown; usage: Usage }

/** `billed` tells the budget what to do. The message never holds response text: it can echo source. */
export class ProviderError extends Error {
  readonly code: string; readonly billed: 'no' | 'unknown' | Usage; readonly retry: boolean; readonly waitMs: number;
  constructor(code: string, billed: 'no' | 'unknown' | Usage, retry = false, waitMs = 0) {
    super(code); this.name = 'ProviderError'; this.code = code; this.billed = billed; this.retry = retry; this.waitMs = waitMs;
  }
}

export const DEFAULT_BASE: Record<ProviderName, string> = {
  anthropic: 'https://api.anthropic.com', openai: 'https://api.openai.com',
  gemini: 'https://generativelanguage.googleapis.com', deepseek: 'https://api.deepseek.com', openrouter: 'https://openrouter.ai/api',
  ...Object.fromEntries(COMPATIBLE.map((c) => [c.id, c.base])),
};
const n = (v: unknown): number => typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;
type J = Record<string, any>;
interface Shape { url: string; headers: Record<string, string>; body: J; read(r: J): { text: string; usage: Usage; stop: string | null } }

function shape(q: JsonRequest, base: string, plain = false): Shape {
  const m = q.ref.model;
  switch (q.ref.provider) {
    case 'anthropic': return {
      url: `${base}/v1/messages`, headers: { 'x-api-key': q.key, 'anthropic-version': '2026-10-21' },
      body: { model: m, max_tokens: q.maxOutputTokens, system: q.system, messages: [{ role: 'user', content: q.user }],
        thinking: { type: 'adaptive' }, output_config: { effort: q.effort, format: { type: 'json_schema', schema: q.schema } } },
      read: (r) => ({
        text: (r.content ?? []).filter((b: J) => b.type === 'text').map((b: J) => b.text).join(''),
        usage: { input: n(r.usage?.input_tokens), cachedInput: n(r.usage?.cache_read_input_tokens), cacheWrite: n(r.usage?.cache_creation_input_tokens), output: n(r.usage?.output_tokens) },
        stop: r.stop_reason === 'end_turn' ? null : String(r.stop_reason),
      }),
    };
    case 'openai': return {
      url: `${base}/v1/responses`, headers: { authorization: `Bearer ${q.key}` },
      // store:false keeps the response out of OpenAI's 30-day application state.
      body: { model: m, store: false, instructions: q.system, input: q.user, max_output_tokens: q.maxOutputTokens, reasoning: { effort: q.effort },
        text: { format: { type: 'json_schema', name: q.schemaName, schema: q.schema, strict: true } } },
      read: (r) => {
        const parts = (r.output ?? []).filter((o: J) => o.type === 'message').flatMap((o: J) => o.content ?? []);
        const cached = n(r.usage?.input_tokens_details?.cached_tokens), write = n(r.usage?.input_tokens_details?.cache_write_tokens);
        return {
          text: parts.filter((p: J) => p.type === 'output_text').map((p: J) => p.text).join(''),
          usage: { input: Math.max(0, n(r.usage?.input_tokens) - cached - write), cachedInput: cached, cacheWrite: write, output: n(r.usage?.output_tokens) },
          stop: parts.some((p: J) => p.type === 'refusal') ? 'refusal' : r.status === 'completed' ? null : String(r.incomplete_details?.reason ?? r.status),
        };
      },
    };
    case 'gemini': return {
      // generateContent keeps no server-side conversation. The newer Interactions API stores by default.
      url: `${base}/v1beta/models/${encodeURIComponent(m)}:generateContent`, headers: { 'x-goog-api-key': q.key },
      body: { systemInstruction: { parts: [{ text: q.system }] }, contents: [{ role: 'user', parts: [{ text: q.user }] }],
        generationConfig: { maxOutputTokens: q.maxOutputTokens, responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: q.schema } } } },
      read: (r) => {
        const c = r.candidates?.[0], cached = n(r.usageMetadata?.cachedContentTokenCount);
        return {
          text: (c?.content?.parts ?? []).filter((p: J) => !p.thought).map((p: J) => p.text ?? '').join(''),
          usage: { input: Math.max(0, n(r.usageMetadata?.promptTokenCount) - cached), cachedInput: cached, cacheWrite: 0, output: n(r.usageMetadata?.candidatesTokenCount) + n(r.usageMetadata?.thoughtsTokenCount) },
          stop: c?.finishReason === 'STOP' ? null : String(c?.finishReason ?? r.promptFeedback?.blockReason ?? 'empty'),
        };
      },
    };
    case 'deepseek': case 'openrouter': {
      const ds = q.ref.provider === 'deepseek';
      return {
        url: ds ? `${base}/chat/completions` : `${base}/v1/chat/completions`, headers: { authorization: `Bearer ${q.key}` },
        body: { model: m, max_tokens: q.maxOutputTokens,
          // DeepSeek documents only json_object, so the schema goes into the prompt and we validate it.
          messages: [{ role: 'system', content: ds ? `${q.system}\n\nAnswer with one json object that follows this JSON Schema:\n${JSON.stringify(q.schema)}` : q.system }, { role: 'user', content: q.user }],
          ...(ds ? { response_format: { type: 'json_object' }, reasoning_effort: q.effort }
            : { response_format: { type: 'json_schema', json_schema: { name: q.schemaName, strict: true, schema: q.schema } }, reasoning: q.thinking === false ? { enabled: false } : { effort: q.effort },
              provider: { data_collection: 'deny', zdr: true, require_parameters: true } }) },
        read: (r) => {
          const c = r.choices?.[0], cached = n(r.usage?.prompt_tokens_details?.cached_tokens ?? r.usage?.prompt_cache_hit_tokens);
          return {
            text: c?.message?.content ?? '',
            usage: { input: Math.max(0, n(r.usage?.prompt_tokens) - cached), cachedInput: cached, cacheWrite: 0, output: n(r.usage?.completion_tokens) },
            stop: c?.finish_reason === 'stop' ? null : String(c?.finish_reason ?? 'empty'),
          };
        },
      };
    }
    default: return {
      // Any other company, in the OpenAI chat format. Only what they all accept: no strict schema, no effort setting.
      url: `${base}/chat/completions`, headers: { authorization: `Bearer ${q.key}` },
      body: { model: m, max_tokens: q.maxOutputTokens, ...(plain ? {} : { response_format: { type: 'json_object' } }),
        messages: [{ role: 'system', content: `${q.system}\n\nAnswer with one json object that follows this JSON Schema:\n${JSON.stringify(q.schema)}` }, { role: 'user', content: q.user }] },
      read: (r) => {
        const c = r.choices?.[0], cached = n(r.usage?.prompt_tokens_details?.cached_tokens);
        return {
          text: String(c?.message?.content ?? '').replace(/^\s*<think>[\s\S]*?<\/think>/, ''),
          usage: { input: Math.max(0, n(r.usage?.prompt_tokens) - cached), cachedInput: cached, cacheWrite: 0, output: n(r.usage?.completion_tokens) },
          stop: c?.finish_reason === 'stop' ? null : String(c?.finish_reason ?? 'empty'),
        };
      },
    };
  }
}

/** A body, but never more of it than we can hold: a customer's own server could send without end. */
export async function textUpTo(res: Response, max: number): Promise<string> {
  const parts: Uint8Array[] = []; let size = 0;
  if (res.body) for await (const p of res.body as unknown as AsyncIterable<Uint8Array>) { size += p.byteLength; if (size > max) throw new Error('too long'); parts.push(p); }
  const all = new Uint8Array(size); let at = 0; for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return new TextDecoder().decode(all);
}
export function checkBase(url: string): string {
  const u = new URL(url);
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1', 'host.docker.internal'].includes(u.hostname)) throw new Error('Provider URL must be https');
  return url.replace(/\/+$/, '');
}

export async function callJson(q: JsonRequest, baseUrl?: string, doFetch: typeof fetch = fetch): Promise<JsonResponse> {
  if (!q.key) throw new ProviderError('missing_key', 'no');
  const base = checkBase(baseUrl || DEFAULT_BASE[q.ref.provider] || '');
  let s = shape(q, base), res: Response, data: J;
  const send = () => doFetch(s.url, { method: 'POST', headers: { 'content-type': 'application/json', ...s.headers }, body: JSON.stringify(s.body), signal: AbortSignal.timeout(q.timeoutMs ?? 240_000), redirect: 'manual' });
  try {
    res = await send();
    // Some models refuse JSON mode. A refusal is free, so ask once more without it.
    if (res.status === 400 && isPlain(q.ref.provider)) { await res.body?.cancel(); s = shape(q, base, true); res = await send(); }
  } catch { throw new ProviderError('network_or_timeout', 'unknown', true); }
  if (!res.ok) {
    // Some say "no credit" with a 400 or 403. Look for that only: the text itself can echo source, so it goes nowhere.
    const broke = (res.status === 400 || res.status === 403) && /credit|quota|billing|insufficient.{0,20}(balance|funds)|usage limit/i.test((await textUpTo(res, 100_000).catch(() => '')).slice(0, 4000));
    if (broke) throw new ProviderError('http_402', 'no');
    await res.body?.cancel().catch(() => undefined);
    const wait = Math.min(30_000, n(Number(res.headers.get('retry-after'))) * 1000);
    if (res.status === 429 || res.status === 529) throw new ProviderError(`http_${res.status}`, 'no', true, wait);
    if (res.status >= 500) throw new ProviderError(`http_${res.status}`, 'unknown', true, wait);
    throw new ProviderError(`http_${res.status}`, 'no');
  }
  try { data = JSON.parse(await textUpTo(res, 8_000_000)) as J; } catch { throw new ProviderError('bad_response', 'unknown', true); }
  const { text, usage, stop } = s.read(data);
  // A success without token counts still cost money.
  const billed = usage.input + usage.cachedInput + usage.cacheWrite + usage.output > 0 ? usage : 'unknown';
  if (stop) throw new ProviderError(`stopped_${stop.replace(/\W/g, '').slice(0, 40)}`, billed, stop === 'schema_enforcement_failed');
  try { return { value: JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')), usage: billed === 'unknown' ? (() => { throw 0; })() : billed }; }
  catch { throw new ProviderError(billed === 'unknown' ? 'no_usage' : 'bad_json', billed, billed !== 'unknown'); }
}
