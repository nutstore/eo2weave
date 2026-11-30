import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createAdapterInjector } from '../adapter-injector'

vi.mock('../register-tools', () => ({
  // The polyfill's registerTool would install into document.modelContext —
  // not available under vitest. Count registrations instead.
  registerPageTools: vi.fn(async () => {}),
}))

import { registerPageTools } from '../register-tools'

function descriptor(overrides: Record<string, unknown> = {}) {
  return {
    routeId: 'route-1',
    name: 'search-flights',
    description: 'Search flights',
    urlRegex: '^https://travel\\.example/search$',
    inputSchema: { type: 'object', properties: {} },
    ...overrides,
  }
}

describe('createAdapterInjector — Chrome 160 fingerprinting (issue #386)', () => {
  beforeEach(() => {
    vi.mocked(registerPageTools).mockClear()
  })

  it('re-registers when routeId changes even if public metadata is identical', async () => {
    const injector = createAdapterInjector(() => 'https://travel.example/search', vi.fn())
    await injector([descriptor()])
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(1)

    // same name/description/schema, different route — the old proxy must be
    // torn down and re-registered against the new descriptor
    await injector([descriptor({ routeId: 'route-2' })])
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(2)
  })

  it('re-registers with a changed urlRegex only when the new rule matches the current URL', async () => {
    let url = 'https://travel.example/search'
    const injector = createAdapterInjector(() => url, vi.fn())
    await injector([descriptor()])
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(1)

    // new rule matches a different path — while the page sits on the old
    // path the tool is dropped instead of re-registered
    await injector([descriptor({ urlRegex: '^https://travel\\.example/booking$' })])
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(1)

    url = 'https://travel.example/booking'
    await injector([descriptor({ urlRegex: '^https://travel\\.example/booking$' })])
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(2)
  })

  it('does not re-register when nothing changed', async () => {
    const injector = createAdapterInjector(() => 'https://travel.example/search', vi.fn())
    const catalog = [descriptor()]
    await injector(catalog)
    await injector(catalog)
    expect(vi.mocked(registerPageTools)).toHaveBeenCalledTimes(1)
  })

  it('filters tools whose urlRegex does not match the current URL', async () => {
    const injector = createAdapterInjector(() => 'https://other.example/', vi.fn())
    await injector([descriptor()])
    expect(vi.mocked(registerPageTools)).not.toHaveBeenCalled()
  })
})
