import { SupabaseBridgeRepo } from '../bridge/repo.js';
import { getServiceClient } from '../db/supabase.js';
import { MockProvider, xaiFromEnv } from './providers.js';
import { BridgeProvider } from './providers/bridge.js';
import { DeepSeekProvider } from './providers/deepseek.js';
import { OpenAIProvider } from './providers/openai.js';
import type { LLMProvider } from './types.js';

type Slot = 'LLM_PROVIDER' | 'EMBEDDING_PROVIDER';
type Kind = 'xai' | 'openai' | 'deepseek' | 'bridge' | 'mock';
type Env = Record<string, string | undefined>;

/** 与 required-env.ts 的 #566 前缀相同。错误只拼变量名。 */
const MISSING_PREFIX = 'Missing required environment variables: ';

const CHAT_KINDS = new Set<Kind>(['xai', 'openai', 'deepseek', 'bridge', 'mock']);
const EMBED_KINDS = new Set<Kind>(['xai', 'openai', 'mock']);

function blank(value: string | undefined): boolean {
  return value === undefined || value.trim() === '';
}

function isKind(name: string): name is Kind {
  return CHAT_KINDS.has(name as Kind);
}

/**
 * 错误只含变量名。deepseek / bridge 不能做向量。
 * openai 向量由适配器固定为 OPENAI_EMBEDDING_DIMENSIONS（1024），这里只放行名字。
 * 其它未注册名字为 provider_not_available。
 */
function registered(variable: Slot, name: string): Kind {
  if (variable === 'EMBEDDING_PROVIDER' && (name === 'deepseek' || name === 'bridge')) {
    throw new Error('EMBEDDING_PROVIDER rejected');
  }
  if (isKind(name) && (variable === 'LLM_PROVIDER' || EMBED_KINDS.has(name))) return name;
  throw new Error(`${variable} provider_not_available`);
}

/** 缺失或只含空白则抛变量名。返回原文字，不 trim，避免把密钥写进错误。 */
function requireText(env: Env, name: string): string {
  const raw = env[name];
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error(MISSING_PREFIX + name);
  return raw;
}

/**
 * LLM_PROVIDER 与 EMBEDDING_PROVIDER，缺省 xai。
 * 对话接受 xai / openai / deepseek / bridge / mock。向量接受 xai / openai / mock。
 * 两槽选择同一个名字时共用一个实例。模型名不在这里写死：openai / deepseek 只把 env 交给适配器，
 * 由适配器读 <PROVIDER>_MODEL_STANDARD / _STRONG，缺省用各自常量。
 * bridge 用 SupabaseBridgeRepo（service role）。缺 LLM_BRIDGE_TOKEN 时与 #566 一样只报变量名。
 */
export function resolveProviders(env: Env = process.env): {
  chat: LLMProvider;
  embed: LLMProvider;
} {
  const chatKind = registered('LLM_PROVIDER', env['LLM_PROVIDER'] ?? 'xai');
  const embedKind = registered('EMBEDDING_PROVIDER', env['EMBEDDING_PROVIDER'] ?? 'xai');
  let sharedXai: LLMProvider | undefined;
  let sharedOpenAI: LLMProvider | undefined;
  let sharedMock: LLMProvider | undefined;
  const xai = () => (sharedXai ??= xaiFromEnv(env));
  const openai = () =>
    (sharedOpenAI ??= new OpenAIProvider(requireText(env, 'OPENAI_API_KEY'), { env }));
  const mock = () => (sharedMock ??= new MockProvider());
  const build = (kind: Kind): LLMProvider => {
    if (kind === 'xai') return xai();
    if (kind === 'openai') return openai();
    if (kind === 'mock') return mock();
    if (kind === 'deepseek')
      return new DeepSeekProvider(requireText(env, 'DEEPSEEK_API_KEY'), { env });
    if (blank(env['LLM_BRIDGE_TOKEN'])) throw new Error(MISSING_PREFIX + 'LLM_BRIDGE_TOKEN');
    return new BridgeProvider({ repo: new SupabaseBridgeRepo(getServiceClient(env)) });
  };
  return { chat: build(chatKind), embed: build(embedKind) };
}
