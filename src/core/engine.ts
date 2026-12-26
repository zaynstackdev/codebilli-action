import type { Anchored, Budget, ChangedFile, Finding, Hunk, ModelRef, RepoSource, ReviewConfig, ReviewResult, Usage } from './types.ts';
import { SEVERITIES } from './types.ts';
import { toNumbered } from './diff.ts';
import { skipReason } from './filter.ts';
import { redact } from './redact.ts';
import { changedSymbols, contextFor, enclosing, owners, related, snippet } from './context.ts';
import { anchor, quoteExists } from './gate.ts';
import { block, FOCUS, isVerdict, VERIFIER_SCHEMA, VERIFIER_SYSTEM, type Verdict } from './prompts.ts';
import { costOf, priceOf, refKey, worstCost, type Price } from './pricing.ts';
import { alike, estimateTokens, sha256, squash, worstTokens } from './text.ts';
import { callJson, ProviderError } from '../providers/index.ts';
import { thinksToFind, type Finder, type ModelAccess } from './finder.ts';

export interface ReviewInput {
  files: ChangedFile[]; source: RepoSource; title: string; description: string;
  /** From the base branch only. A pull request must not rewrite the rules it is judged by. */
  rules: string; ignore?: string[];
  config: ReviewConfig; finder: Finder; access: ModelAccess; budget: Budget; prices?: Record<string, Price>;
  /** What to use, in order: the next one takes over when a key runs out or a model is gone. Without it, one of each. */
  routes?: { finder: Route[]; verifier: Route[] };
  /** Told when a call on a customer's key starts, and what it used when it ends. Counts only. */
  onCall?: (e: { keyId: string; model: string } & ({ state: 'start' } | { state: 'end'; tokensIn: number; tokensOut: number; micro: number })) => void;
}
export interface Route { ref: ModelRef; access: ModelAccess; /** For the first pass only. */ finder?: Finder; /** The customer's key, by id. */ keyId?: string }
type Trouble = 'refused' | 'limit' | 'denied' | 'missing' | 'down';
/** Why a call failed, when another key or model could do better. Null for everything else: a bad answer, a refusal, our own cap. */
export function trouble(code: string): Trouble | null {
  if (/(^|_)(http_?401|AuthenticationError|missing_key)$/.test(code)) return 'refused';
  if (/(^|_)(http_?402|http_?429|RateLimitError)$/.test(code)) return 'limit';
  if (/(^|_)(http_?403|PermissionDeniedError)$/.test(code)) return 'denied';
  if (/(^|_)(http_?404|NotFoundError)$/.test(code)) return 'missing';
  return /(^|_)(http_?5\d\d|network_or_timeout|Timeout|timeout|APIConnectionError|InternalServerError|ServiceUnavailableError)$/.test(code) ? 'down' : null;
}
/** Usage of an agent is a sum over many calls, so a long-prompt surcharge must not apply to the total. */
const flat = (p: Price, f: Finder): Price => { if (!f.whole) return p; const { longOver: _, ...rest } = p; return rest; };
type Part = { file: ChangedFile; hunks: Hunk[] };

function redactFile(f: ChangedFile): ChangedFile {
  return { ...f, hunks: f.hunks.map((h) => {
    // Redact the hunk as one text so a multi-line key is caught, then split it again.
    const texts = redact(h.lines.map((l) => l.text).join('\n')).text.split('\n');
    return { ...h, section: redact(h.section).text, lines: h.lines.map((l, i) => ({ ...l, text: texts[i] ?? '' })) };
  }) };
}

/** Small chunks: published results show quality falls quickly as a diff grows. */
export function chunk(files: ChangedFile[], maxTokens: number): Part[][] {
  const chunks: Part[][] = []; let cur: Part[] = [], size = 0;
  for (const file of files) for (const hunk of splitHunks(file, maxTokens)) {
    const cost = estimateTokens(toNumbered(file, [hunk]));
    if (size + cost > maxTokens && cur.length) { chunks.push(cur); cur = []; size = 0; }
    const last = cur.at(-1);
    if (last?.file === file) last.hunks.push(hunk); else cur.push({ file, hunks: [hunk] });
    size += cost;
  }
  if (cur.length) chunks.push(cur);
  return chunks;
}
function splitHunks(file: ChangedFile, maxTokens: number): Hunk[] {
  return file.hunks.flatMap((h) => {
    if (estimateTokens(toNumbered(file, [h])) <= maxTokens) return [h];
    const out: Hunk[] = []; let oldNo = h.oldStart, newNo = h.newStart, cur: Hunk = { ...h, lines: [] }, size = 0;
    for (const l of h.lines) {
      const cost = estimateTokens(l.text) + 4;
      if (size + cost > maxTokens * 0.9 && cur.lines.length) { out.push(cur); cur = { oldStart: oldNo, newStart: newNo, section: h.section, lines: [] }; size = 0; }
      cur.lines.push(l); size += cost;
      if (l.kind !== '+') oldNo++; if (l.kind !== '-') newNo++;
    }
    out.push(cur); return out;
  });
}

export async function review(input: ReviewInput): Promise<ReviewResult> {
  const started = Date.now(), { config: cfg } = input;
  const result: ReviewResult = { findings: [], dropped: [], trace: [], reviewedFiles: [], skippedFiles: [], incomplete: [], usage: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 }, costMicroUsd: 0, ms: 0, calls: 0, ran: { finder: [], verifier: [] }, keys: {} };
  const note = (code: string) => { if (!result.incomplete.includes(code)) result.incomplete.push(code); };

  /** Reserve, call, settle. A call that would pass the cap is never made. */
  async function paid<T extends { usage: Usage }>(price: Price, worstIn: number, call: () => Promise<T>, tries: number, hasNext: () => boolean, tell: (u: Usage, micro: number) => void, worstOut = cfg.maxOutputTokens): Promise<T | { failed: string }> {
    for (let t = 1; ; t++) {
      const worst = worstCost(price, worstIn, worstOut), id = await input.budget.reserve(worst);
      if (id === null) return { failed: 'spend_cap' };
      const settle = async (u: Usage) => {
        const c = costOf(price, u); await input.budget.settle(id, c); result.costMicroUsd += c; tell(u, c);
        for (const k of ['input', 'cachedInput', 'cacheWrite', 'output'] as const) result.usage[k] += u[k];
      };
      result.calls++;
      try { const r = await call(); await settle(r.usage); return r; }
      catch (e) {
        const p = e instanceof ProviderError ? e : new ProviderError('internal', 'unknown');
        if (p.billed === 'no') await input.budget.settle(id, 0);
        else if (p.billed === 'unknown') { await input.budget.uncertain(id); result.costMicroUsd += worst; tell({ input: 0, cachedInput: 0, cacheWrite: 0, output: 0 }, worst); }
        else await settle(p.billed);
        // Waiting for a limit to pass is only worth it when there is nowhere else to go.
        if (!p.retry || t >= tries || (hasNext() && trouble(p.code) === 'limit')) return { failed: p.code };
        await new Promise((r) => setTimeout(r, p.waitMs || 500 * t));
      }
    }
  }

  /** Calls the current route, and moves everyone on when it is used up. Calls run side by side, so another may have moved already. */
  function team(stage: 'finder' | 'verifier', routes: Route[]) {
    const out = new Set<number>(); let at = 0;
    const next = (from: number, why: Trouble): boolean => {
      routes.forEach((r, i) => { if (i === from || (why === 'down' && r.ref.provider === routes[from]!.ref.provider) || (why === 'missing' && refKey(r.ref) === refKey(routes[from]!.ref))) out.add(i); });
      at = routes.findIndex((_, i) => !out.has(i)); return at >= 0;
    };
    return async <T extends { usage: Usage }>(make: (r: Route) => { price: Price; worstIn: number; call: () => Promise<T>; tries?: number; worstOut?: number }): Promise<T | null> => {
      let last = 'missing_key';
      while (at >= 0 && routes[at]) {
        const mine = at, r = routes[mine]!, m = make(r);
        const sum = { tokensIn: 0, tokensOut: 0, micro: 0 }, who = r.keyId ? { keyId: r.keyId, model: refKey(r.ref) } : null;
        if (who) input.onCall?.({ ...who, state: 'start' });
        const got = await paid(m.price, m.worstIn, m.call, m.tries ?? 2, () => routes.some((_, i) => i !== mine && !out.has(i)),
          (u, c) => { sum.tokensIn += u.input + u.cachedInput + u.cacheWrite; sum.tokensOut += u.output; sum.micro += c; }, m.worstOut)
          .finally(() => { if (who) input.onCall?.({ ...who, state: 'end', ...sum }); });
        if (!('failed' in got)) {
          const name = refKey(r.ref); if (!result.ran[stage].includes(name)) result.ran[stage].push(name);
          if (r.keyId) result.keys[r.keyId] ??= 'ok';
          return got;
        }
        last = got.failed; if (last === 'spend_cap') { note('spend_cap'); return null; }
        const why = trouble(last);
        if (r.keyId && (why === 'refused' || why === 'limit')) result.keys[r.keyId] = why;
        if (!why) break;
        next(mine, why);
      }
      note(`${stage}:${last}`); return null;
    };
  }
  const routes = input.routes ?? { finder: [{ ref: cfg.finder, access: input.access, finder: input.finder }], verifier: [{ ref: cfg.verifier, access: input.access }] };
  const find = team('finder', routes.finder), check = team('verifier', routes.verifier);

  const keep: ChangedFile[] = [];
  for (const f of input.files) {
    const why = skipReason(f.path, input.ignore) ?? skipReason(f.oldPath, input.ignore) ?? (f.hunks.length ? null : 'no text change');
    if (why) result.skippedFiles.push({ path: f.path, reason: why }); else keep.push(redactFile(f));
  }
  const done = () => { result.ms = Date.now() - started; return result; };
  if (!keep.length) return done();

  const files = new Map<string, string>();
  for (const [path, text] of await input.source.files()) if (!skipReason(path)) files.set(path, redact(text).text);
  if (input.source.partial) note('repository_partly_read');
  const title = redact(input.title).text, description = redact(input.description).text, rules = redact(input.rules).text.slice(0, 12_000);
  for (const r of [...routes.finder, ...routes.verifier]) priceOf(r.ref, input.prices); // before anything is sent

  // Pass 1: find.
  const all = chunk(keep, cfg.chunkTokens), taken = all.slice(0, cfg.maxChunks), whole = input.finder.whole;
  // An agent splits the change itself. It gets every file that fits, once.
  const inFull = (f: ChangedFile): boolean => !all.slice(cfg.maxChunks).flat().some((p) => p.file === f);
  const chunks = whole ? [keep.filter(inFull).map((file) => ({ file, hunks: file.hunks }))].filter((c) => c.length) : taken;
  if (all.length > taken.length) note('diff_too_large');
  const covered = new Set<string>(), missed = new Set<string>(all.slice(cfg.maxChunks).flat().map((p) => p.file.path));
  const candidates: (Anchored & { votes: number })[] = [];
  const passes = Math.min(Math.max(1, cfg.passes), FOCUS.length), room = cfg.maxCandidates + (passes - 1) * 4;
  const end = (c: { path: string; line: number | null; title: string; body: string }, reason: string) => {
    result.trace.push({ path: c.path.slice(0, 200), line: c.line, text: `${c.title}. ${c.body}`.slice(0, 1500), end: reason });
    if (reason !== 'posted') result.dropped.push({ reason, path: c.path.slice(0, 200), line: c.line });
  };
  const found = await Promise.all(chunks.map(async (parts) => {
    const fi = { parts, title, description, rules, files, context: whole ? '' : contextFor(files, parts, cfg.contextTokens).text, nonce: crypto.randomUUID().slice(0, 8), focus: '' };
    const looks = await Promise.all(FOCUS.slice(0, whole ? 1 : passes).map((focus) => find((r) => { const f = r.finder ?? input.finder; return { price: flat(priceOf(r.ref, input.prices), f), worstIn: f.worstInput({ ...fi, focus }), call: () => f.find({ ...fi, focus }), tries: whole ? 1 : 2, ...(whole ? { worstOut: whole.worstOutput } : {}) }; })));
    if (looks.some((r) => r?.partial)) note('agent_stopped_early');
    for (const p of parts) (looks.some((r) => r) ? covered : missed).add(p.file.path);
    return looks.map((r) => r?.candidates.slice(0, cfg.maxCandidates) ?? []);
  }));
  result.reviewedFiles = [...covered].filter((p) => !missed.has(p));
  for (const path of missed) result.skippedFiles.push({ path, reason: 'not fully reviewed' });

  // Gate: no model involved.
  // Take the first claim of every look, then the second, so no single look uses up all the room.
  const lists = found.flat(), inTurn = Array.from({ length: Math.max(0, ...lists.map((l) => l.length)) }, (_, i) => lists.flatMap((l) => l[i] ?? [])).flat();
  for (const c of inTurn) {
    const a = anchor(c, keep);
    if (typeof a === 'string') { end(c, a); continue; }
    const twin = candidates.find((o) => o.path === a.path && o.side === a.side && Math.abs(o.line - a.line) <= 1 && alike(`${o.title} ${o.body}`, `${a.title} ${a.body}`));
    if (twin) { twin.votes++; end(a, 'duplicate'); continue; }
    candidates.push({ ...a, votes: 1 });
  }
  candidates.sort((a, b) => b.votes - a.votes); // found by more than one look: check it first
  for (const c of candidates.splice(room)) { end(c, 'over_candidate_limit'); note('candidates_not_checked'); }

  // Pass 2: each claim alone, with context gathered again from the claim itself.
  const checked = await Promise.all(candidates.map(async (c): Promise<{ c: Anchored; f: Finding } | null> => {
    const file = keep.find((f) => f.path === c.path)!, hunks = file.hunks;
    const hunk = hunks.find((h) => h.lines.some((l) => (c.side === 'RIGHT' ? l.kind === '+' && l.new === c.line : l.kind === '-' && l.old === c.line)))!;
    const near = hunk.lines.findIndex((l) => (c.side === 'RIGHT' ? l.kind === '+' && l.new === c.line : l.kind === '-' && l.old === c.line));
    const window = { ...hunk, lines: hunk.lines.slice(Math.max(0, near - 60), near + 60) };
    const headLine = window.lines.find((l, i) => i >= Math.min(near, 60) && l.new)?.new ?? hunk.newStart;
    const lines = files.get(c.path)?.split('\n');
    let code = '';
    const skip = new Set<string>();
    if (lines) {
      const b = enclosing(lines, headLine, 140);
      code = snippet(c.path, lines, b.start, b.end, 'file after the change');
      for (let n = b.start; n <= b.end; n++) skip.add(`${c.path}:${n}`);
    }
    const close = [{ ...window, lines: window.lines.filter((l) => Math.abs((l.new ?? l.old!) - c.line) < 25) }];
    code += related(files, changedSymbols(close, owners(lines, close), `${c.title} ${c.body}`), c.path, cfg.contextTokens, skip).text;
    const diffText = toNumbered(file, [window]), nonce = crypto.randomUUID().slice(0, 8);
    const user = block('CLAIM', `${c.path} line ${c.line}${c.side === 'LEFT' ? ' (removed line)' : ''}\nLine: ${c.lineText.trim()}\n${c.title}\n${c.body.slice(0, 2000)}`, nonce)
      + block('DIFF', diffText, nonce) + block('CODE', code, nonce) + 'Is the claim true?';
    const r = await check((way) => {
      // A model that can think until its answer length is gone gets a second try without thinking. Both are reserved and paid.
      const asks = thinksToFind(way.ref) ? 1 : 2, worstIn = worstTokens(VERIFIER_SYSTEM + user + JSON.stringify(VERIFIER_SCHEMA)) + 1000;
      const ask = (thinking: boolean) => callJson({ ref: way.ref, key: way.access.key(way.ref), system: VERIFIER_SYSTEM, user, schemaName: 'verdict', schema: VERIFIER_SCHEMA, maxOutputTokens: cfg.maxOutputTokens, effort: cfg.effort, thinking }, way.access.baseUrl(way.ref));
      return { price: priceOf(way.ref, input.prices), worstIn: worstIn * asks, worstOut: cfg.maxOutputTokens * asks, call: async () => {
        let before: Usage = { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 };
        const add = (u: Usage): Usage => ({ input: u.input + before.input, cachedInput: u.cachedInput + before.cachedInput, cacheWrite: u.cacheWrite + before.cacheWrite, output: u.output + before.output });
        try {
          const x = await ask(true).catch((e: unknown) => {
            if (asks < 2 || !(e instanceof ProviderError) || e.code !== 'stopped_length' || typeof e.billed === 'string') throw e;
            before = e.billed; return ask(false);
          });
          if (!isVerdict(x.value)) throw new ProviderError('bad_shape', x.usage, true);
          return { v: x.value as Verdict, usage: add(x.usage) };
        } catch (e) {
          // The first try was paid, whatever happened to the second.
          if (before.output && e instanceof ProviderError && e.billed !== 'unknown') throw new ProviderError(e.code, add(e.billed === 'no' ? { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 } : e.billed), e.retry, e.waitMs);
          throw e;
        }
      } };
    });
    const drop = (reason: string): null => { end(c, reason); return null; };
    if (!r) return drop('verifier_failed');
    const v = r.v;
    if (v.verdict !== 'confirmed') return drop(v.verdict);
    if (v.failure.trim().length < 15 || !v.codePath.trim() || !v.title.trim()) return drop('no_concrete_failure');
    // The proof has to be in what the verifier saw, not only somewhere in the repository.
    const shown = quoteExists(v.evidence.quote, diffText.replace(/^(?:old \d+ -|\d+ [ +]) ?/gm, '')) || quoteExists(v.evidence.quote, code.replace(/^\d+ {2}/gm, ''));
    if (!shown) return drop('evidence_not_in_code');
    if (SEVERITIES.indexOf(v.severity) < SEVERITIES.indexOf(cfg.minSeverity)) return drop('below_min_severity');
    return { c, f: { path: c.path, line: c.line, side: c.side, severity: v.severity, title: v.title, codePath: v.codePath, failure: v.failure, evidence: v.evidence,
      fingerprint: (await sha256(`${c.path}\n${c.side}\n${squash(c.lineText)}`)).slice(0, 16) } };
  }));
  const seen = new Set<string>();
  const good = checked.filter((x) => x !== null).sort((a, b) => SEVERITIES.indexOf(b.f.severity) - SEVERITIES.indexOf(a.f.severity))
    .filter((x) => { if (seen.has(x.f.fingerprint)) { end(x.c, 'duplicate'); return false; } seen.add(x.f.fingerprint); return true; });
  good.forEach((x, i) => end(x.c, i < cfg.maxComments ? 'posted' : 'over_comment_limit'));
  result.findings = good.slice(0, cfg.maxComments).map((x) => x.f);
  return done();
}
