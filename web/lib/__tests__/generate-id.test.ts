import { describe, expect, it } from 'vitest'
import { generateId } from '../generate-id'

describe('generateId', () => {
  it('generates unique ids', () => {
    const a = generateId()
    const b = generateId()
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
