import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { ResourceTabPanel } from '@/components/layout/Sidebar'

// The component (and FileTreePanel beneath it) read the OPFS store
// reactively — control it per test.
let mockOpfsState: {
  pendingChanges: { id: string; path: string; type: 'create' | 'modify' | 'delete' }[]
  cachedPaths: string[]
  approvedNotSyncedPaths: Set<string>
}

vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: (selector: (s: typeof mockOpfsState) => unknown) => selector(mockOpfsState),
}))

const t = (key: string) => key

// Native-host availability is a live probe; drive it per test.
let mockNativeHostPing: 'probing' | 'available' | 'unavailable' = 'unavailable'
vi.mock('@/hooks/useNativeHostPing', () => ({
  useNativeHostPing: () => mockNativeHostPing,
}))

const opfsOnlyRoots = [{ id: '__opfs__', name: 'Drafts', handle: null }]

function renderPanel() {
  return render(
    <ResourceTabPanel
      resourceTab='files'
      onTabChange={() => {}}
      roots={opfsOnlyRoots}
      selectedFilePath={null}
      rootsLength={1}
      onFileSelect={() => {}}
      onFileDelete={() => {}}
      activeProjectId={null}
      t={t}
    />,
  )
}

function emptyState() {
  mockOpfsState = { pendingChanges: [], cachedPaths: [], approvedNotSyncedPaths: new Set() }
}

describe('ResourceTabPanel — OPFS-only root empty state guard', () => {
  beforeEach(() => {
    emptyState()
    mockNativeHostPing = 'unavailable'
  })

  it('shows the empty state when the OPFS workspace has no content', () => {
    renderPanel()
    // i18n is not mocked — the title key renders raw, which is fine for assertion
    expect(screen.getByText('sidebar.localFilesEmpty.title')).toBeTruthy()
    // Both ways out are spelled out: ask the AI, or authorize a local folder.
    expect(screen.getByText('sidebar.localFilesEmpty.aiHint')).toBeTruthy()
    expect(screen.getByText('sidebar.localFilesEmpty.localHint')).toBeTruthy()
  })

  it('renders the cached file once the LLM wrote it', async () => {
    mockOpfsState = {
      pendingChanges: [],
      cachedPaths: ['a.md'],
      approvedNotSyncedPaths: new Set(),
    }
    renderPanel()
    // The tree builds its nodes asynchronously (loadChildren + effect pass)
    await waitFor(() => {
      expect(screen.queryByText('sidebar.localFilesEmpty.title')).toBeNull()
    })
    // The generated file must actually appear in the tree
    await screen.findByText('a.md')
  })

  it('renders a pending create in the tree', async () => {
    mockOpfsState = {
      pendingChanges: [{ id: 'p1', path: 'b.md', type: 'create' }],
      cachedPaths: [],
      approvedNotSyncedPaths: new Set(),
    }
    renderPanel()
    await waitFor(() => {
      expect(screen.queryByText('sidebar.localFilesEmpty.title')).toBeNull()
    })
    await screen.findByText('b.md')
  })

  it('keeps a plain button when only the browser picker exists', () => {
    renderPanel()
    // default test setup has showDirectoryPicker and the probe is unavailable
    const label = screen.getByText('projectRoots.chooseLocalFolder')
    expect(label.closest('button')?.getAttribute('aria-haspopup')).toBeNull()
  })

  it('turns the folder CTA into a dropdown when both routes exist', () => {
    mockNativeHostPing = 'available'
    renderPanel()
    const label = screen.getByText('projectRoots.chooseLocalFolder')
    expect(label.closest('button')?.getAttribute('aria-haspopup')).toBe('menu')
  })

  it('keeps a plain button when the native host is the only route', () => {
    mockNativeHostPing = 'available'
    const win = window as unknown as { showDirectoryPicker?: unknown }
    const original = win.showDirectoryPicker
    delete win.showDirectoryPicker
    try {
      renderPanel()
      const label = screen.getByText('projectRoots.chooseLocalFolder')
      expect(label.closest('button')?.getAttribute('aria-haspopup')).toBeNull()
    } finally {
      win.showDirectoryPicker = original
    }
  })

  it('keeps the empty state when only pending deletions remain', async () => {
    // Delete records render no tree nodes — content-wise the workspace is empty
    mockOpfsState = {
      pendingChanges: [{ id: 'p2', path: 'gone.md', type: 'delete' }],
      cachedPaths: [],
      approvedNotSyncedPaths: new Set(),
    }
    renderPanel()
    expect(screen.getByText('sidebar.localFilesEmpty.title')).toBeTruthy()
  })
})
