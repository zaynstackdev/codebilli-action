import type { Finding, ReviewResult } from './types.ts';
import { trouble } from './engine.ts';
import { codeSpan, safeMarkdown } from './text.ts';

const REASONS: Record<string, string> = {
  agent_stopped_early: 'the engine stopped before looking at everything',
  spend_cap: 'the spending cap was reached', diff_too_large: 'the diff is larger than the limit', repository_partly_read: 'the repository could not be read in full',
  candidates_not_checked: 'some possible problems were not checked',
};
const WHY: Record<string, string> = {
  refused: 'the model provider refused the key. Check it on the Keys page in Codebilli',
  limit: 'the model provider says the limit is reached. Try again later, or add another key or a fallback model',
  denied: 'the model provider does not let this key use the model', missing: 'the model provider does not have this model any more. Choose another one', down: 'the model provider did not answer. Try again later',
};
/** The same reasons for people who run Codebilli themselves: they have no Keys page and no fallback models. */
const SELF: Record<string, string> = {
  refused: 'the model provider refused the key. Check the secret in your repository settings', limit: 'the model provider says the limit is reached. Try again later',
  denied: WHY.denied!, missing: WHY.missing!, down: WHY.down!,
};
const failure = (code: string, what: string, self: boolean): string => {
  if (/http_?402$/.test(code)) return `the model provider says the account has no credit. Add credit there${self ? '' : ', or add another key or a fallback model'}`;
  const why = trouble(code); return why ? (self ? SELF : WHY)[why]! : `${what} (${code})`;
};
/** A code in words for the comment on GitHub. Codes only ever come from us, so nothing here can quote the code under review. */
export const explain = (code: string, self = false): string => REASONS[code] ?? (code.startsWith('finder:') ? failure(code.slice(7), 'a review call failed', self) : code.startsWith('verifier:') ? failure(code.slice(9), 'a check failed', self) : code);

export const findingMarker = (f: Finding): string => `<!-- codebilli:finding=${f.fingerprint} -->`;
export const reviewMarker = (sha: string): string => `<!-- codebilli:review=${sha} -->`;
export const SUMMARY_MARKER = '<!-- codebilli:summary -->';

export function renderFinding(f: Finding): string {
  return `**${f.severity.toUpperCase()}: ${safeMarkdown(f.title, 120)}**\n\n${safeMarkdown(f.failure)}\n\nCode path: ${safeMarkdown(f.codePath, 400)}\n\nEvidence: ${codeSpan(f.evidence.quote)} in ${codeSpan(f.evidence.path)}\n\n${findingMarker(f)}`;
}
export function renderSummary(r: ReviewResult, sha: string, models: string, self = false): string {
  const full = !r.incomplete.length, count = r.findings.length;
  const head = count ? `**${count} confirmed problem${count > 1 ? 's' : ''}.**`
    : !r.reviewedFiles.length && !full ? '**Not reviewed.**'
    : !r.reviewedFiles.length ? '**Nothing to review:** no code files changed.'
    : full ? '**No confirmed problems.** This is not proof that there are none.' : '**No confirmed problems in the part that was reviewed.**';
  const skipped = r.skippedFiles.filter((f) => f.reason === 'not fully reviewed');
  return [
    SUMMARY_MARKER, `### Codebilli review of ${sha.slice(0, 7)}`, '', head,
    ...r.findings.map((f) => `- ${f.severity.toUpperCase()} ${codeSpan(`${f.path}:${f.line}`)} ${safeMarkdown(f.title, 120)}`), '',
    ...(full ? [] : [`**Incomplete:** ${[...new Set(r.incomplete.map((c) => explain(c, self)))].map((t) => safeMarkdown(t, 200)).join('; ')}.`, '']),
    ...(skipped.length ? [`Not fully reviewed: ${skipped.slice(0, 10).map((f) => codeSpan(f.path)).join(', ')}${skipped.length > 10 ? ` and ${skipped.length - 10} more` : ''}.`, ''] : []),
    `<sub>${r.reviewedFiles.length} files reviewed, ${r.skippedFiles.length - skipped.length} skipped. ${models}. About $${(r.costMicroUsd / 1e6).toFixed(4)}, ${Math.round(r.ms / 1000)} s.</sub>`,
  ].join('\n');
}
