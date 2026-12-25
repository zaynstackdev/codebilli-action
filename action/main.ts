// The GitHub Action: one review of one pull request, on the runner of whoever uses it, with their own key.
// It reads the code through GitHub's API and never runs any of it. Nothing is sent to us.
import { appendFile, readFile } from 'node:fs/promises';
import { MemoryBudget } from '../src/core/budget.ts';
import { parseDiff } from '../src/core/diff.ts';
import { review } from '../src/core/engine.ts';
import { makeFinder, type ModelAccess } from '../src/core/finder.ts';
import { listAsk, readModels } from '../src/core/models.ts';
import { isFree, listed, parseModel, priceOf, refKey, type Price } from '../src/core/pricing.ts';
import { findingMarker, renderFinding, renderSummary, reviewMarker, SUMMARY_MARKER } from '../src/core/render.ts';
import { loadRules, parseRepoConfig } from '../src/core/rules.ts';
import { DEFAULTS, ENGINE_LABEL, type EngineName, type ModelRef, type ReviewConfig } from '../src/core/types.ts';
import { GitHub, GitHubError } from '../src/worker/github.ts';
import { runEngine } from '../cli/setup.ts';

/** A problem the person can fix. The text is shown in the log, so it never holds a key or code. */
export class SetupError extends Error {}
const REVIEWS: Record<string, EngineName> = { fast: 'pr-agent', deep: 'open-code-review', basic: 'builtin' };

type Env = Record<string, string | undefined>;
interface Event { pull_request?: { number: number; draft?: boolean; head: { sha: string; repo: { id: number } | null }; base: { repo: { id: number } } }; repository?: { name: string; owner: { login: string } } }

function settings(env: Env): { key: string; config: ReviewConfig; max: number; typed: Price | null } {
  const key = env.CODEBILLI_KEY?.trim() ?? '';
  if (!key) throw new SetupError('No api-key. Add your key as a repository secret and pass it: api-key: ${{ secrets.YOUR_SECRET }}. Pull requests from forks and Dependabot do not get secrets.');
  const engine = REVIEWS[env.CODEBILLI_REVIEW || 'fast'];
  if (!engine) throw new SetupError('review must be fast, deep or basic.');
  const model = (text: string, input: string) => { try { return parseModel(text); } catch { throw new SetupError(`${input} must look like provider/model, for example anthropic/claude-haiku-5-5.`); } };
  const finder = model(env.CODEBILLI_MODEL || 'anthropic/claude-haiku-5-5', 'model'), verifier = env.CODEBILLI_CHECK_MODEL ? model(env.CODEBILLI_CHECK_MODEL, 'check-model') : finder;
  if (finder.provider !== verifier.provider) throw new SetupError('model and check-model must be at the same provider, because they share one key.');
  const max = Number(env.CODEBILLI_MAX_USD || '0.25');
  if (!(max > 0 && max <= 100)) throw new SetupError('max-usd must be a number between 0 and 100.');
  const typed = env.CODEBILLI_PRICE ? /^\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)\s*$/.exec(env.CODEBILLI_PRICE) : null;
  if (env.CODEBILLI_PRICE && !typed) throw new SetupError('price must be dollars in / dollars out per million tokens, for example 0.3/1.2.');
  return { key, max, typed: typed && listed(+typed[1]!, +typed[2]!), config: { ...DEFAULTS, engine, finder, verifier } };
}

/** The spending limit needs a price. Ours first, then the provider's own list, then the one the person typed. */
async function pricesFor(models: ModelRef[], key: string, typed: Price | null, base?: string): Promise<Record<string, Price>> {
  const out: Record<string, Price> = {}, known = (m: ModelRef) => { try { priceOf(m, out); return true; } catch { return false; } };
  if (typed) for (const m of models) out[refKey(m)] = typed;
  if (models.every(known)) return out;
  const ask = listAsk(models[0]!.provider, key);
  const list = ask && await fetch(base ? `${base}/models` : ask.url, { headers: ask.headers, redirect: 'error', signal: AbortSignal.timeout(30_000) }).then((r) => r.ok ? r.json() : null).then((j) => j ? readModels(j) : null).catch(() => null);
  for (const m of models) { const row = list?.find((x) => x[0] === m.model); if (row && row[1] !== null && row[2] !== null) out[refKey(m)] ??= listed(row[1], row[2]); }
  const missing = models.find((m) => !known(m));
  if (missing) throw new SetupError(`We don't know what ${refKey(missing)} costs, and the spending limit needs it. Check the name, or add its price per million tokens, in/out: price: 0.3/1.2`);
  return out;
}

export async function main(env: Env, log: (line: string) => void): Promise<{ problems: number; cost: number } | null> {
  const skip = (why: string) => { log(`Skipped: ${why}`); return null; };
  if (env.GITHUB_EVENT_NAME === 'pull_request_target') throw new SetupError('Use the pull_request event. pull_request_target would let strangers spend your key.');
  const event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH ?? '', 'utf8').catch(() => '{}')) as Event, pr = event.pull_request, repo = event.repository;
  if (!pr || !repo) throw new SetupError('Run this on: pull_request.');
  if (pr.draft) return skip('the pull request is a draft.');
  if (pr.head.repo?.id !== pr.base.repo.id) return skip('the pull request comes from a fork, and forks do not get your key.');

  const { key, config, max, typed } = settings(env);
  const gh = new GitHub(env.CODEBILLI_GITHUB_TOKEN ?? '', repo.owner.login, repo.name, env.GITHUB_API_URL);
  const pull = await gh.pull(pr.number), sha = pr.head.sha;
  if (pull.head.sha !== sha) return skip('there is a newer commit.');
  if (pull.state !== 'open') return skip('the pull request is closed.');
  const prices = await pricesFor([config.finder, config.verifier], key, typed, env.PROVIDER_BASE_URL);
  // Prompts to free models may be kept or used for training. Unsure counts as private.
  if (pull.base.repo.private !== false && [config.finder, config.verifier].some((m) => isFree(m, priceOf(m, prices)))) throw new SetupError('Free models are for public repositories only: what they are sent may be kept.');
  const { config: rc, error: badConfig } = parseRepoConfig(await gh.file('.codebilli.json', pull.base.sha));
  if (!rc.enabled) return skip('.codebilli.json switches reviews off.');
  if (rc.minSeverity) config.minSeverity = rc.minSeverity;
  if (rc.maxComments) config.maxComments = rc.maxComments;

  const me = await gh.whoAmI(), ours = (c: { user: { login: string } | null; body: string | null }): boolean => c.user?.login.replace('[bot]', '') === me;
  if ((await gh.reviews(pr.number)).some((r) => ours(r) && r.body?.includes(reviewMarker(sha)))) return skip('this commit was reviewed before.');
  log(`Reviewing pull request ${pr.number}: ${ENGINE_LABEL[config.engine]} on ${refKey(config.finder)}, checked by ${refKey(config.verifier)}, at most $${max}`);
  const files = parseDiff(await gh.diff(pr.number)), code = await gh.code(sha, files.map((f) => f.path));
  const access: ModelAccess = { key: () => key, baseUrl: () => env.PROVIDER_BASE_URL || undefined };
  const result = await review({
    files, source: { files: async () => code.files, partial: code.partial }, title: pull.title, description: pull.body ?? '', ignore: rc.ignore, rules: await loadRules(files.map((f) => f.path), (p) => gh.file(p, pull.base.sha), rc.rules),
    config, finder: makeFinder(config, access, runEngine), access, prices, budget: new MemoryBudget(Math.round(max * 1e6)),
  });
  if (badConfig) result.incomplete.push('.codebilli.json is not valid JSON');
  if ((await gh.pull(pr.number)).head.sha !== sha) return skip('a newer commit arrived during the review.');

  const said = (await gh.reviewComments(pr.number)).filter(ours).map((c) => c.body ?? '').join('\n'), fresh = result.findings.filter((f) => !said.includes(findingMarker(f)));
  const summary = renderSummary(result, sha, `${ENGINE_LABEL[config.engine]} on ${refKey(config.finder)}, checked by ${refKey(config.verifier)}`, true);
  const old = (await gh.issueComments(pr.number)).find((c) => ours(c) && c.body?.includes(SUMMARY_MARKER));
  await gh.upsertSummary(pr.number, old?.id ?? null, summary);
  if (fresh.length) {
    const body = `Codebilli found ${fresh.length} new confirmed problem${fresh.length > 1 ? 's' : ''}.\n\n${reviewMarker(sha)}`;
    try { await gh.postReview(pr.number, sha, body, fresh.map((f) => ({ path: f.path, line: f.line, side: f.side, body: renderFinding(f) }))); }
    catch (e) {
      if (!(e instanceof GitHubError) || e.status !== 422) throw e;
      // GitHub refused a line. Keep the findings, in one comment.
      await gh.postReview(pr.number, sha, `${body}\n\n${fresh.map((f) => `\`${f.path.replace(/`/g, "'")}:${f.line}\`\n\n${renderFinding(f)}`).join('\n\n---\n\n')}`, []);
    }
  }
  const cost = result.costMicroUsd / 1e6;
  log(`${result.findings.length} confirmed, ${result.dropped.length} dropped by the second check. ${result.reviewedFiles.length} files, about $${cost.toFixed(4)}, ${Math.round(result.ms / 1000)} s.`);
  if (result.incomplete.length) log('::warning::Codebilli could not review everything. The comment on the pull request says why.');
  if (env.GITHUB_OUTPUT) await appendFile(env.GITHUB_OUTPUT, `problems=${result.findings.length}\ncost-usd=${cost.toFixed(4)}\n`);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  return { problems: result.findings.length, cost };
}

if (import.meta.main) main(process.env, console.log).catch((e: unknown) => {
  // GitHub errors are a status and our own word for the call. Anything else could quote a request, so only its kind is shown.
  const text = e instanceof SetupError ? e.message
    : e instanceof GitHubError ? `${e.message}.${e.status === 403 ? ' The job needs permissions: contents: read, pull-requests: write.' : ''}`
    : `Something went wrong (${e instanceof Error ? e.name : 'unknown'}).`;
  console.log(`::error::Codebilli: ${text}`);
  process.exitCode = 1;
});
