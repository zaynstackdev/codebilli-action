import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULTS, ENGINES, type EngineName, type ReviewConfig } from '../src/core/types.ts';
import { makeFinder, type Finder, type ModelAccess, type RunEngine } from '../src/core/finder.ts';
import { parseModel, priceOf, refKey, type Price } from '../src/core/pricing.ts';

const KEYS: Record<string, string> = { anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY', gemini: 'GEMINI_API_KEY', deepseek: 'DEEPSEEK_API_KEY', openrouter: 'OPENROUTER_API_KEY' };
export const access: ModelAccess = { key: (r) => process.env[KEYS[r.provider] ?? `${r.provider.toUpperCase()}_API_KEY`] ?? '', 
  // Only DeepSeek takes another address. Other tools set ANTHROPIC_BASE_URL and the like for themselves.
  baseUrl: (r) => (r.provider === 'deepseek' && process.env.DEEPSEEK_BASE_URL) || process.env.PROVIDER_BASE_URL };
export const prices = (): Record<string, Price> => process.env.EXTRA_PRICES ? JSON.parse(process.env.EXTRA_PRICES) as Record<string, Price> : {};

/** Starts engine/find.py for one review. The key goes through the child's environment, never argv. */
export const runEngine: RunEngine = (engine, job, key) => new Promise((resolve, reject) => {
  const python = join(import.meta.dirname, '../engine/.venv/bin/python');
  if (!existsSync(python)) { reject(new Error('PR-Agent is not installed. Run: uv sync --project engine')); return; }
  const env: Record<string, string> = { CODEBILLI_PROVIDER_KEY: key };
  for (const k of ['PATH', 'HOME', 'LANG', 'TMPDIR', 'SSL_CERT_FILE']) if (process.env[k]) env[k] = process.env[k]!;
  const child = spawn(python, [join(import.meta.dirname, engine === 'pr-agent' ? '../engine/find.py' : '../engine/find_ocr.py')], { env, stdio: ['pipe', 'pipe', 'ignore'], timeout: engine === 'pr-agent' ? 300_000 : 960_000 });
  const out: Buffer[] = []; child.stdout.on('data', (d: Buffer) => out.push(d));
  child.on('error', reject);
  child.on('close', () => { try { resolve(JSON.parse(Buffer.concat(out).toString())); } catch { resolve({ error: 'crashed' }); } });
  child.stdin.on('error', () => {}); child.stdin.end(JSON.stringify(job));
});

/** Names only. A value is never printed. */
function found(): string {
  const names = [...Object.values(KEYS), 'DEEPSEEK_BASE_URL', 'FINDER_ENGINE', 'FINDER_MODEL', 'VERIFIER_MODEL'];
  const set = names.filter((n) => process.env[n]), empty = names.filter((n) => process.env[n] === '');
  return `Folder: ${process.cwd()}\nSettings with a value: ${set.join(', ') || 'none'}\nSettings left empty: ${empty.join(', ') || 'none'}\nEdit .env.local in that folder and save it.`;
}

export function configure(o: { engine?: string | undefined; finder?: string | undefined; verifier?: string | undefined; passes?: string | undefined; overrides?: Partial<ReviewConfig> }): { config: ReviewConfig; finder: Finder } {
  const finder = parseModel(o.finder ?? (process.env.FINDER_MODEL || 'anthropic/claude-haiku-5-5'));
  const verifier = parseModel(o.verifier ?? (process.env.VERIFIER_MODEL || refKey(finder)));
  const engine = o.engine ?? (process.env.FINDER_ENGINE || DEFAULTS.engine);
  if (!ENGINES.includes(engine as EngineName)) throw new Error(`--engine must be one of: ${ENGINES.join(', ')}`);
  const passes = Number(o.passes ?? (process.env.FINDER_PASSES || 1));
  if (![1, 2, 3].includes(passes)) throw new Error('--passes must be 1, 2 or 3');
  const config: ReviewConfig = { ...DEFAULTS, ...o.overrides, passes, engine: engine as EngineName, finder, verifier };
  for (const m of [finder, verifier]) {
    priceOf(m, prices());
    if (!access.key(m)) throw new Error(`${KEYS[m.provider]} is not set, and ${refKey(m)} needs it.\n${found()}`);
  }
  return { config, finder: makeFinder(config, access, runEngine) };
}
