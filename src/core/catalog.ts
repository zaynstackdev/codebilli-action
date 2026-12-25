/**
 * The model companies a key can come from. The first five have their own code (src/providers). All others speak
 * the OpenAI chat format and only need an address. From ModelGate's list, each address asked on 2026-12-23.
 * Left out: subscription plans sold for coding tools, programs on your own computer, and addresses that moved.
 * A customer can add a server of their own too, under the rules of `publicBase`.
 */
export const NATIVE = ['anthropic', 'openai', 'gemini', 'deepseek', 'openrouter'] as const;
export interface Compatible { id: string; name: string; base: string; site: string; prefix: string; logo: string }
const row = (id: string, name: string, base: string, site: string, prefix = '', logo = ''): Compatible => ({ id, name, base, site, prefix, logo });
export const COMPATIBLE: readonly Compatible[] = [
  row('tokenharbor', 'Token Harbor', 'https://tokenharbor.ai/v1', 'https://tokenharbor.ai/dashboard/api-keys', 'thk_'),
  row('groq', 'Groq', 'https://api.groq.com/openai/v1', 'https://console.groq.com/keys', 'gsk_', 'groq'),
  row('nvidia', 'NVIDIA NIM', 'https://integrate.api.nvidia.com/v1', 'https://build.nvidia.com/settings/api-keys', 'nvapi-', 'nvidia-color'),
  row('xai', 'xAI (Grok)', 'https://api.x.ai/v1', 'https://console.x.ai/team/default/api-keys', 'xai-', 'xai'),
  row('mistral', 'Mistral', 'https://api.mistral.ai/v1', 'https://console.mistral.ai/', '', 'mistral-color'),
  row('codestral', 'Mistral Codestral', 'https://codestral.mistral.ai/v1', 'https://console.mistral.ai/', '', 'mistral-color'),
  row('cerebras', 'Cerebras', 'https://api.cerebras.ai/v1', 'https://cloud.cerebras.ai/', 'csk-', 'cerebras-color'),
  row('together', 'Together AI', 'https://api.together.ai/v1', 'https://api.together.ai/settings/api-keys', '', 'together-color'),
  row('fireworks', 'Fireworks AI', 'https://api.fireworks.ai/inference/v1', 'https://fireworks.ai/account/api-keys', '', 'fireworks-color'),
  row('deepinfra', 'DeepInfra', 'https://api.deepinfra.com/v1/openai', 'https://deepinfra.com/dash/api_keys', '', 'deepinfra-color'),
  row('siliconflow', 'SiliconFlow', 'https://api.siliconflow.com/v1', 'https://cloud.siliconflow.com/account/ak', '', 'siliconcloud-color'),
  row('novita', 'Novita AI', 'https://api.novita.ai/openai/v1', 'https://novita.ai/settings/key-management', '', 'novita-color'),
  row('huggingface', 'Hugging Face', 'https://router.huggingface.co/v1', 'https://huggingface.co/settings/tokens', 'hf_', 'huggingface-color'),
  row('kimi', 'Kimi API', 'https://api.moonshot.ai/v1', 'https://platform.moonshot.ai/console/api-keys', '', 'kimi-color'),
  row('minimax', 'MiniMax', 'https://api.minimax.io/v1', 'https://platform.minimax.io/user-center/basic-information/interface-key', '', 'minimax-color'),
  row('zai', 'Z.ai API', 'https://api.z.ai/api/paas/v4', 'https://z.ai/manage-apikey/apikey-list', '', 'zai'),
  row('alibaba', 'Alibaba Cloud (Qwen)', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'https://www.alibabacloud.com/help/en/model-studio/get-api-key', '', 'alibabacloud-color'),
  row('cohere', 'Cohere', 'https://api.cohere.ai/compatibility/v1', 'https://dashboard.cohere.com/api-keys', '', 'cohere-color'),
  row('sambanova', 'SambaNova', 'https://api.sambanova.ai/v1', 'https://cloud.sambanova.ai/apis', '', 'sambanova-color'),
  row('nebius', 'Nebius Token Factory', 'https://api.tokenfactory.nebius.com/v1', 'https://tokenfactory.nebius.com/project/api-keys', '', 'nebius'),
  row('vercel', 'Vercel AI Gateway', 'https://ai-gateway.vercel.sh/v1', 'https://vercel.com/docs/ai-gateway/models-and-providers', '', 'vercel'),
  row('bedrock', 'Amazon Bedrock', 'https://bedrock-mantle.us-east-1.api.aws/v1', 'https://console.aws.amazon.com/bedrock/', '', 'bedrock-color'),
  row('ollama', 'Ollama Cloud', 'https://ollama.com/v1', 'https://ollama.com/settings/keys', '', 'ollama'),
  row('opencode', 'OpenCode Zen', 'https://opencode.ai/zen/v1', 'https://opencode.ai/auth'),
  row('kilo', 'Kilo.ai', 'https://api.kilo.ai/api/gateway', 'https://kilo.ai'),
  row('chutes', 'Chutes', 'https://llm.chutes.ai/v1', 'https://chutes.ai/docs/getting-started/authentication'),
  row('featherless', 'Featherless AI', 'https://api.featherless.ai/v1', 'https://featherless.ai/account/api-keys'),
  row('scaleway', 'Scaleway', 'https://api.scaleway.ai/v1', 'https://console.scaleway.com/iam/api-keys'),
  row('zenmux', 'ZenMux', 'https://zenmux.ai/api/v1', 'https://zenmux.ai/platform/pay-as-you-go'),
  row('wandb', 'W&B Inference', 'https://api.inference.wandb.ai/v1', 'https://wandb.ai/settings'),
  row('wafer', 'Wafer', 'https://pass.wafer.ai/v1', 'https://wafer.ai/'),
  row('tokenrouter', 'TokenRouter', 'https://api.tokenrouter.com/v1', 'https://www.tokenrouter.com/'),
  row('nararoute', 'NaraRoute', 'https://router.bynara.id/v1', 'https://router.bynara.id/'),
  row('poolside', 'Poolside AI', 'https://inference.poolside.ai/v1', 'https://platform.poolside.ai/'),
  row('llm7', 'LLM7.io', 'https://api.llm7.io/v1', 'https://dash.llm7.io/'),
  row('experiential', 'Experiential Labs', 'https://api.experientiallabs.ai/v1', 'https://platform.experientiallabs.ai/'),
  row('cheaperinference', 'Cheaper Inference', 'https://api.cheaperinference.com/v1', 'https://cheaperinference.com/signup'),
  row('orcarouter', 'OrcaRouter', 'https://api.orcarouter.ai/v1', 'https://www.orcarouter.ai/'),
  row('atlas', 'Atlas Cloud', 'https://api.atlascloud.ai/v1', 'https://console.atlascloud.ai/api-keys'),
  row('xkiro', 'xKiro', 'https://api.xkiro.com/v1', 'https://xkiro.com/'),
  row('opper', 'Opper', 'https://api.opper.ai/v3/compat', 'https://platform.opper.ai/'),
  row('agnes', 'Agnes AI', 'https://apihub.agnes-ai.com/v1', 'https://agnes-ai.com/'),
];
const BY_ID = new Map(COMPATIBLE.map((c) => [c.id, c]));
export const compatible = (id: string): Compatible | undefined => BY_ID.get(id);
/** A customer's own server. The id is made from its address, and the key is locked to the id: it can't end up at another address. */
export const isCustom = (id: string): boolean => /^custom-[0-9a-f]{16}$/.test(id);
export async function customId(base: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(base)));
  return `custom-${[...h.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}
/** Takes the address in one spelling, or null: https, a public name, nothing hidden in it. */
export function publicBase(text: string): string | null {
  let u: URL; try { u = new URL(text.trim()); } catch { return null; }
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash || text.length > 200) return null;
  // The URL parser has already turned 0x7f.1 and the like into plain numbers.
  if (!/^(?=.{4,100}$)([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/.test(host)) return null;
  if (/(^|\.)(localhost|local|internal|intranet|lan|home|corp|private|arpa|test|example|invalid|onion|codebilli\.com)$/.test(host)) return null;
  const path = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|models)$/, '');
  return /^[\w./~-]*$/.test(path) && !path.includes('..') && !path.includes('//') ? `https://${host}${path}` : null;
}
/** Everything that speaks the plain OpenAI chat format. */
export const isPlain = (id: string): boolean => BY_ID.has(id) || isCustom(id);
export const isProvider = (id: string): boolean => isCustom(id) || BY_ID.has(id) || (NATIVE as readonly string[]).includes(id);
