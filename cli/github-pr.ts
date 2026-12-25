import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { GitHub } from '../src/worker/github.ts';
import { parseDiff } from '../src/core/diff.ts';
import type { RepoSource } from '../src/core/types.ts';

/** Reads a pull request through the signed-in `gh`. Read-only: this path never posts. */
export async function client(owner: string, repo: string): Promise<GitHub> {
  const token = process.env.GITHUB_TOKEN ?? (await promisify(execFile)('gh', ['auth', 'token'])).stdout.trim();
  return new GitHub(token, owner, repo, process.env.GITHUB_API_URL);
}
export function parsePr(text: string): { owner: string; repo: string; number: number } {
  const m = /^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+)(?:#|\/pull\/)(\d+)\/?$/.exec(text);
  if (!m) throw new Error('A pull request looks like owner/repo#12');
  return { owner: m[1]!, repo: m[2]!, number: +m[3]! };
}
export async function fetchPull(text: string): Promise<{ diff: string; source: RepoSource; title: string; description: string; readBase: (p: string) => Promise<string | null> }> {
  const { owner, repo, number } = parsePr(text), gh = await client(owner, repo), pull = await gh.pull(number);
  const diff = await gh.diff(number), code = await gh.code(pull.head.sha, parseDiff(diff).map((f) => f.path));
  return { diff, source: { files: async () => code.files, partial: code.partial }, title: pull.title, description: pull.body ?? '', readBase: (p) => gh.file(p, pull.base.sha) };
}
