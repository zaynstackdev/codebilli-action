import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import type { RepoSource } from '../src/core/types.ts';
import { CODE, skipReason } from '../src/core/filter.ts';

const run = promisify(execFile);
/** core.quotepath stays on so odd names are escaped; text conversion and external diff tools stay off. */
export async function git(repo: string, args: string[]): Promise<string> {
  return (await run('git', ['-C', repo, ...args], { maxBuffer: 512_000_000, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })).stdout;
}
export async function commit(repo: string, ref: string): Promise<string> {
  if (ref.startsWith('-')) throw new Error('Bad ref');
  return (await git(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`])).trim();
}
export const gitDiff = (repo: string, base: string, head: string, paths: string[] = []): Promise<string> =>
  git(repo, ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '-M', base, head, '--', ...paths]);
export async function gitFile(repo: string, sha: string, path: string): Promise<string | null> {
  try { return await git(repo, ['show', '--no-textconv', `${sha}:${path}`]); } catch { return null; }
}

/** All code files at a commit, read once through `git cat-file --batch`. */
export function gitSource(repo: string, sha: string): RepoSource {
  let cache: Promise<Map<string, string>> | undefined;
  const load = async (): Promise<Map<string, string>> => {
    const rows = (await git(repo, ['ls-tree', '-r', '-z', '--long', sha])).split('\0').flatMap((r) => {
      const m = /^\d+ blob ([0-9a-f]+)\s+(\d+)\t(.*)$/s.exec(r);
      return m && +m[2]! <= 300_000 && CODE.test(m[3]!) && !skipReason(m[3]!) ? [{ id: m[1]!, path: m[3]! }] : [];
    });
    const child = spawn('git', ['-C', repo, 'cat-file', '--batch'], { stdio: ['pipe', 'pipe', 'ignore'] });
    child.stdin.end(rows.map((r) => `${r.id}\n`).join(''));
    const parts: Buffer[] = []; for await (const c of child.stdout) parts.push(c as Buffer);
    const all = Buffer.concat(parts), files = new Map<string, string>(); let at = 0;
    for (const r of rows) {
      const nl = all.indexOf(10, at), size = Number(all.subarray(at, nl).toString().split(' ')[2]);
      if (!Number.isFinite(size)) throw new Error('git cat-file gave an unexpected answer');
      const body = all.subarray(nl + 1, nl + 1 + size); at = nl + size + 2;
      if (!body.includes(0)) files.set(r.path, body.toString());
    }
    return files;
  };
  return { partial: false, files: () => cache ??= load() };
}
