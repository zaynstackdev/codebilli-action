/** Replaces recognisable credentials before any text reaches a model. Line count never changes. */
const PATTERNS: [string, RegExp][] = [
  ['private-key', /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g],
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/g],
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ['openrouter-key', /\bsk-or-v1-[a-f0-9]{32,}/g],
  ['api-key', /\bsk[-_](?:live_|test_|proj-)?[A-Za-z0-9_-]{24,}/g],
  ['aws-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g],
  ['google-key', /\bAIza[A-Za-z0-9_-]{35}/g],
  ['slack-token', /\bxox[abprs]-[A-Za-z0-9-]{10,}/g],
  ['webhook-secret', /\bwhsec_[A-Za-z0-9+/=_-]{16,}/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g],
  ['url-password', /(?<=:\/\/[^\s:/@]{1,60}:)[^\s@/]{6,}(?=@)/g],
  ['assigned-secret', /(?<=\b[A-Za-z0-9_]{0,40}(?:SECRET|TOKEN|PASSWORD|API_?KEY|PRIVATE_KEY)[A-Za-z0-9_]{0,20}["']?\s{0,3}[:=]\s{0,3}["'])[A-Za-z0-9+/=_.-]{20,}(?=["'])/gi],
];
export function redact(text: string): { text: string; found: string[] } {
  const found: string[] = [];
  let out = text;
  for (const [name, re] of PATTERNS) {
    out = out.replace(re, (hit) => {
      found.push(name);
      return `[REDACTED ${name}]${'\n'.repeat(hit.split('\n').length - 1)}`;
    });
  }
  return { text: out, found };
}
