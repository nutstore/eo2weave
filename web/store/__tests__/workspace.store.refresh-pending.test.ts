import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from '@/sqlite/repositories/workspace.repository'

const mocks = vi.hoisted(() => ({
  rows: new Map<string, Workspace>(),
  getManager: vi.fn(),
  refreshOpfs: vi.fn(async () => {}),
}))

vi.mock('@/sqlite/repositories/workspace.repository', () => ({
  getWorkspaceRepository: () => ({
    findAllWorkspaces: async () => [...mocks.rows.values()],
    findWorkspaceById: async (id: string) => mocks.rows.get(id) ?? null,
    upsertWorkspace: vi.fn(async () => {}),
  }),
}))
vi.mock('@/sqlite/repositories/project.repository', () => ({
  getProjectRepository: () => ({ findActiveProject: async () => ({ id: 'proj-1' }) }),
}))
vi.mock('@/opfs', () => ({ getWorkspaceManager: mocks.getManager, WorkspaceFiles: class {} }))
vi.mock('@/store/project.store', () => ({
  useProjectStore: { getState: () => ({ activeProjectId: 'proj-1' }) },
}))
vi.mock('@/opfs/workspace/workspace-runtime', () => ({ WorkspaceRuntime: class {} }))
vi.mock('@/opfs/native-disk/executor', () => ({ isNativeHostAvailable: () => false }))
vi.mock('@/opfs/native-disk/executor-fsaccess', () => ({ FSAccessExecutor: class {} }))
vi.mock('@/opfs/native-disk/executor-native-host', () => ({ NativeHostExecutor: class {} }))
vi.mock('@/opfs/native-disk/executor-composite', () => ({ CompositeExecutor: class {} }))
vi.mock('@/native-fs', () => ({
  releaseDirectoryHandle: vi.fn(),
  bindRuntimeDirectoryHandle: vi.fn(),
  getRuntimeHandlesForProject: () => new Map(),
}))
vi.mock('@/sqlite/repositories/fs-overlay.repository', () => ({ getFSOverlayRepository: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: { getState: () => ({ refresh: mocks.refreshOpfs }) },
}))

import { useWorkspaceStore } from '@/store/workspace.store'

function pendingChange(path: string) {
  return { id: path, path, type: 'modify' as const, fsMtime: 0, timestamp: 0 }
}

describe('refreshPendingChanges in-flight coalescing', () => {
  let scans: string[][]
  let workspace: { refreshPendingChanges: ReturnType<typeof vi.fn> }

  beforeEach(() => {
    vi.clearAllMocks()
    scans = []
    workspace = { refreshPendingChanges: vi.fn() }
    mocks.getManager.mockResolvedValue({ getWorkspace: async () => workspace })
    useWorkspaceStore.setState({
      activeWorkspaceId: 'ws-1',
      pendingChanges: null,
      currentPendingCount: 0,
      showPreview: true,
      workspaces: [],
    })
  })

  it('resolves a mid-scan caller only after the rerun it requested', async () => {
    let openGate!: () => void
    const gate = new Promise<void>((resolve) => {
      openGate = resolve
    })
    let scanStarted!: () => void
    const started = new Promise<void>((resolve) => {
      scanStarted = resolve
    })

    let call = 0
    workspace.refreshPendingChanges.mockImplementation(async () => {
      const index = ++call
      if (index === 1) {
        scanStarted()
        await gate
      }
      const changes = index === 1 ? [pendingChange('before.md')] : [pendingChange('after.md')]
      scans.push(changes.map((c) => c.path))
      return { changes, added: 0, modified: changes.length, deleted: 0 }
    })

    const first = useWorkspaceStore.getState().refreshPendingChanges(true)
    await started

    // Arrives while the first scan is still running: its own change is not in
    // that scan's snapshot, so it must not resolve with it.
    const second = useWorkspaceStore.getState().refreshPendingChanges(true)
    openGate()
    await Promise.all([first, second])

    expect(scans).toEqual([['before.md'], ['after.md']])
    expect(workspace.refreshPendingChanges).toHaveBeenCalledTimes(2)
    expect(
      useWorkspaceStore
        .getState()
        .getPendingChanges()
        ?.changes.map((c) => c.path)
    ).toEqual(['after.md'])
  })

  it('does not restart when nobody arrived mid-scan', async () => {
    workspace.refreshPendingChanges.mockImplementation(async () => {
      const changes = [pendingChange('only.md')]
      scans.push(changes.map((c) => c.path))
      return { changes, added: 0, modified: 1, deleted: 0 }
    })

    await useWorkspaceStore.getState().refreshPendingChanges(true)

    expect(scans).toEqual([['only.md']])
    expect(workspace.refreshPendingChanges).toHaveBeenCalledTimes(1)
  })
})
