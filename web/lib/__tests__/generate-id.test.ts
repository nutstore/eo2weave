import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateId } from '../generate-id'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('generateId', () => {
  it('generates unique ids (deterministic clock + random source)', () => {
    // Same millisecond on purpose: uniqueness must come from the random
    // segment, not from wall-clock drift between the two calls (Sourcery
    // flake finding on the previous wall-clock version).
    vi.useFakeTimers()
    vi.setSystemTime(1700000000000)
    vi.spyOn(Math, 'random').mockReturnValueOnce(0.1).mockReturnValueOnce(0.2)

    const a = generateId()
    const b = generateId()

    expect(a).toMatch(/^1700000000000-[0-9a-z]+$/)
    expect(a).not.toBe(b)
  })

  it('uses the given prefix', () => {
    expect(generateId('python')).toMatch(/^python-/)
  })

  it('keeps the legacy no-prefix shape (<ts>-<rand>) for message ids', () => {
    expect(generateId()).toMatch(/^\d+-[0-9a-z]+$/)
  })

  it('matches the canonical <prefix>-<timestamp>-<random> shape', () => {
    expect(generateId('sched')).toMatch(/^sched-\d+-[0-9a-z]+$/)
  })
})
