import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { ImageGenDropdown } from '../ImageGenDropdown'
import { useI18nStore } from '@/i18n/store'

const gateMock = vi.hoisted(() => vi.fn(() => true))
const getCachedMock = vi.hoisted(() =>
  vi.fn((provider: string) => (provider === 'deepseek' ? [] : [{ id: 'openai/gpt-5-image' }]))
)
const hasApiKeyMock = vi.hoisted(() => vi.fn(async (_provider: string) => false))

const settingsState = vi.hoisted(() => ({
  providerType: 'openai',
  imageGenModel: 'openai/gpt-5-image',
  imageGenProvider: '',
  customProviders: [] as Array<{ id: string; name: string }>,
  imageGenAspectRatio: '16:9',
  setImageGenModel: vi.fn(),
  setImageGenProvider: vi.fn(),
  setImageGenAspectRatio: vi.fn(),
}))

/**
 * ImageGenDropdown — i18n wiring
 *
 * The popover used to hardcode Chinese copy (model-search placeholder, aspect-
 * ratio label, the "no matching model" message), leaking into every locale. Renders the
 * dropdown against the real translation table and fails if a key is missing.
 */

vi.mock('@earendil-works/pi-ai', () => ({
  getImageModels: () => [{ id: 'openai/gpt-5-image', name: 'GPT Image' }],
}))

vi.mock('@/agent/providers/model-store', () => ({
  getCachedModels: getCachedMock,
  onModelsUpdated: () => () => {},
}))

vi.mock('@/security/api-key-store', () => ({
  hasApiKey: hasApiKeyMock,
}))

vi.mock('@/store/settings.store', () => ({
  useSettingsStore: (selector: (s: unknown) => unknown) => selector(settingsState),
}))

vi.mock('@/agent/tools/image-gen.tool', () => ({
  isImageGenAvailable: gateMock,
}))

vi.mock('@/agent/llm/image-gen', () => ({
  CODEX_IMAGE_MODEL_ID: 'gpt-image-2',
  hasCodexImageBridge: () => true,
}))

vi.mock('@creatorweave/ui', () => ({
  Popover: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  BrandButton: ({
    children,
    iconButton: _iconButton,
    variant: _variant,
    ...rest
  }: {
    children: ReactNode
    iconButton?: boolean
    variant?: string
  }) => (
    <button type="button" {...rest}>
      {children}
    </button>
  ),
}))

const LOCALES = [
  {
    locale: 'en-US',
    search: 'Search models...',
    ratio: 'Aspect Ratio',
    model: 'Image model',
    placeholder: 'Select image provider',
    hint: 'Choose an image provider to enable image generation.',
  },
  {
    locale: 'zh-CN',
    search: '搜索模型...',
    ratio: '宽高比',
    model: '图像模型',
    placeholder: '选择生图服务商',
    hint: '选择生图服务商后即可生图。',
  },
  {
    locale: 'ja-JP',
    search: 'モデルを検索...',
    ratio: 'アスペクト比',
    model: '画像モデル',
    placeholder: '画像生成プロバイダーを選択',
    hint: '画像生成プロバイダーを選ぶと画像生成を利用できます。',
  },
  {
    locale: 'ko-KR',
    search: '모델 검색...',
    ratio: '가로세로 비율',
    model: '이미지 모델',
    placeholder: '이미지 생성 제공자 선택',
    hint: '이미지 생성 제공자를 선택하면 이미지 생성을 사용할 수 있습니다.',
  },
] as const

describe('ImageGenDropdown i18n', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    gateMock.mockReturnValue(true)
    getCachedMock.mockImplementation((provider: string) =>
      provider === 'deepseek' ? [] : [{ id: 'openai/gpt-5-image' }]
    )
    hasApiKeyMock.mockImplementation(
      async (provider: string) => provider === 'openai' || provider === 'openrouter'
    )
    settingsState.providerType = 'openai'
    settingsState.imageGenModel = 'openai/gpt-5-image'
    settingsState.imageGenProvider = ''
    settingsState.imageGenAspectRatio = '16:9'
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it.each(LOCALES)('renders localized copy for $locale', ({ locale, search, ratio, model }) => {
    useI18nStore.setState({ locale })

    render(<ImageGenDropdown compact />)

    expect(screen.getByPlaceholderText(search)).toBeTruthy()
    expect(screen.getByText(ratio)).toBeTruthy()
    // The icon-only trigger needs a meaningful accessible name.
    expect(screen.getByRole('button', { name: new RegExp(model) })).toBeTruthy()
    // No key should fall back to its raw identifier.
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it.each(LOCALES)(
    'shows the fixed Codex image model without a model search for $locale',
    ({ locale, search, model }) => {
      useI18nStore.setState({ locale })
      settingsState.imageGenProvider = 'codex-oauth'

      render(<ImageGenDropdown compact />)

      expect(screen.getByText('gpt-image-2')).toBeTruthy()
      expect(screen.queryByPlaceholderText(search)).toBeNull()
      expect(screen.getByRole('button', { name: new RegExp(model) })).toBeTruthy()
      expect(warnSpy).not.toHaveBeenCalled()
    }
  )

  it.each(LOCALES)(
    'offers a dedicated provider setup state for $locale',
    async ({ locale, placeholder, hint }) => {
      useI18nStore.setState({ locale })
      gateMock.mockReturnValue(false)
      settingsState.providerType = 'deepseek'
      settingsState.imageGenProvider = ''

      render(<ImageGenDropdown compact />)

      expect(await screen.findByText(hint)).toBeTruthy()
      expect(screen.getByRole('combobox')).toBeTruthy()
      expect(screen.getByText(placeholder)).toBeTruthy()
      expect(warnSpy).not.toHaveBeenCalled()
    }
  )

  it('lists only configured providers even when a stale image-model cache exists', async () => {
    useI18nStore.setState({ locale: 'en-US' })
    // Only the active chat provider has a stored API key; OpenRouter has no
    // key but still has a stale cached image-model list (getCachedMock).
    hasApiKeyMock.mockImplementation(async (provider: string) => provider === 'openai')

    render(<ImageGenDropdown compact />)

    fireEvent.click(screen.getByRole('combobox'))
    const options = await screen.findAllByRole('option')
    expect(options.some((option) => option.textContent?.includes('OpenRouter'))).toBe(false)
    expect(options.some((option) => option.textContent?.includes('OpenAI'))).toBe(true)
  })
})
