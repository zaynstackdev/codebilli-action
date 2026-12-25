export const bytes = (s: string): number => new TextEncoder().encode(s).length;
/** Typical size, for packing prompts. */
export const estimateTokens = (s: string): number => Math.ceil(bytes(s) / 3);
/** Pessimistic size, for reserving money. Real code runs at about 2.5 to 4 bytes a token. */
export const worstTokens = (s: string): number => Math.ceil(bytes(s) / 2);
export const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Do two claims talk about the same thing? Shared words, so that two different bugs on neighbouring lines both live. */
export function alike(a: string, b: string): boolean {
  const words = (s: string) => new Set((s.toLowerCase().match(/[a-z_][a-z0-9_]{3,}/g) ?? []));
  const x = words(a), y = words(b); if (!x.size || !y.size) return true;
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / Math.min(x.size, y.size) >= 0.4;
}

export async function sha256(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Model text goes into a GitHub comment: no HTML, links, images, mentions or issue references. */
export function safeMarkdown(text: string, max = 700): string {
  let t = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim();
  if (t.length > max) t = `${t.slice(0, max - 1).trimEnd()}…`;
  t = t.replace(/`{2,}/g, '`');
  if ((t.split('`').length - 1) % 2) t = t.replace(/`/g, "'");
  return t.split('`').map((part, i) => i % 2 ? part : part
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/[[\]]/g, '\\$&').replace(/@/g, '@\u200b')
    .replace(/#(?=\d)/g, '#\u200b').replace(/:\/\//g, ':\u200b//').replace(/\bwww\./gi, 'www\u200b.')).join('`');
}
/** For a verbatim quote shown in a code span. */
export const codeSpan = (text: string, max = 160): string => `\`${squash(text).replace(/`/g, "'").slice(0, max)}\``;
