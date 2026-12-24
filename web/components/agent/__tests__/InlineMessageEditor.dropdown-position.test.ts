import { describe, it, expect } from 'vitest'
import { computeDropdownPosition } from '../InlineMessageEditor'

// #592 regression: the mention/file/slash suggestion dropdown must flip below
// the editor when there is not enough room above it (e.g. when editing the
// FIRST message of a conversation, where the editor sits near the top of the
// message-list scroller). `above` keeps the historical bottom-full placement.
describe('computeDropdownPosition', () => {
  it('prefers above when there is room for the menu plus margins', () => {
    // editor top at 300px, menu 224px tall: 300 - 224 - 8 = 68 >= 8
    expect(computeDropdownPosition({ top: 300, bottom: 340 }, 224)).toBe('above')
  })

  it('flips below when the space above cannot fit the menu (#592)', () => {
    // first message: editor sits ~20px from the scroller top
    expect(computeDropdownPosition({ top: 20, bottom: 60 }, 224)).toBe('below')
  })

  it('flips below when space above is exactly at the margin boundary', () => {
    // 16 - 224 - 8 = -208 < 8
    expect(computeDropdownPosition({ top: 16, bottom: 56 }, 224)).toBe('below')
  })

  it('stays above when space above is exactly the menu height plus margins', () => {
    // 240 - 224 - 8 = 8 >= 8 — boundary is inclusive
    expect(computeDropdownPosition({ top: 240, bottom: 280 }, 224)).toBe('above')
  })

  it('flips below for short viewports regardless of editor position', () => {
    expect(computeDropdownPosition({ top: 120, bottom: 160 }, 224)).toBe('below')
  })
})
