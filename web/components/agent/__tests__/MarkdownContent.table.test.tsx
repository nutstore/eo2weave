/**
 * MarkdownTable fullscreen expand tests.
 *
 * Wide tables (many columns) are squeezed inside the `max-w-prose` message
 * column, so MarkdownTable renders a hover-revealed expand button that opens
 * the same table node inside the shared Lightbox overlay. The overlay must:
 *  - render a second copy of the table (the inline one stays mounted)
 *  - close on Escape (inherited from Lightbox)
 *  - carry the compact + sticky-first-column wrapper classes
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { MarkdownContent } from '../MarkdownContent'

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: {
    subscribe: vi.fn(),
    getState: () => ({
      activeWorkspaceId: 'ws-1',
      openInFilePreview: vi.fn(),
    }),
  },
}))

vi.mock('@/opfs', () => ({
  getWorkspaceManager: async () => ({
    getWorkspace: async () => ({ readFile: vi.fn() }),
  }),
}))

vi.mock('@/sqlite/repositories/project.repository', () => ({
  getProjectRepository: () => ({
    findActiveProject: async () => ({ id: 'project-1' }),
  }),
}))

vi.mock('@/sqlite/repositories/project-root.repository', () => ({
  getProjectRootRepository: () => ({
    findByProject: async () => [],
  }),
}))

vi.mock('@/native-fs', () => ({
  getRuntimeHandlesForProject: () => new Map(),
}))

vi.mock('@/store/folder-access.store', () => ({
  useFolderAccessStore: {
    getState: () => ({ roots: [] }),
  },
}))

const TABLE = ['| 列一 | 列二 | 列三 |', '| --- | --- | --- |', '| a | b | c |'].join('\n')

describe('MarkdownTable fullscreen expand', () => {
  it('renders the inline table with an expand button and no overlay', () => {
    const { container } = render(<MarkdownContent content={TABLE} />)
    expect(container.querySelectorAll('table')).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'agent.table.expand' })).toBeTruthy()
  })

  it('opens a compact fullscreen copy and closes it on Escape', () => {
    const { container } = render(<MarkdownContent content={TABLE} />)

    fireEvent.click(screen.getByRole('button', { name: 'agent.table.expand' }))
    const tables = container.querySelectorAll('table')
    expect(tables).toHaveLength(2)

    // The overlay copy carries the compact density + sticky first column.
    const overlayWrapper = tables[1].closest('div[class*="[&_td:first-child]:sticky"]')
    expect(overlayWrapper).not.toBeNull()

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.querySelectorAll('table')).toHaveLength(1)
  })

  it('caps the fullscreen cell width so long values wrap', () => {
    const { container } = render(<MarkdownContent content={TABLE} />)

    fireEvent.click(screen.getByRole('button', { name: 'agent.table.expand' }))
    const overlayTable = container.querySelectorAll('table')[1]
    const overlayWrapper = overlayTable.closest('div[class*="[&_td]:max-w-[320px]"]')
    expect(overlayWrapper).not.toBeNull()
  })
})

describe('MarkdownTable cell line breaks', () => {
  it('renders <br> inside a cell as a real line break', () => {
    const table = ['| 文件 | 说明 |', '| --- | --- |', '| a.ts:1 <br> b.ts:2 | x |'].join('\n')
    const { container } = render(<MarkdownContent content={table} />)

    const cell = container.querySelector('tbody td')
    expect(cell?.querySelectorAll('br')).toHaveLength(1)
    expect(cell?.textContent).not.toContain('<br>')
  })

  it('keeps <br> literal inside inline code', () => {
    const table = ['| 列 |', '| --- |', '| `<br>` |'].join('\n')
    const { container } = render(<MarkdownContent content={table} />)

    const cell = container.querySelector('tbody td')
    expect(cell?.querySelectorAll('br')).toHaveLength(0)
    expect(cell?.textContent).toContain('<br>')
  })
})
