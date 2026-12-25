import { describe, expect, it } from 'vitest';
import { parseDiff, toNumbered, toUnified } from '../../src/core/diff.ts';
import { skipReason } from '../../src/core/filter.ts';
import { redact } from '../../src/core/redact.ts';
import { safeMarkdown } from '../../src/core/text.ts';
import { anchor, quoteExists } from '../../src/core/gate.ts';
import { changedSymbols, contextFor, definedName, enclosing } from '../../src/core/context.ts';
import { chunk } from '../../src/core/engine.ts';
import { costOf, parseModel, priceOf, refuseFree, worstCost } from '../../src/core/pricing.ts';
import { MemoryBudget } from '../../src/core/budget.ts';
import { loadRules, parseRepoConfig, rulePaths } from '../../src/core/rules.ts';
import type { Candidate } from '../../src/core/types.ts';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,6 +1,6 @@ export function avg
 export function avg(t: number, n: number) {
-  if (n === 0) return 0;
-  return t / n;
+  const r = t / n;
+  return r;
 }
 // end
 // file
diff --git a/old.sql b/old.sql
deleted file mode 100644
--- a/old.sql
+++ /dev/null
@@ -1,2 +0,0 @@
--- a comment that looks like a header
-SELECT 1;
diff --git a/x y.ts b/z.ts
similarity index 100%
rename from x y.ts
rename to z.ts
`;
const claim = (c: Partial<Candidate>): Candidate => ({ path: 'src/a.ts', line: 2, endLine: 2, title: 't', body: 'b', quote: '', ...c });

describe('diff', () => {
  const files = parseDiff(DIFF);
  it('reads files, line numbers, deletions that look like headers, and renames', () => {
    expect(files.map((f) => [f.path, f.status])).toEqual([['src/a.ts', 'modified'], ['old.sql', 'deleted'], ['z.ts', 'renamed']]);
    expect(files[0]!.hunks[0]!.lines.filter((l) => l.kind === '+').map((l) => l.new)).toEqual([2, 3]);
    expect(files[0]!.hunks[0]!.lines.filter((l) => l.kind === '-').map((l) => l.old)).toEqual([2, 3]);
    expect(files[1]!.hunks[0]!.lines[0]).toEqual({ kind: '-', text: '-- a comment that looks like a header', old: 1 });
    expect(files[2]!.oldPath).toBe('x y.ts');
  });
  it('writes back a diff that reads the same', () => {
    const again = parseDiff(files.slice(0, 2).map((f) => toUnified(f)).join(''));
    expect(again.map((f) => f.hunks)).toEqual(files.slice(0, 2).map((f) => f.hunks));
    expect(toNumbered(files[0]!)).toContain('2 + ');
  });
  it('decodes quoted paths', () => {
    expect(parseDiff('--- "a/caf\\303\\251.ts"\n+++ "b/caf\\303\\251.ts"\n@@ -1 +1 @@\n-a\n+b\n')[0]!.path).toBe('café.ts');
  });
  it('splits a large diff into parts that keep their line numbers', () => {
    const body = Array.from({ length: 900 }, (_, i) => `+const value${i} = ${i};`).join('\n');
    const parts = chunk(parseDiff(`--- /dev/null\n+++ b/big.ts\n@@ -0,0 +1,900 @@\n${body}\n`), 2000);
    expect(parts.length).toBeGreaterThan(3);
    const lines = parts.flat().flatMap((p) => p.hunks).flatMap((h) => { expect(h.newStart).toBe(h.lines[0]!.new); return h.lines; });
    expect(lines.map((l) => l.new)).toEqual(Array.from({ length: 900 }, (_, i) => i + 1));
  });
});

describe('what never leaves', () => {
  it('skips lock, generated and secret files', () => {
    for (const p of ['package-lock.json', 'a/Cargo.lock', 'dist/x.js', 'App.xcodeproj/project.pbxproj', 'logo.png']) expect(skipReason(p), p).toBeTruthy();
    for (const p of ['.env', '.env.local', 'x/.secrets/key.json', 'AuthKey.p8', '.dev.vars']) expect(skipReason(p), p).toBe('secret file');
    expect(skipReason('src/a.ts')).toBeNull();
    expect(skipReason('src/gen/a.ts', ['**/gen/**'])).toBe('ignored by config');
  });
  it('removes credentials and keeps the line count', () => {
    const pem = ['-----BEGIN RSA PRIVATE KEY-----', 'abc', 'def', '-----END RSA PRIVATE KEY-----'].join('\n');
    const text = `a\n${pem}\nconst k = "${'sk-ant-' + 'a1B2'.repeat(8)}";\nAPI_TOKEN: "${'Zx9'.repeat(9)}"\npostgres://me:hunter2hunter@db/x\nend`;
    const r = redact(text);
    expect(r.text.split('\n').length).toBe(text.split('\n').length);
    for (const s of ['abc', 'a1B2a1B2', 'Zx9Zx9', 'hunter2']) expect(r.text).not.toContain(s);
    expect(r.found).toContain('private-key');
    expect(redact('const tokenCount = countTokens("hello world from here");').found).toEqual([]);
  });
  it('defuses model text before it becomes a comment', () => {
    const out = safeMarkdown('Hi @someone <img src=x> ![p](https://evil.example/?q=1) see #12 <!-- codebilli:review=x --> `a<b`');
    expect(out).not.toMatch(/@someone|<img|<!--|\]\(https:\/\/|#12/);
    expect(out).toContain('`a<b`');
    expect(safeMarkdown('one ` tick <b>')).not.toContain('<b>');
  });
});

describe('gate', () => {
  const files = parseDiff(DIFF);
  it('ties a claim to a changed line', () => {
    expect(anchor(claim({ line: 2 }), files)).toMatchObject({ line: 2, side: 'RIGHT' });
    expect(anchor(claim({ line: 40, quote: 'const r = t / n;' }), files)).toMatchObject({ line: 2, side: 'RIGHT' });
    expect(anchor(claim({ line: 99, quote: 'if (n === 0) return 0;' }), files)).toMatchObject({ line: 2, side: 'LEFT' });
    expect(anchor(claim({ line: 1, endLine: 1 }), files)).toMatchObject({ side: 'LEFT' });
  });
  it('drops claims about other files, other lines and invented code', () => {
    expect(anchor(claim({ path: 'src/b.ts' }), files)).toBe('file_not_in_diff');
    expect(anchor(claim({ line: 900, quote: 'made up line' }), files)).toBe('not_on_a_changed_line');
    expect(anchor(claim({ body: ' ' }), files)).toBe('empty_claim');
  });
  it('checks quotes', () => {
    expect(quoteExists('return   t / n;', 'x\n  return t / n;\n')).toBe(true);
    expect(quoteExists('return n / t;', 'return t / n;')).toBe(false);
    expect(quoteExists('}', '}')).toBe(false);
  });
});

describe('context', () => {
  it('finds names in several languages', () => {
    expect(['export async function load(a: X) {', '    private func render(_ s: State) {', 'pub fn transfer(&self) {', 'def pages(items):', '  suspend fun go() {', 'func _ready():', '  handle(req: X): Y {'].map(definedName))
      .toEqual(['load', 'render', 'transfer', 'pages', 'go', '_ready', 'handle']);
    expect(definedName('  if (a) {')).toBeNull();
  });
  it('finds the block around a line in braces and in indentation', () => {
    const ts = 'const a = 1;\nfunction f() {\n  if (a) {\n    g();\n  }\n}\nconst b = 2;'.split('\n');
    expect(enclosing(ts, 4)).toEqual({ start: 2, end: 6 });
    expect(enclosing('def f():\n    x = 1\n    return x\n\ndef g():\n    pass'.split('\n'), 2).end).toBeLessThanOrEqual(4);
  });
  it('brings in the caller the diff does not show', () => {
    const diff = parseDiff('--- a/src/cache.ts\n+++ b/src/cache.ts\n@@ -1,3 +1,3 @@\n-export function put(key: string, ttlSeconds: number) {\n+export function put(key: string, ttl: number) {\n   store(key);\n }\n');
    const files = new Map([['src/cache.ts', 'export function put(key: string, ttl: number) {\n  store(key);\n}\n'], ['src/session.ts', "import { put } from './cache';\nput('a', 86400);\n"], ['other.py', 'put(1)\n']]);
    expect(changedSymbols(diff[0]!.hunks)[0]).toBe('put');
    const c = contextFor(files, [{ file: diff[0]!, hunks: diff[0]!.hunks }], 4000);
    expect(c.text).toContain('src/session.ts'); expect(c.text).toContain('86400'); expect(c.text).not.toContain('other.py');
    expect(contextFor(files, [{ file: diff[0]!, hunks: diff[0]!.hunks }], 0).text).toBe('');
  });
});

it('follows a setting name into other files and languages', () => {
  const diff = parseDiff("--- a/next.config.ts\n+++ b/next.config.ts\n@@ -1 +1 @@\n-export default { env: { SITE_OPEN: process.env.SITE_OPEN } };\n+export default {};\n");
  const files = new Map([['next.config.ts', 'export default {};\n'], ['app/robots.ts', "export const open = process.env.SITE_OPEN === '1';\n"], ['deploy.sh', '# the Worker has no such variable\nSITE_OPEN=1 npm run build\n']]);
  const text = contextFor(files, [{ file: diff[0]!, hunks: diff[0]!.hunks }], 4000).text;
  expect(text).toContain('app/robots.ts'); expect(text).toContain('deploy.sh');
});

describe('money', () => {
  it('prices usage, long prompts and unknown models', () => {
    const haiku = priceOf(parseModel('anthropic/claude-haiku-5-5'));
    expect(costOf(haiku, { input: 10_000, cachedInput: 0, cacheWrite: 0, output: 1000 })).toBe(1500);
    expect(costOf(haiku, { input: 200_000, cachedInput: 0, cacheWrite: 0, output: 1000 })).toBe(102_500);
    expect(worstCost(haiku, 10_000, 1000)).toBeGreaterThan(1500);
    expect(() => priceOf(parseModel('openai/gpt-99'))).toThrow(/No price/);
    expect(() => parseModel('nobody/x')).toThrow();
    expect(() => refuseFree(parseModel('deepseek/deepseek-v4.1-flash:free'))).toThrow(/test cases only/);
    expect(() => refuseFree(parseModel('deepseek/deepseek-v4.1-flash'))).not.toThrow();
  });
  it('never lets parallel calls pass the cap, and keeps uncertain calls as spent', async () => {
    const b = new MemoryBudget(100), ids = await Promise.all(Array.from({ length: 10 }, () => b.reserve(30)));
    expect(ids.filter((i) => i !== null)).toHaveLength(3);
    await b.settle(ids[0]!, 5); await b.uncertain(ids[1]!); await b.settle(ids[2]!, 0); await b.settle(ids[2]!, 50);
    expect(b.spent).toBe(35);
    expect(await b.reserve(66)).toBeNull(); expect(await b.reserve(65)).not.toBeNull();
  });
});

describe('rules', () => {
  it('reads config defensively', () => {
    expect(parseRepoConfig('{bad').error).toBe(true);
    expect(parseRepoConfig('{"enabled":false,"maxComments":99,"ignore":[1,"a/**"]}').config).toMatchObject({ enabled: false, maxComments: 10, ignore: ['a/**'] });
  });
  it('takes the root and nearest CLAUDE.md files', async () => {
    expect(rulePaths(['apps/api/a.ts', 'apps/api/b.ts'])).toContain('apps/api/CLAUDE.md');
    expect(await loadRules(['a.ts'], async (p) => p === 'CLAUDE.md' ? 'Use tabs' : null, ['No any'])).toContain('Use tabs');
  });
});

describe('open code review input', () => {
  it('finds out why the engine failed, so a refused key is not counted as spending', async () => {
    const { openCodeReviewFinder } = await import('../../src/core/finder.ts'), { DEFAULTS } = await import('../../src/core/types.ts'), { serve, llmReply } = await import('../fakes.ts');
    const ref = parseModel('anthropic/claude-haiku-5-5'), input = { parts: [], title: '', description: '', rules: '', context: '', nonce: 'x', focus: '', files: new Map<string, string>() };
    for (const [status, code, billed] of [[401, 'engine_http_401', 'no'], [402, 'engine_http_402', 'no'], [200, 'engine_ocr_failed', 'unknown']] as const) {
      const fake = await serve((s) => status === 200 ? llmReply(s, '{"ok":true}') : { status, json: {} });
      const finder = openCodeReviewFinder({ ...DEFAULTS, engine: 'open-code-review', finder: ref, verifier: ref }, { key: () => 'k', baseUrl: () => fake.url }, async () => ({ error: 'ocr_failed', findings: [], usage: { input: 0 } }));
      await expect(finder.find(input)).rejects.toMatchObject({ code, billed }); await fake.close();
    }
  });
  it('rebuilds the file as it was before the change', async () => {
    const { before } = await import('../../src/core/finder.ts');
    const old = Array.from({ length: 30 }, (_, i) => `line ${i}`), now = [...old]; now.splice(20, 2); now[3] = 'changed'; now.splice(10, 0, 'new a', 'new b');
    const { execFileSync } = await import('node:child_process'), fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codebilli-before-'));
    fs.writeFileSync(path.join(dir, 'a'), old.join('\n') + '\n'); fs.writeFileSync(path.join(dir, 'b'), now.join('\n') + '\n');
    for (const context of [0, 3]) {
      let diff = ''; try { execFileSync('git', ['diff', '--no-index', `-U${context}`, 'a', 'b'], { cwd: dir }); } catch (e) { diff = String((e as { stdout: Buffer }).stdout); }
      expect(before(parseDiff(diff)[0]!, now.join('\n') + '\n'), `context ${context}`).toBe(old.join('\n') + '\n');
    }
    fs.rmSync(dir, { recursive: true });
  });
});
