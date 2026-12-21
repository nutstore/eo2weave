import { describe, expect, it, vi } from 'vitest'
import { hasDiskLanding } from '../disk-landing'

function probe(overrides: Partial<Parameters<typeof hasDiskLanding>[0]>) {
  return {
    getNativeDirectoryHandleForPath: vi.fn(async () => null),
    resolvePath: vi.fn(async () => ({ rootId: null, rootsUnknown: false })),
    ...overrides,
  } as Parameters<typeof hasDiskLanding>[0]
}

describe('hasDiskLanding', () => {
  it('reports true when the path resolves to a mounted root id', async () => {
    const rt = probe({ resolvePath: vi.fn(async () => ({ rootId: 'root-1' })) })

    expect(await hasDiskLanding(rt, 'my-root/a.md')).toBe(true)
  })

  it('reports false when the root table was read and has no root for the path', async () => {
    expect(await hasDiskLanding(probe({}), 'git-probe/a.md')).toBe(false)
  })

  it('reports null — unknown, not false — when the root table could not be read', async () => {
    // A failed lookup is not evidence that a path is browser-only. Returning
    // false here would make callers drop the real disk changes behind it.
    const rt = probe({ resolvePath: vi.fn(async () => ({ rootId: null, rootsUnknown: true })) })

    expect(await hasDiskLanding(rt, 'my-root/a.md')).toBeNull()
  })

  it('reports null when a lookup throws', async () => {
    const rt = probe({
      resolvePath: vi.fn(async () => {
        throw new Error('ambiguous path')
      }),
    })

    expect(await hasDiskLanding(rt, 'a.md')).toBeNull()
  })
})
