import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import type { useT } from '@/i18n'
import { getOpBadgeCls, getOpIcon, getSnapshotTitle } from '../op-badge'

/** Minimal translator stand-in: echoes the key and its params. */
function fakeT(key: string, params?: Record<string, string | number>): string {
  return params ? `${key}:${params.count}` : key
}

const t = fakeT as unknown as ReturnType<typeof useT>

describe('getOpBadgeCls', () => {
  it('gives each known op its own colour family', () => {
    expect(getOpBadgeCls('create')).toContain('emerald')
    expect(getOpBadgeCls('modify')).toContain('blue')
    expect(getOpBadgeCls('delete')).toContain('red')
  })

  it('falls back to the muted chip for an unknown op', () => {
    expect(getOpBadgeCls('rename')).toBe('bg-muted text-secondary')
    expect(getOpBadgeCls('')).toBe('bg-muted text-secondary')
  })
})

describe('getOpIcon', () => {
  it('renders the icon that belongs to each known op', () => {
    // Identity, not just presence: mapping every op to one glyph would keep the
    // badge count right while showing the wrong picture on every row.
    const expected: Record<string, string> = {
      create: 'lucide-plus',
      modify: 'lucide-arrow-right-left',
      delete: 'lucide-trash2',
    }
    for (const [op, lucideClass] of Object.entries(expected)) {
      const { container } = render(<>{getOpIcon(op)}</>)
      expect(container.querySelectorAll('svg')).toHaveLength(1)
      const classes = container.querySelector('svg')?.getAttribute('class')?.split(' ') ?? []
      expect(classes).toContain(lucideClass)
    }
  })

  it('renders no icon for an unknown op', () => {
    expect(getOpIcon('rename')).toBeNull()
  })
})

describe('getSnapshotTitle', () => {
  it('prefers the recorded summary', () => {
    expect(getSnapshotTitle({ summary: 'Daily sync', opCount: 4 }, t)).toBe('Daily sync')
  })

  it('falls back to the auto-snapshot label with the op count', () => {
    expect(getSnapshotTitle({ summary: null, opCount: 7 }, t)).toBe(
      'sidebar.snapshotList.autoSnapshotTitle:7'
    )
    // An empty summary is no title at all — it must not render as a blank row.
    expect(getSnapshotTitle({ summary: '', opCount: 2 }, t)).toBe(
      'sidebar.snapshotList.autoSnapshotTitle:2'
    )
  })
})
