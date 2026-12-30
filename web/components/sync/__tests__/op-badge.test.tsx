import { describe, expect, it } from 'vitest'
import { getOpBadgeCls, getOpIcon, getSnapshotTitle } from '../op-badge'

describe('getOpBadgeCls', () => {
  it('returns the colour scheme per op type', () => {
    expect(getOpBadgeCls('create')).toBe(
      'bg-emerald-50 text-emerald-600 dark:bg-emerald-900/20 dark:text-emerald-400'
    )
    expect(getOpBadgeCls('modify')).toBe(
      'bg-blue-50 text-blue-600 dark:bg-blue-900/20 dark:text-blue-400'
    )
    expect(getOpBadgeCls('delete')).toBe(
      'bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400'
    )
  })

  it('falls back to muted styling for unknown op types', () => {
    expect(getOpBadgeCls('rename')).toBe('bg-muted text-secondary')
  })
})

describe('getOpIcon', () => {
  it('renders an icon element for each known op type', () => {
    expect(getOpIcon('create')).not.toBeNull()
    expect(getOpIcon('modify')).not.toBeNull()
    expect(getOpIcon('delete')).not.toBeNull()
  })

  it('renders nothing for unknown op types', () => {
    expect(getOpIcon('rename')).toBeNull()
  })
})

describe('getSnapshotTitle', () => {
  const t = (key: string, params?: Record<string, string | number>) =>
    `${key}:${params?.count ?? ''}`

  it('prefers the snapshot summary', () => {
    expect(getSnapshotTitle({ summary: 'Auth refactor', opCount: 3 }, t)).toBe('Auth refactor')
  })

  it('falls back to the localized auto-snapshot title with the op count', () => {
    expect(getSnapshotTitle({ summary: '', opCount: 7 }, t)).toBe(
      'sidebar.snapshotList.autoSnapshotTitle:7'
    )
  })
})
