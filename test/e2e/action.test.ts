import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { codeAnswer, llmReply, prAgentYaml, promptOf, serve, type Fake, type Seen } from '../fakes.ts';

/** The GitHub Action as a real process, with the real PR-Agent engine and stand-ins for GitHub and the model provider. */
const ROOT = join(import.meta.dirname, '../..'), KEY = 'fake-provider-key-123', SHA = 'a'.repeat(40);
const DIFF = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,3 +1,3 @@\n export function avg(t: number, n: number) {\n-  return n ? t / n : 0;\n+  return t / n; // PRIVATE_SOURCE_LINE\n }\n';
const FILES = { 'src/a.ts': 'export function avg(t: number, n: number) {\n  return t / n; // PRIVATE_SOURCE_LINE\n}\n', 'src/report.ts': "import { avg } from './a';\nexport const report = (rows: number[]) => avg(sum(rows), rows.length);\n" };
const bot = { login: 'github-actions[bot]', type: 'Bot' };
let gh: Fake, llm: Fake, dir: string, reviews: any[], comments: any[], issue: any[], head: string, refuseKey: boolean, isPrivate: boolean;

function github(s: Seen) {
  if (s.headers.authorization !== 'Bearer action-token') return { status: 401 };
  if (s.path === '/graphql' && s.body.query.includes('viewer')) return { json: { data: { viewer: { login: 'github-actions[bot]' } } } };
  const code = codeAnswer(s, FILES); if (code) return code;
  if (s.path.includes('/contents/CLAUDE.md')) return { text: 'RULE_FROM_BASE' };
  if (s.path.includes('/contents/')) return { status: 404 };
  if (/issues\/comments\/\d+$/.test(s.path)) { issue[0].body = s.body.body; return { json: {} }; }
  if (/\/pulls\/5$/.test(s.path)) return s.headers.accept!.includes('diff') ? { text: DIFF } : { json: { number: 5, title: 'Simplify', body: '', draft: false, state: 'open', user: { login: 'dev', type: 'User' }, head: { sha: head, repo: { id: 1 } }, base: { sha: 'b'.repeat(40), ref: 'main', repo: { id: 1, private: isPrivate } } } };
  if (s.path.includes('/reviews')) { if (s.method === 'POST') { reviews.push({ id: 1, user: bot, ...s.body }); comments.push(...s.body.comments.map((c: any) => ({ ...c, user: bot }))); return { json: {} }; } return { json: reviews }; }
  if (s.path.includes('/pulls/5/comments')) return { json: comments };
  if (s.method === 'POST') { issue.push({ id: 9, user: bot, body: s.body.body }); return { status: 201, json: {} }; }
  return { json: issue };
}
const model = (s: Seen) => s.path === '/models' ? { json: { data: [{ id: 'some/model:free', pricing: { prompt: '0', completion: '0' } }, { id: 'some/model', pricing: { prompt: '0.0000003', completion: '0.0000012' } }] } } : refuseKey ? { status: 401, json: { error: { type: 'authentication_error', message: 'invalid x-api-key' } } }
  : promptOf(s).includes('You check one claim') ? llmReply(s, JSON.stringify({ verdict: 'confirmed', severity: 'high', title: 'avg returns NaN for an empty list', codePath: 'report() calls avg()', failure: 'report([]) shows NaN instead of 0.', evidence: { path: 'src/report.ts', quote: 'avg(sum(rows), rows.length)' } }))
  : promptOf(s).includes('Report at most') ? llmReply(s, JSON.stringify({ findings: [{ path: 'src/a.ts', line: 2, title: 'Division by zero', failure: 'n can be 0', codePath: 'report()', quote: 'return t / n; // PRIVATE_SOURCE_LINE' }] }))
  : llmReply(s, prAgentYaml([{ file: 'src/a.ts', header: 'Possible bug', content: 'Division by zero when n is 0.', line: 2, code: 'return t / n; // PRIVATE_SOURCE_LINE' }]));

async function run(over: Record<string, string> = {}, change: (e: any) => void = () => {}) {
  const event = { pull_request: { number: 5, draft: false, head: { sha: SHA, repo: { id: 1 } }, base: { repo: { id: 1 } } }, repository: { name: 'r', owner: { login: 'me' } } };
  change(event); await writeFile(join(dir, 'event.json'), JSON.stringify(event)); await writeFile(join(dir, 'out'), ''); await writeFile(join(dir, 'summary'), '');
  const env = { PATH: process.env.PATH!, HOME: process.env.HOME!, GITHUB_EVENT_NAME: 'pull_request', GITHUB_EVENT_PATH: join(dir, 'event.json'), GITHUB_OUTPUT: join(dir, 'out'), GITHUB_STEP_SUMMARY: join(dir, 'summary'), GITHUB_API_URL: gh.url, PROVIDER_BASE_URL: llm.url, CODEBILLI_GITHUB_TOKEN: 'action-token', CODEBILLI_KEY: KEY, CODEBILLI_REVIEW: 'basic', ...over };
  const child = spawn(process.execPath, [join(ROOT, 'action/main.ts')], { env }); let log = '';
  for (const s of [child.stdout, child.stderr]) s.on('data', (d: Buffer) => { log += d.toString(); });
  const code = await new Promise((r) => child.on('close', r));
  expect(log, 'the log shows no key and no code').not.toMatch(/fake-provider-key|PRIVATE_SOURCE_LINE|action-token/);
  return { log, code, out: await readFile(join(dir, 'out'), 'utf8') };
}
beforeAll(async () => { [gh, llm] = await Promise.all([serve(github), serve(model)]); dir = await mkdtemp(join(tmpdir(), 'codebilli-action-')); });
beforeEach(() => { reviews = []; comments = []; issue = []; head = SHA; refuseKey = false; isPrivate = true; gh.seen.length = 0; llm.seen.length = 0; });
afterAll(async () => { await Promise.all([gh?.close(), llm?.close()]); await rm(dir, { recursive: true, force: true }); });

it('posts one confirmed problem on its line, once per commit', async () => {
  const first = await run();
  expect(first.code, first.log).toBe(0);
  expect(first.out).toMatch(/^problems=1\ncost-usd=0\.\d{4}\n$/);
  expect(comments).toMatchObject([{ path: 'src/a.ts', line: 2 }]);
  expect(comments[0].body).toContain('avg returns NaN');
  expect(issue).toHaveLength(1);
  expect(JSON.stringify(llm.seen)).toContain('RULE_FROM_BASE');
  expect((await run()).log).toContain('reviewed before');
  expect(reviews).toHaveLength(1);
});
it('works with the PR-Agent engine', async () => {
  const r = await run({ CODEBILLI_REVIEW: 'fast' });
  expect(r.code, r.log).toBe(0);
  expect(issue[0].body).toContain('PR-Agent on anthropic/claude-haiku-5-5');
  expect(comments).toHaveLength(1);
}, 60_000);
it('PR-Agent on OpenRouter only ever asks companies that neither keep nor train on code', async () => {
  const r = await run({ CODEBILLI_REVIEW: 'fast', CODEBILLI_MODEL: 'openrouter/some/model', CODEBILLI_PRICE: '0.3/1.2' });
  expect(r.code, r.log).toBe(0); expect(comments, r.log).toHaveLength(1); expect(issue[0].body).toContain('PR-Agent');
  const asked = llm.seen.filter((s) => s.path.endsWith('/chat/completions'));
  expect(asked.some((s) => !promptOf(s).includes('You check one claim') && !promptOf(s).includes('Report at most'))).toBe(true);
  for (const s of asked) expect(s.body.provider).toMatchObject({ data_collection: 'deny', zdr: true });
}, 60_000);
it('DeepSeek on OpenRouter finds without thinking and checks with it', async () => {
  const r = await run({ CODEBILLI_REVIEW: 'fast', CODEBILLI_MODEL: 'openrouter/deepseek/deepseek-v4.1-flash', CODEBILLI_PRICE: '0.3/1.2' });
  expect(r.code, r.log).toBe(0); expect(comments, r.log).toHaveLength(1);
  const asked = llm.seen.filter((s) => s.path.endsWith('/chat/completions')), check = asked.filter((s) => promptOf(s).includes('You check one claim'));
  expect(check.length).toBeGreaterThan(0); expect(asked.length - check.length).toBe(1); // PR-Agent
  for (const s of asked) { expect(s.body.reasoning).toEqual(check.includes(s) ? { effort: 'medium' } : { enabled: false }); expect(s.body.reasoning_effort).toBeUndefined(); }
}, 60_000);
it('a new commit edits the summary and does not repeat a known problem', async () => {
  await run(); head = 'c'.repeat(40);
  await run({}, (e) => { e.pull_request.head.sha = head; });
  expect(issue).toHaveLength(1); expect(issue[0].body).toContain('ccccccc'); expect(comments).toHaveLength(1);
});
it('never spends the key on a fork, a draft, an old commit or for strangers', async () => {
  expect((await run({}, (e) => { e.pull_request.head.repo.id = 2; })).log).toContain('fork');
  expect((await run({}, (e) => { e.pull_request.draft = true; })).log).toContain('draft');
  head = 'd'.repeat(40); expect((await run()).log).toContain('newer commit');
  const target = await run({ GITHUB_EVENT_NAME: 'pull_request_target' });
  expect(target.code).toBe(1); expect(target.log).toContain('strangers');
  expect(llm.seen).toHaveLength(0); expect(issue).toHaveLength(0);
});
it('says what to do when something is set up wrong', async () => {
  for (const [over, words] of [[{ CODEBILLI_KEY: '' }, 'secret'], [{ CODEBILLI_REVIEW: 'best' }, 'fast, deep or basic'], [{ CODEBILLI_MODEL: 'haiku' }, 'provider/model'], [{ CODEBILLI_CHECK_MODEL: 'openai/gpt-6-luna' }, 'same provider'], [{ CODEBILLI_MODEL: 'anthropic/not-a-model' }, 'what anthropic/not-a-model costs'], [{ CODEBILLI_PRICE: 'cheap' }, 'price must be'], [{ CODEBILLI_MAX_USD: '-1' }, 'max-usd'], [{ CODEBILLI_GITHUB_TOKEN: 'wrong' }, 'GitHub pull answered 401']] as const) {
    const r = await run(over); expect(r.code, r.log).toBe(1); expect(r.log).toContain(words);
  }
  expect(llm.seen.every((s) => s.path === '/models')).toBe(true);
});
it('a refused key is explained on the pull request, without a Keys page', async () => {
  refuseKey = true; const r = await run();
  expect(r.log).toContain('::warning::');
  expect(issue[0].body).toContain('Check the secret in your repository settings'); expect(issue[0].body).not.toContain('Keys page');
});
it('free models are refused on private repositories', async () => {
  const free = { CODEBILLI_MODEL: 'openrouter/some/model:free' };
  expect((await run(free)).log).toContain('public repositories only');
  expect(llm.seen.map((s) => s.path)).toEqual(['/models']);
  isPrivate = false; expect((await run(free)).code).toBe(0); expect(comments).toHaveLength(1);
});
it('takes the price of any other model from the provider, or from the person', async () => {
  expect((await run({ CODEBILLI_MODEL: 'openrouter/some/model' })).out).toMatch(/cost-usd=0\.00[1-9]/);
  expect((await run({ CODEBILLI_MODEL: 'openrouter/other/model' })).log).toContain('price: 0.3/1.2');
  reviews = []; expect((await run({ CODEBILLI_MODEL: 'openrouter/other/model', CODEBILLI_PRICE: '1/5' })).code).toBe(0);
});
