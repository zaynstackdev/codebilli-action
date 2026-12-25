const LOCK = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.ya?ml|bun\.lockb?|Cargo\.lock|Package\.resolved|Podfile\.lock|Gemfile\.lock|poetry\.lock|uv\.lock|composer\.lock|go\.sum|gradle\.lockfile|deno\.lock|skills-lock\.json)$/;
const GENERATED = /(^|\/)(node_modules|vendor|dist|build|out|coverage|\.next|\.open-next|\.wrangler|DerivedData|Pods|__snapshots__)\/|\.(min\.(js|css)|map|snap|pbxproj|xcscheme|pb\.go|g\.dart|generated\.\w+)$|(^|\/)(worker-configuration\.d\.ts|next-env\.d\.ts)$/;
const SENSITIVE = /(^|\/)(\.env($|\.)|\.dev\.vars|\.secrets\/|id_(rsa|ed25519)|credentials\.json|\.netrc|\.npmrc)|\.(pem|p8|p12|key|keystore|jks|mobileprovision|cer)$/i;
const SAFE_EXAMPLE = /\.(example|sample|template)$/;
export const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|vue|svelte|astro|swift|m|mm|h|hpp|c|cc|cpp|kt|kts|java|scala|rs|go|py|rb|php|cs|dart|gd|gdshader|lua|sh|bash|zsh|sql|toml|ya?ml|json|jsonc|html|css|scss|graphql|proto|gradle|tf|plist|entitlements)$|(^|\/)(Dockerfile|Makefile|Fastfile)$/i;

function globRegex(glob: string): RegExp {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') { out += glob[i + 2] === '/' ? '(?:[^/]+/)*' : '.*'; i += glob[i + 2] === '/' ? 2 : 1; }
    else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else out += c.replace(/[.+^${}()|[\]\\]/, '\\$&');
  }
  return new RegExp(`^${out}$`);
}
/** Returns why a file is not reviewed, or null when it is. */
export function skipReason(path: string, ignore: string[] = []): string | null {
  if (SENSITIVE.test(path) && !SAFE_EXAMPLE.test(path)) return 'secret file';
  if (LOCK.test(path)) return 'lock file';
  if (GENERATED.test(path)) return 'generated';
  if (!CODE.test(path)) return 'not code';
  if (ignore.some((g) => globRegex(g).test(path))) return 'ignored by config';
  return null;
}
