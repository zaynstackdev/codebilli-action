import type { ChangedFile, Hunk } from './types.ts';
import { estimateTokens } from './text.ts';

/**
 * Finds code related to a change without an index: enclosing blocks, definitions, callers, imports.
 * It matches whole words, so an alias or a dynamic call can be missed. A parser-based index can
 * replace `related` later without touching the callers.
 */
const DEF = /^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:export|default|declare|public|private|fileprivate|internal|protected|open|override|static|final|abstract|async|suspend|inline|unsafe|mutating|nonisolated|pub(?:\([a-z]+\))?|const|lazy|weak|data|sealed|extern)\s+)*(?:function\*?|class|interface|type|enum|const|let|var|def|fn|func|fun|struct|trait|protocol|impl|object|val|actor|extension|typealias|static|signal)\s+(?:\([^)]*\)\s*)?([A-Za-z_$][\w$]*)/;
const METHOD = /^\s*(?:(?:public|private|protected|static|async|override|get|set|readonly)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^;]*\)\s*(?::\s*[^;={]+)?\{\s*$/;
const KEYWORDS = new Set('if for while switch catch return function else do try guard match loop with when init constructor deinit super self this new await typeof sizeof require import print println console log assert expect test describe it map filter forEach push get set has then String Number Boolean Array Object Promise Date Math JSON Error Some None Ok Err true false null nil undefined'.split(' '));
const IDENT = /[A-Za-z_$][\w$]*/g;
const FAMILY: Record<string, string> = { ts: 'js', tsx: 'js', js: 'js', jsx: 'js', mjs: 'js', cjs: 'js', mts: 'js', vue: 'js', svelte: 'js', astro: 'js', swift: 'apple', m: 'apple', mm: 'apple', h: 'apple', kt: 'jvm', kts: 'jvm', java: 'jvm' };
const family = (path: string): string => { const e = path.slice(path.lastIndexOf('.') + 1); return FAMILY[e] ?? e; };
const indent = (l: string): number => /^\s*/.exec(l)![0].replace(/\t/g, '    ').length;

export function definedName(line: string): string | null {
  const name = DEF.exec(line)?.[1] ?? METHOD.exec(line)?.[1];
  return name && !KEYWORDS.has(name) ? name : null;
}

/** The block around a line, found by indentation, so it works across languages. 1-based, inclusive. */
export function enclosing(lines: string[], line: number, maxLines = 90): { start: number; end: number } {
  let at = Math.min(Math.max(line, 1), lines.length) - 1;
  while (at > 0 && !lines[at]!.trim()) at--;
  let start = at, level = indent(lines[at] ?? '');
  let isDef = definedName(lines[at] ?? '') !== null;
  for (let i = at - 1; i >= 0 && !isDef; i--) {
    const l = lines[i]!;
    if (!l.trim() || indent(l) >= level) continue;
    level = indent(l); start = i;
    if (definedName(l)) isDef = true;
    if (level === 0) break;
  }
  if (!isDef) start = Math.max(0, at - 15);
  let end = at;
  if (isDef) {
    const base = indent(lines[start]!);
    for (end = start + 1; end < lines.length; end++) {
      const l = lines[end]!;
      if (l.trim() && indent(l) <= base) { if (!/^\s*[}\])]/.test(l)) end--; break; }
    }
    end = Math.max(Math.min(end, lines.length - 1), at);
  } else end = Math.min(lines.length - 1, at + 15);
  if (end - start + 1 > maxLines) {
    const s = Math.max(start, at - Math.floor(maxLines / 2));
    return { start: s + 1, end: Math.min(end, s + maxLines - 1) + 1 };
  }
  return { start: start + 1, end: end + 1 };
}

export const snippet = (path: string, lines: string[], start: number, end: number, label: string): string =>
  `--- ${label}: ${path}:${start}-${end}\n${lines.slice(start - 1, end).map((l, i) => `${start + i}  ${l.slice(0, 240)}`).join('\n')}\n`;

/** The function or type each change sits in: when only a body changed, its callers still matter. */
export function owners(lines: string[] | undefined, hunks: Hunk[]): string[] {
  if (!lines) return [];
  const names = new Set<string>();
  for (const h of hunks) h.lines.forEach((l, i) => {
    if (l.kind === ' ') return;
    const at = l.new ?? h.lines.slice(i).find((x) => x.new)?.new ?? h.lines.slice(0, i).findLast((x) => x.new)?.new;
    const name = at && definedName(lines[enclosing(lines, at, 100_000).start - 1] ?? '');
    if (name) names.add(name);
  });
  return [...names].slice(0, 8);
}

/** Names this change defines, calls or renames, most telling first. */
export function changedSymbols(hunks: Hunk[], owners: string[] = [], extra = '', max = 14): string[] {
  const score = new Map<string, number>();
  const add = (name: string, points: number) => {
    if (name.length > 2 && !KEYWORDS.has(name)) score.set(name, (score.get(name) ?? 0) + points);
  };
  for (const name of owners) add(name, 5);
  for (const h of hunks) {
    const s = definedName(h.section);
    if (s) add(s, 4);
    for (const l of h.lines) {
      const name = definedName(l.text);
      if (name && l.kind !== ' ') add(name, 6);
      if (l.kind === ' ') continue;
      const code = l.text.replace(/\/\/.*$|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, ' ');
      for (const m of code.matchAll(IDENT)) add(m[0], code[m.index + m[0].length] === '(' ? 3 : /^[A-Z]/.test(m[0]) ? 2 : 0.5);
    }
  }
  for (const m of extra.matchAll(IDENT)) if (/[a-z][A-Z]|_|^[A-Z]/.test(m[0])) add(m[0], 3);
  return [...score].filter(([, s]) => s >= 1).sort((a, b) => b[1] - a[1]).slice(0, max).map(([n]) => n);
}

export interface Related { text: string; paths: Set<string> }

/** Names like SITE_OPEN tie code to config, scripts and other languages, usually with no definition to find. */
const SETTING = /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/;

/** Definitions first, then callers, until the token budget is used. */
export function related(files: Map<string, string>, symbols: string[], fromPath: string, budget: number, skip: Set<string> = new Set()): Related {
  const out: Related = { text: '', paths: new Set() };
  if (!symbols.length || budget <= 0) return out;
  const any = new RegExp(`(?<![\\w$])(${symbols.map((s) => s.replace(/\$/g, '\\$&')).join('|')})(?![\\w$])`, 'g');
  const defs = new Map<string, [string, number][]>(), uses = new Map<string, [string, number][]>();
  const fam = family(fromPath), dir = fromPath.slice(0, fromPath.lastIndexOf('/') + 1);
  const near = (p: string): number => p === fromPath ? 0 : p.startsWith(dir) ? 1 : p.split('/')[0] === fromPath.split('/')[0] ? 2 : 3;
  const split = new Map<string, string[]>();
  const settings = symbols.filter((n) => SETTING.test(n));
  const candidates = [...files.keys()].filter((p) => family(p) === fam || (settings.length > 0 && settings.some((n) => files.get(p)!.includes(n)))).sort((a, b) => near(a) - near(b) || a.localeCompare(b));
  for (const path of candidates) {
    const text = files.get(path)!;
    any.lastIndex = 0;
    if (!any.test(text)) continue;
    const lines = text.split('\n'); split.set(path, lines);
    lines.forEach((l, i) => {
      if (l.length > 2000) return;
      any.lastIndex = 0;
      for (const m of l.matchAll(any)) {
        const name = m[1]!;
        if (family(path) !== fam && !SETTING.test(name)) continue;
        const bucket = definedName(l) === name ? defs : uses;
        const list = bucket.get(name) ?? []; if (list.length < 12) list.push([path, i + 1]); bucket.set(name, list);
      }
    });
  }
  const shown = new Set<string>(skip);
  let left = budget;
  const emit = (path: string, start: number, end: number, label: string): boolean => {
    const lines = split.get(path)!;
    for (let n = start; n <= end; n++) if (!shown.has(`${path}:${n}`)) {
      const s = snippet(path, lines, start, end, label), cost = estimateTokens(s);
      if (cost > left) return false;
      left -= cost; out.text += s; out.paths.add(path);
      for (let k = start; k <= end; k++) shown.add(`${path}:${k}`);
      return true;
    }
    return true;
  };
  for (const s of symbols) {
    const list = defs.get(s) ?? [];
    if (list.length > 5) continue; // too common to say which one is meant
    for (const [path, line] of list.slice(0, 2)) {
      const b = enclosing(split.get(path)!, line, 40);
      emit(path, Math.min(b.start, line), Math.max(line, Math.min(b.end, line + 39)), `definition of ${s}`);
    }
  }
  for (const s of symbols) {
    const known = defs.get(s)?.length ?? 0;
    if ((known === 0 && !SETTING.test(s)) || known > 5) continue; // library name or too common
    for (const [path, line] of (uses.get(s) ?? []).slice(0, 4)) {
      const n = split.get(path)!.length;
      emit(path, Math.max(1, line - 4), Math.min(n, line + 4), `use of ${s}`);
    }
  }
  return out;
}

/** Whole enclosing functions for each hunk, then related code. */
export function contextFor(files: Map<string, string>, changed: { file: ChangedFile; hunks: Hunk[] }[], budget: number): Related {
  const out: Related = { text: '', paths: new Set() };
  let left = Math.floor(budget / 2);
  const shown = new Set<string>();
  for (const { file, hunks } of changed) {
    const lines = files.get(file.path)?.split('\n');
    if (!lines || file.status === 'added') continue;
    for (const h of hunks) {
      const at = h.lines.find((l) => l.kind !== ' ')?.new ?? h.newStart + Math.min(3, h.lines.length);
      const b = enclosing(lines, at);
      if (shown.has(`${file.path}:${b.start}`)) continue;
      const s = snippet(file.path, lines, b.start, b.end, 'code around the change'), cost = estimateTokens(s);
      if (cost > left) continue;
      left -= cost; out.text += s; out.paths.add(file.path);
      for (let n = b.start; n <= b.end; n++) shown.add(`${file.path}:${n}`);
    }
  }
  const rest = budget - estimateTokens(out.text), share = Math.floor(rest / Math.max(1, changed.length));
  for (const { file, hunks } of changed) {
    const r = related(files, changedSymbols(hunks, owners(files.get(file.path)?.split('\n'), hunks)), file.path, share, shown);
    out.text += r.text; r.paths.forEach((p) => out.paths.add(p));
  }
  return out;
}
