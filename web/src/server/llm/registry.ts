import { MockProvider, xaiFromEnv } from './providers.js';
import type { LLMProvider } from './types.js';

type Slot = 'LLM_PROVIDER' | 'EMBEDDING_PROVIDER';

/** 错误只含变量名。deepseek / bridge 不能做向量，直接拒绝。其它未注册名字为 provider_not_available。 */
function registered(variable: Slot, name: string): 'xai' | 'mock' {
  if (variable === 'EMBEDDING_PROVIDER' && (name === 'deepseek' || name === 'bridge')) {
    throw new Error('EMBEDDING_PROVIDER rejected');
  }
  if (name === 'xai' || name === 'mock') return name;
  throw new Error(`${variable} provider_not_available`);
}

/** LLM_PROVIDER 与 EMBEDDING_PROVIDER，缺省 xai。本批只注册 xai 和 mock。两槽都走 xai 时共用一个实例。 */
export function resolveProviders(env: Record<string, string | undefined> = process.env): {
  chat: LLMProvider;
  embed: LLMProvider;
} {
  const chatKind = registered('LLM_PROVIDER', env['LLM_PROVIDER'] ?? 'xai');
  const embedKind = registered('EMBEDDING_PROVIDER', env['EMBEDDING_PROVIDER'] ?? 'xai');
  let shared: LLMProvider | undefined;
  const xai = () => (shared ??= xaiFromEnv(env));
  return {
    chat: chatKind === 'mock' ? new MockProvider() : xai(),
    embed: embedKind === 'mock' ? new MockProvider() : xai(),
  };
}
