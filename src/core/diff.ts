import type { ChangedFile, DiffLine, Hunk } from './types.ts';

function unquote(path: string): string {
  if (!path.startsWith('"')) return path.replace(/\t.*$/, '');
  const bytes: number[] = [];
  const body = path.slice(1, path.lastIndexOf('"'));
  const simple: Record<string, number> = { n: 10, t: 9, r: 13, '"': 34, '\\': 92 };
  for (let i = 0; i < body.length; i++) {
    if (body[i] !== '\\') { bytes.push(...new TextEncoder().encode(body[i]!)); continue; }
    const octal = /^[0-3][0-7]{2}/.exec(body.slice(i + 1));
    if (octal) { bytes.push(parseInt(octal[0], 8)); i += 3; }
    else { bytes.push(simple[body[i + 1]!] ?? body.charCodeAt(i + 1)); i++; }
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
const strip = (p: string): string => { const u = unquote(p); return u === '/dev/null' ? '' : u.replace(/^[ab]\//, ''); };

/** Reads hunks by their declared length, so a removed line that looks like a header stays a line. */
export function parseDiff(text: string): ChangedFile[] {
  const lines = text.split('\n');
  const files: ChangedFile[] = [];
  let file: ChangedFile | null = null;
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line.startsWith('diff --git ')) {
      file = { path: '', oldPath: '', status: 'modified', hunks: [] };
      const same = /^diff --git a\/(.+) b\/\1$/.exec(line);
      if (same) file.path = file.oldPath = same[1]!;
      files.push(file);
    } else if (line.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ')) {
      if (!file || file.hunks.length) { file = { path: '', oldPath: '', status: 'modified', hunks: [] }; files.push(file); }
      const from = strip(line.slice(4)), to = strip(lines[i + 1]!.slice(4));
      if (!from) file.status = 'added';
      if (!to) file.status = 'deleted';
      file.oldPath = from || to; file.path = to || from;
      i += 2; continue;
    } else if (file && line.startsWith('new file mode')) file.status = 'added';
    else if (file && line.startsWith('deleted file mode')) file.status = 'deleted';
    else if (file && line.startsWith('rename from ')) { file.status = 'renamed'; file.oldPath = unquote(line.slice(12)); }
    else if (file && line.startsWith('rename to ')) file.path = unquote(line.slice(10));
    else if (file && line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/.exec(line);
      if (m) {
        let oldNo = +m[1]!, newNo = +m[3]!, oldLeft = +(m[2] ?? 1), newLeft = +(m[4] ?? 1);
        const hunk: Hunk = { oldStart: oldNo, newStart: newNo, section: m[5]!, lines: [] };
        i++;
        while (i < lines.length && (oldLeft > 0 || newLeft > 0)) {
          const raw = lines[i]!; const kind = raw[0];
          if (kind === '\\') { i++; continue; }
          const out: DiffLine = { kind: ' ', text: raw.slice(1).replace(/\r$/, '') };
          if (kind === '+') { out.kind = '+'; out.new = newNo++; newLeft--; }
          else if (kind === '-') { out.kind = '-'; out.old = oldNo++; oldLeft--; }
          else if (kind === ' ' || raw === '' || raw === '\r') { out.old = oldNo++; out.new = newNo++; oldLeft--; newLeft--; }
          else break;
          hunk.lines.push(out); i++;
        }
        file.hunks.push(hunk);
        continue;
      }
    }
    i++;
  }
  return files.filter((f) => f.path);
}

export function toUnified(file: ChangedFile, hunks: Hunk[] = file.hunks): string {
  const from = file.status === 'added' ? '/dev/null' : `a/${file.oldPath}`;
  const to = file.status === 'deleted' ? '/dev/null' : `b/${file.path}`;
  const mode = file.status === 'added' ? 'new file mode 100644\n' : file.status === 'deleted' ? 'deleted file mode 100644\n' : '';
  const body = hunks.map((h) => {
    const olds = h.lines.filter((l) => l.kind !== '+').length, news = h.lines.filter((l) => l.kind !== '-').length;
    return `@@ -${h.oldStart},${olds} +${h.newStart},${news} @@${h.section ? ` ${h.section}` : ''}\n${h.lines.map((l) => l.kind + l.text).join('\n')}\n`;
  }).join('');
  return `diff --git a/${file.oldPath} b/${file.path}\n${mode}--- ${from}\n+++ ${to}\n${body}`;
}

/** Diff with explicit line numbers for our own prompts. */
export function toNumbered(file: ChangedFile, hunks: Hunk[] = file.hunks): string {
  return `FILE ${file.path} (${file.status})\n` + hunks.map((h) =>
    `@@ ${h.section}\n` + h.lines.map((l) => l.kind === '-' ? `old ${l.old} - ${l.text}` : `${l.new} ${l.kind} ${l.text}`).join('\n')).join('\n');
}
