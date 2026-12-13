import type {
  ModeSettings,
  ProviderCatalogEntry,
  ProviderConnection,
  RoutingRequest,
} from '@jarvis/contracts';

const TEXT_MODEL = {
  modelId: 'text-model',
  capabilities: ['text', 'streaming', 'tool_calling', 'structured_output'],
  contextWindow: 128_000,
} as const;

export function conn(overrides: Partial<ProviderConnection> & Pick<ProviderConnection, 'id' | 'providerId'>): ProviderConnection {
  return {
    label: overrides.id,
    connectionType: 'api',
    locality: 'cloud_provider',
    billing: 'free',
    enabled: true,
    healthy: true,
    quotaExhausted: false,
    priority: 10,
    assignment: null,
    models: [TEXT_MODEL],
    ...overrides,
  };
}

export const gemini1 = conn({ id: 'gemini-1', providerId: 'google-gemini', assignment: { workspaceIds: ['ws-personal'] }, priority: 1 });
export const gemini2 = conn({ id: 'gemini-2', providerId: 'google-gemini', assignment: { workspaceIds: ['ws-research'] }, priority: 1 });
export const gemini3 = conn({ id: 'gemini-3', providerId: 'google-gemini', priority: 2 }); // unassigned
export const freeOther = conn({ id: 'free-other', providerId: 'other-free', priority: 5 });
export const claudeApi = conn({
  id: 'claude-api',
  providerId: 'anthropic',
  billing: 'paid',
  models: [{ ...TEXT_MODEL, capabilities: [...TEXT_MODEL.capabilities, 'vision', 'reasoning'], contextWindow: 200_000 }],
  priority: 1,
});
export const openaiApi = conn({ id: 'openai-api', providerId: 'openai', billing: 'paid', priority: 2 });
export const claudeCode = conn({ id: 'claude-code', providerId: 'anthropic', billing: 'paid', connectionType: 'developer_tool' });
export const ollama = conn({
  id: 'ollama',
  providerId: 'ollama',
  connectionType: 'local_endpoint',
  locality: 'local_machine',
  billing: 'self_hosted',
  priority: 1,
});
/** OpenAI-compatible API hosted by a third party: NOT local, even though it looks like a local runtime. */
export const hostedCompat = conn({
  id: 'hosted-compat',
  providerId: 'custom-compat',
  connectionType: 'local_endpoint',
  locality: 'third_party_hosted',
  billing: 'paid',
});

export const ALL = [gemini1, gemini2, gemini3, freeOther, claudeApi, openaiApi, claudeCode, ollama, hostedCompat];

export const catalog = new Map<string, ProviderCatalogEntry>([
  ['google-gemini', { providerId: 'google-gemini', displayName: 'Gemini', sameProviderAccountFallback: 'prohibited', policyReference: 'Google APIs Terms of Service, API Limitations' }],
  ['other-free', { providerId: 'other-free', displayName: 'Other free', sameProviderAccountFallback: 'prohibited' }],
  ['anthropic', { providerId: 'anthropic', displayName: 'Anthropic', sameProviderAccountFallback: 'prohibited' }],
  ['openai', { providerId: 'openai', displayName: 'OpenAI', sameProviderAccountFallback: 'prohibited' }],
  ['ollama', { providerId: 'ollama', displayName: 'Ollama', sameProviderAccountFallback: 'allowed' }],
]);

export const defaultSettings: ModeSettings = { localFallbackInFreeMode: false, localEscalation: 'off' };

export function req(overrides: Partial<RoutingRequest> = {}): RoutingRequest {
  return {
    requestId: 'req-1',
    userId: 'owner',
    workspaceId: 'ws-personal',
    requiredCapabilities: ['text'],
    ...overrides,
  };
}
