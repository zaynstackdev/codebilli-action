import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { parseDiff } from '../src/core/diff.ts';
import { review } from '../src/core/engine.ts';
import { chunk } from '../src/core/engine.ts';
import { contextFor } from '../src/core/context.ts';
import { skipReason } from '../src/core/filter.ts';
import { MemoryBudget } from '../src/core/budget.ts';
import { explain } from '../src/core/render.ts';
import { loadRules, parseRepoConfig } from '../src/core/rules.ts';
import { refKey, refuseFree } from '../src/core/pricing.ts';
import { DEFAULTS, type RepoSource } from '../src/core/types.ts';
import { access, configure, prices } from './setup.ts';
import { commit, gitDiff, gitFile, gitSource, git } from './source.ts';
import { fetchPull } from './github-pr.ts';

const HELP = `Codebilli: review a change on this machine. Nothing is posted anywhere.

  npm run review -- --repo ../my-project --base main [--head HEAD]
  npm run review -- --repo . --diff change.diff
  npm run review -- --pr owner/repo#12

  --engine open-code-review|pr-agent|builtin     who looks for problems (default pr-agent)
  --finder, --verifier          provider/model, for example anthropic/claude-haiku-5-5
  --passes 1|2|3                look more than once, each time for something else
  --max-usd 0.25                stop before this much is spent
  --context                     show what the model would get, without calling it (free)
  --json                        machine-readable output`;

const { values: o } = parseArgs({ options: {
  repo: { type: 'string', default: '.' }, base: { type: 'string' }, head: { type: 'string', default: 'HEAD' }, diff: { type: 'string' }, pr: { type: 'string' },
  engine: { type: 'string' }, passes: { type: 'string' }, finder: { type: 'string' }, verifier: { type: 'string' }, 'max-usd': { type: 'string', default: '0.25' },
  json: { type: 'boolean' }, context: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
} });

async function main(): Promise<void> {
  if (o.help || (!o.base && !o.diff && !o.pr)) { console.log(HELP); return; }
  let diff: string, source: RepoSource, title = '', description = '', readBase: (p: string) => Promise<string | null>;
  if (o.pr) ({ diff, source, title, description, readBase } = await fetchPull(o.pr));
  else {
    const repo = resolve(o.repo!), head = await commit(repo, o.head!);
    const base = o.base ? (await git(repo, ['merge-base', await commit(repo, o.base), head])).trim() : head;
    diff = o.diff ? await readFile(o.diff, 'utf8') : await gitDiff(repo, base, head);
    source = gitSource(repo, head); readBase = (p) => gitFile(repo, base, p);
    if (!o.diff) title = (await git(repo, ['log', '-1', '--format=%s', head])).trim();
  }
  const files = parseDiff(diff), { config: rc, error } = parseRepoConfig(await readBase('.codebilli.json'));
  if (error) console.error('Warning: .codebilli.json is not valid JSON and was ignored.');
  if (o.context) {
    const all = await source.files(), keep = files.filter((f) => !skipReason(f.path, rc.ignore));
    chunk(keep, DEFAULTS.chunkTokens).forEach((c, i) => { console.log(`##### Part ${i + 1}: ${c.map((p) => p.file.path).join(', ')}\n${contextFor(all, c, DEFAULTS.contextTokens).text}`); });
    return;
  }
  const max = Number(o['max-usd']); if (!(max > 0)) throw new Error('--max-usd must be a positive number');
  const { config, finder } = configure({ engine: o.engine, passes: o.passes, finder: o.finder, verifier: o.verifier, overrides: { ...(rc.minSeverity ? { minSeverity: rc.minSeverity } : {}), ...(rc.maxComments ? { maxComments: rc.maxComments } : {}) } });
  refuseFree(config.finder); refuseFree(config.verifier);
  const r = await review({ files, source, title, description, rules: await loadRules(files.map((f) => f.path), readBase, rc.rules), ignore: rc.ignore, config, finder, access, prices: prices(), budget: new MemoryBudget(Math.round(max * 1e6)) });
  if (o.json) { console.log(JSON.stringify(r, null, 2)); return; }
  for (const f of r.findings) console.log(`\n${f.severity.toUpperCase()}  ${f.path}:${f.line}${f.side === 'LEFT' ? ' (removed line)' : ''}\n  ${f.title}\n  ${f.failure}\n  Path: ${f.codePath}\n  Evidence: ${f.evidence.path}: ${f.evidence.quote.trim()}`);
  console.log(`\n${r.findings.length} confirmed, ${r.dropped.length} dropped${r.dropped.length ? ` (${[...new Set(r.dropped.map((d) => d.reason))].join(', ')})` : ''}. ${r.reviewedFiles.length} files reviewed, ${r.skippedFiles.length} skipped.`);
  if (r.incomplete.length) console.log(`INCOMPLETE: ${r.incomplete.map((c) => explain(c, true)).join('; ')}`);
  console.log(`${config.engine} on ${refKey(config.finder)}, checked by ${refKey(config.verifier)}. $${(r.costMicroUsd / 1e6).toFixed(4)}, ${(r.ms / 1000).toFixed(1)} s, ${r.calls} model calls.`);
  if (r.incomplete.length) process.exitCode = 2;
}
main().catch((e: unknown) => { console.error(`Error: ${e instanceof Error ? e.message : 'unknown'}`); process.exitCode = 1; });
