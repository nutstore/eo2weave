import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * `connection_name` mapping for `eo2weave_ai_connect_success`.
 *
 * The values here are an analytics contract: they are what the dashboard
 * groups by, so a change is a data break rather than a refactor. The tests
 * spell the strings out instead of importing constants from the implementation.
 *
 * The ordering case is the one that actually regressed in review: `codex-oauth`
 * is registered through the same dynamic registry as user-defined `custom-*`
 * providers, so `isCustomProviderType('codex-oauth')` is TRUE. Checking the
 * custom branch before the explicit id comparison silently reports every
 * ChatGPT authorization as `custom`, which is indistinguishable from a
 * hand-configured provider — and no test would notice unless it asserts the
 * distinction directly.
 */

// The dynamic registry is module state; reset it so a registration left behind
// by another test file cannot make `codex-oauth` look custom (or stop looking
// custom) by accident.
const dynamicProviders = vi.hoisted(() => new Set<string>())

vi.mock('@/agent/providers/types', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/agent/providers/types')>()
  return {
    ...actual,
    isCustomProviderType: (type: string) => dynamicProviders.has(type),
  }
})

const { analyticsConnectionName } = await import('../connection-name')

beforeEach(() => {
  dynamicProviders.clear()
})

describe('analyticsConnectionName', () => {
  it('maps the built-in gateway to nutstore', () => {
    expect(analyticsConnectionName('llm-gateway')).toBe('nutstore')
  })

  it('maps ChatGPT authorization to chatgpt, not custom', () => {
    // The real registry registers codex-oauth dynamically, so this is the
    // state the app is actually in when the user switches to it.
    dynamicProviders.add('codex-oauth')

    expect(analyticsConnectionName('codex-oauth')).toBe('chatgpt')
  })

  it('maps user-defined providers to custom', () => {
    dynamicProviders.add('custom-abc123')

    expect(analyticsConnectionName('custom-abc123')).toBe('custom')
  })

  it('keeps ChatGPT and a user-defined provider distinguishable', () => {
    // The whole point of the explicit comparison: both are dynamic, so without
    // it these two would report the same value.
    dynamicProviders.add('codex-oauth')
    dynamicProviders.add('custom-abc123')

    expect(analyticsConnectionName('codex-oauth')).not.toBe(
      analyticsConnectionName('custom-abc123')
    )
  })

  it('reports catalogue providers by their own id', () => {
    for (const id of ['openai', 'deepseek', 'glm', 'glm-coding', 'kimi', 'qwen', 'minimax-cn']) {
      expect(analyticsConnectionName(id)).toBe(id)
    }
  })

  it('does not treat the gateway as custom even when it is registered dynamically', () => {
    // llm-gateway is also registered through the dynamic registry at startup.
    dynamicProviders.add('llm-gateway')

    expect(analyticsConnectionName('llm-gateway')).toBe('nutstore')
  })
})
