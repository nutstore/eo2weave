import { beforeEach, describe, expect, it, vi } from 'vitest'

interface EffectiveConfig {
  apiKeyProviderKey: string
  baseUrl: string
  modelName: string
}

const mocks = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  getCachedModels: vi.fn(),
  hasCodexImageBridge: vi.fn(),
  credentialKind: 'valid' as string,
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: { getState: () => mocks.state },
}))

vi.mock('@/agent/llm/image-gen', () => ({
  CODEX_IMAGE_MODEL_ID: 'gpt-image-2',
  generateImage: vi.fn(),
  hasCodexImageBridge: mocks.hasCodexImageBridge,
}))

vi.mock('@/agent/providers/model-store', () => ({
  getCachedModels: mocks.getCachedModels,
}))

vi.mock('@/agent/providers/credential-state', () => ({
  credentialRegistry: {
    getState: () => ({ kind: mocks.credentialKind }),
  },
}))

vi.mock('../vfs-resolver', () => ({ resolveVfsTarget: vi.fn() }))

const CONFIGS: Record<string, EffectiveConfig> = {
  openrouter: {
    apiKeyProviderKey: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelName: 'text-model',
  },
  'codex-oauth': {
    apiKeyProviderKey: 'codex-oauth',
    baseUrl: 'https://chatgpt.com/backend-api/codex',
    modelName: 'gpt-5',
  },
  'custom-image': {
    apiKeyProviderKey: 'custom-image',
    baseUrl: 'https://img.example/v1',
    modelName: '',
  },
}

function configure(overrides: Record<string, unknown> = {}) {
  const state: Record<string, unknown> = {
    providerType: 'openrouter',
    imageGenModel: 'google/gemini-2.5-flash-image',
    imageGenProvider: '',
    getEffectiveProviderConfig: (providerTypeOverride?: string): EffectiveConfig | null => {
      const key = providerTypeOverride ?? (state.providerType as string)
      return CONFIGS[key] ?? null
    },
    ...overrides,
  }
  mocks.state = state
}

import { isImageGenAvailable, resolveImageGenTarget } from '../image-gen.tool'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.credentialKind = 'valid'
  configure()
})

describe('isImageGenAvailable — legacy (follow current chat provider)', () => {
  it('requires the selected model to be in the current provider cache', () => {
    mocks.getCachedModels.mockReturnValue([{ id: 'google/gemini-2.5-flash-image' }])
    expect(isImageGenAvailable()).toBe(true)

    mocks.getCachedModels.mockReturnValue([])
    expect(isImageGenAvailable()).toBe(false)

    mocks.getCachedModels.mockReturnValue([{ id: 'openai/gpt-5' }])
    expect(isImageGenAvailable()).toBe(false)

    mocks.getCachedModels.mockReturnValue(undefined)
    expect(isImageGenAvailable()).toBe(false)
  })

  it('uses the Codex bridge instead of the model cache for codex-oauth', () => {
    configure({ providerType: 'codex-oauth' })
    mocks.hasCodexImageBridge.mockReturnValue(true)
    expect(isImageGenAvailable()).toBe(true)
    expect(mocks.getCachedModels).not.toHaveBeenCalled()

    mocks.hasCodexImageBridge.mockReturnValue(false)
    expect(isImageGenAvailable()).toBe(false)
  })
})

describe('isImageGenAvailable — explicit imageGenProvider', () => {
  it('does not require the provider model cache when the provider is configured', () => {
    configure({
      providerType: 'openrouter',
      imageGenProvider: 'custom-image',
      imageGenModel: 'custom/img-model',
    })
    mocks.getCachedModels.mockReturnValue(undefined)

    expect(isImageGenAvailable()).toBe(true)
    expect(mocks.getCachedModels).not.toHaveBeenCalled()
  })

  it('is false when the explicit provider has no valid credential', () => {
    configure({ imageGenProvider: 'custom-image', imageGenModel: 'custom/img-model' })
    mocks.credentialKind = 'missing'
    expect(isImageGenAvailable()).toBe(false)

    mocks.credentialKind = 'expired'
    expect(isImageGenAvailable()).toBe(false)

    mocks.credentialKind = 'temporary'
    expect(isImageGenAvailable()).toBe(false)
  })

  it('is false when the explicit provider is not configured or the model is empty', () => {
    configure({ imageGenProvider: 'deleted-provider' })
    expect(isImageGenAvailable()).toBe(false)

    configure({ imageGenProvider: 'custom-image', imageGenModel: '' })
    expect(isImageGenAvailable()).toBe(false)
  })

  it('requires a registered/authorized Codex provider plus the bridge', () => {
    configure({
      providerType: 'openrouter',
      imageGenProvider: 'codex-oauth',
      imageGenModel: 'unused/model',
    })
    mocks.credentialKind = 'unknown'
    mocks.hasCodexImageBridge.mockReturnValue(true)
    expect(isImageGenAvailable()).toBe(true)
    expect(mocks.getCachedModels).not.toHaveBeenCalled()

    // Provider not registered (not authorized): config lookup returns null.
    configure({
      providerType: 'openrouter',
      imageGenProvider: 'codex-oauth',
      getEffectiveProviderConfig: () => null,
    })
    mocks.hasCodexImageBridge.mockReturnValue(true)
    expect(isImageGenAvailable()).toBe(false)

    // Registered but bridge disabled.
    configure({ providerType: 'openrouter', imageGenProvider: 'codex-oauth' })
    mocks.hasCodexImageBridge.mockReturnValue(false)
    expect(isImageGenAvailable()).toBe(false)
  })

  it('ignores imageGenModel for the fixed Codex model', () => {
    configure({ imageGenProvider: 'codex-oauth', imageGenModel: '' })
    mocks.hasCodexImageBridge.mockReturnValue(true)
    expect(isImageGenAvailable()).toBe(true)
  })
})

describe('resolveImageGenTarget', () => {
  it('follows the current chat provider when imageGenProvider is empty', () => {
    configure({
      providerType: 'openrouter',
      imageGenModel: 'google/gemini-2.5-flash-image',
    })
    expect(resolveImageGenTarget()).toEqual({
      providerKey: 'openrouter',
      apiKeyProviderKey: 'openrouter',
      baseUrl: CONFIGS.openrouter!.baseUrl,
      modelId: 'google/gemini-2.5-flash-image',
      isCodex: false,
    })
  })

  it('uses the explicit provider independently of the chat provider', () => {
    configure({
      providerType: 'openrouter',
      imageGenProvider: 'custom-image',
      imageGenModel: 'custom/img-model',
    })
    expect(resolveImageGenTarget()).toEqual({
      providerKey: 'custom-image',
      apiKeyProviderKey: 'custom-image',
      baseUrl: CONFIGS['custom-image']!.baseUrl,
      modelId: 'custom/img-model',
      isCodex: false,
    })
  })

  it('forces the fixed Codex model for an explicit codex-oauth target', () => {
    configure({
      providerType: 'openrouter',
      imageGenProvider: 'codex-oauth',
      imageGenModel: 'openai/any-model',
    })
    expect(resolveImageGenTarget()).toEqual({
      providerKey: 'codex-oauth',
      apiKeyProviderKey: 'codex-oauth',
      baseUrl: CONFIGS['codex-oauth']!.baseUrl,
      modelId: 'gpt-image-2',
      isCodex: true,
    })
  })

  it('returns null when the target provider or model cannot be resolved', () => {
    configure({ imageGenProvider: 'deleted-provider' })
    expect(resolveImageGenTarget()).toBeNull()

    configure({ imageGenModel: '' })
    expect(resolveImageGenTarget()).toBeNull()
  })
})
