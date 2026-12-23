import { afterEach, describe, expect, it, vi } from 'vitest'
import { getRuntimeCapability } from '../runtime-capability'

describe('runtime-capability', () => {
  const originalShowDirectoryPicker = window.showDirectoryPicker
  const originalStorage = navigator.storage
  const originalCrossOriginIsolated = self.crossOriginIsolated

  afterEach(() => {
    if (originalShowDirectoryPicker) {
      window.showDirectoryPicker = originalShowDirectoryPicker
    } else {
      delete (window as Partial<Window>).showDirectoryPicker
    }

    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: originalStorage,
    })

    vi.stubGlobal('crossOriginIsolated', originalCrossOriginIsolated)
    vi.restoreAllMocks()
  })

  it('can run app in OPFS-only mode when directory picker is unavailable', () => {
    vi.stubGlobal('crossOriginIsolated', true)
    delete (window as Partial<Window>).showDirectoryPicker
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(),
      },
    })

    const capability = getRuntimeCapability()

    expect(capability.canPickDirectory).toBe(false)
    expect(capability.canUseOPFS).toBe(true)
    expect(capability.canRunApp).toBe(true)
  })

  it('reports directory picker capability when picker is available', () => {
    vi.stubGlobal('crossOriginIsolated', true)
    window.showDirectoryPicker = vi.fn()
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(),
      },
    })

    const capability = getRuntimeCapability()

    expect(capability.canPickDirectory).toBe(true)
    expect(capability.canUseOPFS).toBe(true)
    expect(capability.canRunApp).toBe(true)
  })

  // Regression guard for the VivoBrowser case: OPFS API present but the page
  // is not cross-origin isolated, so the SQLite OPFS VFS cannot start. The
  // app gate must fail here instead of surfacing the raw worker error.
  it('cannot run app when OPFS is available but site isolation is off', () => {
    delete (window as Partial<Window>).showDirectoryPicker
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        getDirectory: vi.fn(),
      },
    })
    vi.stubGlobal('crossOriginIsolated', false)

    const capability = getRuntimeCapability()

    expect(capability.canUseOPFS).toBe(true)
    expect(capability.canUseSiteIsolation).toBe(false)
    expect(capability.canRunApp).toBe(false)
  })

  it('cannot run app when neither directory picker nor OPFS is available', () => {
    delete (window as Partial<Window>).showDirectoryPicker
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {},
    })
    vi.stubGlobal('crossOriginIsolated', true)

    const capability = getRuntimeCapability()

    expect(capability.canPickDirectory).toBe(false)
    expect(capability.canUseOPFS).toBe(false)
    expect(capability.canRunApp).toBe(false)
  })
})
