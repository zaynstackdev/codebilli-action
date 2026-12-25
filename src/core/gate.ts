import type { Anchored, Candidate, ChangedFile, DiffLine } from './types.ts';
import { squash } from './text.ts';

/** Ties a claim to one line this change added or removed, or says why it cannot. */
export function anchor(c: Candidate, files: ChangedFile[]): Anchored | string {
  const file = files.find((f) => f.path === c.path || f.oldPath === c.path);
  if (!file) return 'file_not_in_diff';
  if (!c.body.trim()) return 'empty_claim';
  const lines = file.hunks.flatMap((h) => h.lines);
  const changed = lines.filter((l) => l.kind !== ' ' && l.text.trim());
  const quotes = c.quote.split('\n').map(squash).filter((q) => q.length > 2);
  const start = c.line ?? 0, end = Math.max(start, Math.min(c.endLine ?? start, start + 60));
  const make = (l: DiffLine): Anchored => ({
    ...c, path: file.path, line: (l.kind === '+' ? l.new : l.old)!, side: l.kind === '+' ? 'RIGHT' : 'LEFT', lineText: l.text,
  });
  const inRange = changed.filter((l) => l.kind === '+' && l.new! >= start && l.new! <= end);
  const quoted = (l: DiffLine): boolean => quotes.some((q) => squash(l.text) === q);
  const exact = inRange.find(quoted);
  if (exact) return make(exact);
  // Right quote, wrong number: accept only when the quote points to a single changed line.
  const elsewhere = changed.filter(quoted);
  if (elsewhere.length === 1) return make(elsewhere[0]!);
  if (elsewhere.length > 1) {
    const near = elsewhere.map((l) => ({ l, d: Math.abs((l.new ?? l.old!) - start) })).sort((a, b) => a.d - b.d);
    if (near[0]!.d <= 10 && near[0]!.d < near[1]!.d) return make(near[0]!.l);
  }
  if (inRange.length) return make(inRange[0]!);
  // The claim points at surviving code next to a removed line: the removal is the change.
  if (start) for (const h of file.hunks) {
    const at = h.lines.findIndex((l) => l.kind === ' ' && l.new! >= start && l.new! <= end);
    if (at < 0) continue;
    const near = h.lines.slice(Math.max(0, at - 3), at + (end - start) + 4).find((l) => l.kind === '-' && l.text.trim());
    if (near) return make(near);
  }
  return 'not_on_a_changed_line';
}

/** Is this quote really in the text the verifier was shown? */
export function quoteExists(quote: string, text: string | undefined): boolean {
  const q = squash(quote);
  return text !== undefined && q.length >= 6 && squash(text).includes(q);
}
