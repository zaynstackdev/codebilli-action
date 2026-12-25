/** `.codebilli.json` and CLAUDE.md, always read from the base branch. */
export interface RepoConfig { enabled: boolean; ignore: string[]; rules: string[]; minSeverity?: 'low' | 'medium' | 'high' | 'critical'; maxComments?: number }

export function parseRepoConfig(text: string | null): { config: RepoConfig; error: boolean } {
  const base: RepoConfig = { enabled: true, ignore: [], rules: [] };
  if (!text) return { config: base, error: false };
  try {
    const o = JSON.parse(text) as Record<string, unknown>;
    const strings = (v: unknown): string[] => Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.slice(0, 500)).slice(0, 50) : [];
    if (o.enabled === false) base.enabled = false;
    base.ignore = strings(o.ignore); base.rules = strings(o.rules);
    if (['low', 'medium', 'high', 'critical'].includes(o.minSeverity as string)) base.minSeverity = o.minSeverity as RepoConfig['minSeverity'];
    if (Number.isInteger(o.maxComments)) base.maxComments = Math.min(10, Math.max(1, o.maxComments as number));
    return { config: base, error: false };
  } catch { return { config: base, error: true }; }
}
/** CLAUDE.md files that apply to the changed paths: the root, then the closest folders. */
export function rulePaths(changed: string[], max = 4): string[] {
  const out = ['CLAUDE.md'], count = new Map<string, number>();
  for (const p of changed) { const parts = p.split('/').slice(0, -1); for (let i = 1; i <= Math.min(parts.length, 3); i++) { const d = parts.slice(0, i).join('/'); count.set(d, (count.get(d) ?? 0) + 1); } }
  for (const [d] of [...count].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length).slice(0, max - 1)) out.push(`${d}/CLAUDE.md`);
  return out;
}
export async function loadRules(changed: string[], read: (path: string) => Promise<string | null>, extra: string[]): Promise<string> {
  const docs = await Promise.all(rulePaths(changed).map(async (p) => [p, await read(p)] as const));
  return [...(extra.length ? [`Rules from .codebilli.json:\n${extra.map((r) => `- ${r}`).join('\n')}`] : []),
    ...docs.filter(([, t]) => t).map(([p, t]) => `${p}:\n${t!.slice(0, 4000)}`)].join('\n\n').slice(0, 10_000);
}
