/**
 * Context-budget tier settings (persist schema v7)
 *
 * v7 replaced the absolute compression cap with a tier ratio. A pre-v7
 * snapshot still carries `compressionAbsoluteCap*`, which the migrate must drop
 * — the UI can no longer show a raw token cap, and keeping it would silently
 * compress at a budget the user cannot see.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

const STORAGE_KEY = 'bfosa-settings'

async function importStore() {
  return import('@/store/settings.store')
}

function seedStorage(state: Record<string, unknown>, version = 6) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ state, version }))
}

describe('context budget tier settings', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  afterEach(() => {
    localStorage.clear()
    vi.resetModules()
  })

  it('defaults new installs to the default tier', async () => {
    const { useSettingsStore } = await importStore()
    expect(useSettingsStore.getState().contextBudgetRatio).toBeNull()
  })

  it('drops the pre-v7 absolute cap instead of carrying it forward', async () => {
    seedStorage(
      { compressionAbsoluteCapEnabled: true, compressionAbsoluteCap: 400_000, temperature: 0.7 },
      6,
    )
    const { useSettingsStore } = await importStore()
    const state = useSettingsStore.getState() as unknown as Record<string, unknown>

    expect(state.contextBudgetRatio).toBeNull()
    expect(state.compressionAbsoluteCap).toBeUndefined()
    expect(state.compressionAbsoluteCapEnabled).toBeUndefined()
    // Unrelated settings still hydrate.
    expect(state.temperature).toBe(0.7)
  })

  it('keeps a saved tier across rehydration', async () => {
    seedStorage({ contextBudgetRatio: 0.6 }, 7)
    const { useSettingsStore } = await importStore()
    expect(useSettingsStore.getState().contextBudgetRatio).toBe(0.6)
  })

  it('normalises writes to an offered tier', async () => {
    const { useSettingsStore } = await importStore()

    useSettingsStore.getState().setContextBudgetRatio(0.9)
    expect(useSettingsStore.getState().contextBudgetRatio).toBe(0.9)

    // 0.5 is not an offered tier: fall back to the default rather than persist a
    // budget the slider cannot represent.
    useSettingsStore.getState().setContextBudgetRatio(0.5)
    expect(useSettingsStore.getState().contextBudgetRatio).toBeNull()

    useSettingsStore.getState().setContextBudgetRatio(0.6)
    useSettingsStore.getState().setContextBudgetRatio(null)
    expect(useSettingsStore.getState().contextBudgetRatio).toBeNull()
  })
})
