import { sanitizeRef } from '../core/safe.ts';
import { CODE, skipReason } from '../core/filter.ts';

export class GitHubError extends Error {
  readonly status: number; readonly where: string;
  constructor(status: number, where: string) { super(`GitHub ${where} answered ${status}`); this.name = 'GitHubError'; this.status = status; this.where = where; }
}
export interface PullRequest { number: number; title: string; body: string | null; draft: boolean; state: string; user: { login: string; type: string }; head: { sha: string; repo: { id: number } | null }; base: { sha: string; ref: string; repo: { id: number; private?: boolean } } }
export interface ReviewComment { path: string; line: number; side: 'RIGHT' | 'LEFT'; body: string }
interface Authored { id: number; body: string | null; user: { login: string; type: string } | null }

/** The few GitHub calls a review needs. There is no method to push, approve, merge or close. */
export class GitHub {
  private readonly token: string; private readonly base: string; private readonly repo: string;
  constructor(token: string, owner: string, repo: string, base = 'https://api.github.com') {
    this.token = token; this.base = base.replace(/\/+$/, ''); this.repo = `/repos/${sanitizeRef(owner)}/${sanitizeRef(repo)}`;
  }
  private async call(where: string, path: string, init: RequestInit & { accept?: string } = {}): Promise<Response> {
    // Reading twice is harmless, so a slow or failed read is tried again. Writing is not.
    const reads = !init.method || path === '/graphql';
    let res: Response;
    for (let t = 1; ; t++) {
      let wait = 1000 * t;
      try {
        res = await fetch(this.base + path, { ...init, signal: AbortSignal.timeout(60_000), headers: {
          accept: init.accept ?? 'application/vnd.github+json', authorization: `Bearer ${this.token}`, 'user-agent': 'codebilli', 'x-github-api-version': '2026-03-10', ...(init.body ? { 'content-type': 'application/json' } : {}) } });
        if (res.ok || !reads || t === 3 || !(res.status === 429 || res.status >= 500)) break;
        wait = Math.min(20, Number(res.headers.get('retry-after')) || t) * 1000; await res.body?.cancel();
      } catch { if (!reads || t === 3) throw new GitHubError(504, where); }
      await new Promise((r) => setTimeout(r, wait));
    }
    if (!res.ok) { await res.body?.cancel(); throw new GitHubError(res.status, where); }
    return res;
  }
  async pull(n: number): Promise<PullRequest> { return (await this.call('pull', `${this.repo}/pulls/${n}`)).json(); }
  async newestOpen(): Promise<PullRequest | null> { return ((await (await this.call('pulls', `${this.repo}/pulls?state=open&sort=created&direction=desc&per_page=20`)).json()) as PullRequest[]).find((p) => !p.draft && p.head.repo?.id === p.base.repo.id) ?? null; }
  async diff(n: number): Promise<string> { return (await this.call('diff', `${this.repo}/pulls/${n}`, { accept: 'application/vnd.github.diff' })).text(); }
  /** Two commits compared from their merge base, for a head that is no longer the pull request's. */
  async compare(base: string, head: string): Promise<string> { return (await this.call('compare', `${this.repo}/compare/${sanitizeRef(base)}...${sanitizeRef(head)}`, { accept: 'application/vnd.github.diff' })).text(); }
  /**
   * Every code file at a commit: one listing, then batches of blobs. A tarball would be simpler, but it
   * carries all images and audio, and a large repository took over a minute that way.
   */
  async code(sha: string, near: string[] = [], limits = { maxFile: 300_000, maxTotal: 24_000_000 }): Promise<{ files: Map<string, string>; partial: boolean }> {
    const tree = await (await this.call('tree', `${this.repo}/git/trees/${sanitizeRef(sha)}?recursive=1`)).json() as { truncated: boolean; tree: { path: string; type: string; mode: string; sha: string; size?: number }[] };
    let partial = tree.truncated, total = 0;
    const batches: { path: string; sha: string }[][] = []; let size = Infinity;
    // A repository over the limit is cut, so take the folders closest to the change first.
    const folders = [...new Set(near.map((p) => p.split('/').slice(0, -1)))];
    const shared = (path: string): number => { const parts = path.split('/'); let best = 0; for (const d of folders) { let n = 0; while (n < d.length && d[n] === parts[n]) n++; best = Math.max(best, n); } return best; };
    const order = near.length ? tree.tree.map((f) => ({ f, n: shared(f.path) })).sort((a, b) => b.n - a.n).map((x) => x.f) : tree.tree;
    for (const f of order) {
      if (f.type !== 'blob' || f.mode === '120000' || !CODE.test(f.path) || skipReason(f.path) || !/^[0-9a-f]{40,64}$/.test(f.sha) || !f.size || f.size > limits.maxFile) continue;
      if (total + f.size > limits.maxTotal) { partial = true; break; }
      total += f.size;
      if (size + f.size > 1_000_000 || batches.at(-1)!.length >= 80) { batches.push([]); size = 0; }
      batches.at(-1)!.push(f); size += f.size;
    }
    const files = new Map<string, string>(); let next = 0;
    const [, , owner, name] = this.repo.split('/');
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (next < batches.length) {
        const batch = batches[next++]!;
        const query = `query($o:String!,$n:String!){repository(owner:$o,name:$n){${batch.map((f, i) => `f${i}:object(oid:"${f.sha}"){...on Blob{text isTruncated}}`).join(' ')}}}`;
        try {
          const r = await (await this.call('blobs', '/graphql', { method: 'POST', body: JSON.stringify({ query, variables: { o: owner, n: name } }) })).json() as { data?: { repository?: Record<string, { text?: string | null; isTruncated?: boolean } | null> } };
          if (!r.data?.repository) { partial = true; continue; }
          batch.forEach((f, i) => { const b = r.data!.repository![`f${i}`]; if (typeof b?.text === 'string' && !b.isTruncated) files.set(f.path, b.text); });
        } catch { partial = true; } // less context, still a review, and the summary says so
      }
    }));
    return { files, partial };
  }
  async file(path: string, ref: string): Promise<string | null> {
    try { return await (await this.call('file', `${this.repo}/contents/${path.split('/').map(encodeURIComponent).join('/')}?ref=${sanitizeRef(ref)}`, { accept: 'application/vnd.github.raw+json' })).text(); }
    catch (e) { if (e instanceof GitHubError && e.status === 404) return null; throw e; }
  }
  private async all<T>(where: string, path: string, extra = ''): Promise<T[]> {
    const out: T[] = [];
    for (let page = 1; page <= 20; page++) {
      const list = await (await this.call(where, `${path}?per_page=100&page=${page}${extra}`)).json() as T[];
      out.push(...list); if (list.length < 100) break;
    }
    return out;
  }
  reviewComments = (n: number): Promise<(Authored & { path: string; line: number | null; original_line: number | null; side?: string; original_commit_id?: string })[]> => this.all('review comments', `${this.repo}/pulls/${n}/comments`);
  reviews = (n: number): Promise<Authored[]> => this.all('reviews', `${this.repo}/pulls/${n}/reviews`);
  /** The name this token writes under, without "[bot]". Used by the GitHub Action, whose token can be anyone's. */
  async whoAmI(): Promise<string> {
    const r = await (await this.call('viewer', '/graphql', { method: 'POST', body: JSON.stringify({ query: 'query{viewer{login}}' }) })).json() as { data?: { viewer?: { login?: string } } };
    return (r.data?.viewer?.login ?? 'github-actions').replace('[bot]', '');
  }
  /** Used by the evaluation only. */
  pulls = (): Promise<{ number: number; title: string }[]> => this.all('pulls', `${this.repo}/pulls`, '&state=all');
  issueComments = (n: number): Promise<Authored[]> => this.all('comments', `${this.repo}/issues/${n}/comments`);
  async postReview(n: number, sha: string, body: string, comments: ReviewComment[]): Promise<void> {
    await this.call('post review', `${this.repo}/pulls/${n}/reviews`, { method: 'POST', body: JSON.stringify({ commit_id: sha, event: 'COMMENT', body, comments }) });
  }
  async upsertSummary(n: number, existing: number | null, body: string): Promise<void> {
    await (existing ? this.call('edit summary', `${this.repo}/issues/comments/${existing}`, { method: 'PATCH', body: JSON.stringify({ body }) })
      : this.call('post summary', `${this.repo}/issues/${n}/comments`, { method: 'POST', body: JSON.stringify({ body }) }));
  }
}

const b64url = (b: Uint8Array | string): string => btoa(typeof b === 'string' ? b : String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
/** GitHub hands out PKCS#1 keys; WebCrypto only takes PKCS#8, so wrap when needed. */
export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const der = Uint8Array.from(atob(pem.replace(/\\n/g, '\n').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  if (!pem.includes('BEGIN RSA PRIVATE KEY')) return der;
  const len = (n: number): number[] => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  const inner = [0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00, 0x04, ...len(der.length)];
  const head = [0x30, ...len(inner.length + der.length), ...inner], out = new Uint8Array(head.length + der.length);
  out.set(head); out.set(der, head.length); return out;
}
/** A one-hour token limited to one repository: read code, write pull request comments. */
export async function installationToken(o: { appId: string; privateKey: string; installationId: number; repoId: number; base?: string }): Promise<string> {
  const now = Math.floor(Date.now() / 1000), body = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: o.appId }))}`;
  const alg = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const k = await crypto.subtle.importKey('pkcs8', pemToPkcs8(o.privateKey), alg, false, ['sign']);
  const jwt = `${body}.${b64url(new Uint8Array(await crypto.subtle.sign(alg, k, new TextEncoder().encode(body))))}`;
  const res = await fetch(`${(o.base ?? 'https://api.github.com').replace(/\/+$/, '')}/app/installations/${o.installationId}/access_tokens`, {
    method: 'POST', signal: AbortSignal.timeout(30_000), headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${jwt}`, 'user-agent': 'codebilli', 'x-github-api-version': '2026-03-10', 'content-type': 'application/json' },
    body: JSON.stringify({ repository_ids: [o.repoId], permissions: { contents: 'read', pull_requests: 'write' } }) });
  if (!res.ok) { await res.body?.cancel(); throw new GitHubError(res.status, 'token'); }
  return ((await res.json()) as { token: string }).token;
}
export async function validSignature(secret: string, body: ArrayBuffer, header: string | null): Promise<boolean> {
  const m = /^sha256=([0-9a-f]{64})$/.exec(header ?? '');
  if (!secret || !m) return false;
  const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  return crypto.subtle.verify('HMAC', k, Uint8Array.from(m[1]!.match(/../g)!, (h) => parseInt(h, 16)), body);
}
