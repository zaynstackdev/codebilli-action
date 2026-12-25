import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';

export interface Seen { method: string; path: string; headers: IncomingMessage['headers']; body: any }
export interface Fake { url: string; seen: Seen[]; close(): Promise<void> }
type Answer = { status?: number; json?: unknown; text?: string; bytes?: Buffer; headers?: Record<string, string> };

export async function serve(handler: (s: Seen) => Answer | Promise<Answer>): Promise<Fake> {
  const seen: Seen[] = [];
  const server: Server = createServer(async (req, res) => {
    const parts: Buffer[] = []; for await (const c of req) parts.push(c as Buffer);
    const raw = Buffer.concat(parts).toString(); let body: any = raw; try { body = JSON.parse(raw); } catch { /* text */ }
    const s = { method: req.method!, path: req.url!, headers: req.headers, body }; seen.push(s);
    const a = await handler(s), out = a.bytes ?? Buffer.from(a.text ?? JSON.stringify(a.json ?? {}));
    res.writeHead(a.status ?? 200, { 'content-type': a.json !== undefined ? 'application/json' : 'text/plain', ...a.headers }); res.end(out);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, close: () => new Promise((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

/** Everything the model was sent, whichever provider's format it came in. */
export const promptOf = (s: Seen): string => JSON.stringify(s.body).replace(/\\n/g, '\n').replace(/\\"/g, '"');

/** Wraps an answer in the real response format of the provider whose path was called. */
export function llmReply(s: Seen, text: string, usage = { input: 1000, output: 200 }, stopped = false): Answer {
  if (s.path === '/v1/messages') return { json: { id: 'm', type: 'message', role: 'assistant', model: s.body.model, stop_reason: stopped ? 'max_tokens' : 'end_turn', content: [{ type: 'thinking', thinking: '', signature: 'x' }, { type: 'text', text }], usage: { input_tokens: usage.input, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: usage.output } } };
  if (s.path === '/v1/responses') return { json: { id: 'r', status: stopped ? 'incomplete' : 'completed', incomplete_details: stopped ? { reason: 'max_output_tokens' } : null, output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text }] }], usage: { input_tokens: usage.input, input_tokens_details: { cached_tokens: 0 }, output_tokens: usage.output } } };
  if (s.path.endsWith('chat/completions')) return { json: { id: 'c', object: 'chat.completion', created: 1, model: s.body.model, choices: [{ index: 0, finish_reason: stopped ? 'length' : 'stop', message: { role: 'assistant', content: text } }], usage: { prompt_tokens: usage.input, completion_tokens: usage.output, total_tokens: usage.input + usage.output } } };
  if (s.path.includes(':generateContent')) return { json: { candidates: [{ index: 0, finishReason: stopped ? 'MAX_TOKENS' : 'STOP', content: { role: 'model', parts: [{ text }] } }], usageMetadata: { promptTokenCount: usage.input, candidatesTokenCount: usage.output, totalTokenCount: usage.input + usage.output } } };
  return { status: 404, json: { error: `no fake for ${s.path}` } };
}

export function prAgentYaml(issues: { file: string; header: string; content: string; line: number; code?: string }[]): string {
  if (!issues.length) return 'review:\n  key_issues_to_review: []\n';
  return `review:\n  key_issues_to_review:\n${issues.map((i) => `    - relevant_file: |\n        ${i.file}\n      issue_header: |\n        ${i.header}\n      issue_content: |\n        ${i.content}\n      start_line: ${i.line}\n      end_line: ${i.line}\n${i.code ? `      existing_code: |\n        ${i.code}\n` : ''}      confidence: 9\n`).join('')}`;
}

/** The two GitHub answers `GitHub.code` reads. */
export function codeAnswer(s: Seen, files: Record<string, string>): Answer | null {
  const id = (p: string) => createHash('sha1').update(p).digest('hex');
  if (s.path.includes('/git/trees/')) return { json: { truncated: false, tree: Object.entries(files).map(([path, t]) => ({ path, type: 'blob', mode: '100644', sha: id(path), size: Buffer.byteLength(t) })) } };
  if (s.path !== '/graphql') return null;
  const byId = new Map(Object.entries(files).map(([p, t]) => [id(p), t]));
  return { json: { data: { repository: Object.fromEntries([...String(s.body.query).matchAll(/(f\d+):object\(oid:"(\w+)"\)/g)].map((m) => [m[1], { text: byId.get(m[2]!) ?? null, isTruncated: false }])) } } };
}
