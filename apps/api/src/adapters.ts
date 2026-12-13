/**
 * Builds provider adapters from catalog entries. The only place that knows
 * which adapter class serves which provider.
 */
import type { ProviderAdapter, ProviderConnection } from '@jarvis/contracts';
import { AnthropicAdapter, ClaudeCodeAdapter, GeminiAdapter, OpenAiCompatibleAdapter } from '@jarvis/ai-provider-manager';
import type { AdapterFactory } from './services.ts';
import { LazyLocalAdapter, type LocalModels } from './local-models.ts';

/** `local` is the on-demand llama.cpp setup; without it the llama.cpp provider is a plain OpenAI-style server. */
export function makeAdapterFactory(local?: LocalModels): AdapterFactory {
  return {
    create(connection: ProviderConnection, opts): ProviderAdapter {
      const adapter = baseFactory.create(connection, opts);
      return local && connection.providerId === 'llamacpp' ? new LazyLocalAdapter(adapter, local) : adapter;
    },
  };
}

const baseFactory: AdapterFactory = {
  create(connection: ProviderConnection, opts): ProviderAdapter {
    switch (opts.adapter) {
      case 'anthropic':
        if (!opts.apiKey) throw new Error('Anthropic connection has no credential');
        return new AnthropicAdapter({ apiKey: opts.apiKey, ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}) });
      case 'gemini':
        if (!opts.apiKey) throw new Error('Gemini connection has no credential');
        return new GeminiAdapter({ apiKey: opts.apiKey, ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}) });
      case 'claude_code':
        return new ClaudeCodeAdapter(); // the owner's own logged-in CLI; no credential (ADR-0010)
      case 'openai_compatible':
        return new OpenAiCompatibleAdapter({ providerId: connection.providerId, ...(opts.apiKey ? { apiKey: opts.apiKey } : {}), ...(opts.baseUrl ? { baseUrl: opts.baseUrl } : {}) });
      default:
        throw new Error(`unknown adapter kind ${opts.adapter}`);
    }
  },
};

export const defaultAdapterFactory: AdapterFactory = makeAdapterFactory();
