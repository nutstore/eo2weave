import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Workspace } from '@/sqlite/repositories/workspace.repository'

const mocks = vi.hoisted(() => ({
  rows: new Map<string, Workspace>(),
  route: { activeProjectId: 'open-project' },
  getManager: vi.fn(),
  setPinnedWorkspaceIds: vi.fn(),
  setActive: vi.fn(async () => {}),
}))

vi.mock('@/sqlite/repositories/workspace.repository', () => ({
  getWorkspaceRepository: () => ({
    findAllWorkspaces: async () => [...mocks.rows.values()],
    findWorkspaceById: async (id: string) => mocks.rows.get(id) ?? null,
    updateWorkspaceStatus: async () => {},
    setActiveWorkspaceForProject: async () => {},
  }),
}))
vi.mock('@/sqlite/repositories/project.repository', () => ({
  getProjectRepository: () => ({ findActiveProject: vi.fn(async () => null) }),
}))
vi.mock('@/opfs', () => ({ getWorkspaceManager: mocks.getManager, WorkspaceFiles: class {} }))
vi.mock('@/store/project.store', () => ({ useProjectStore: { getState: () => mocks.route } }))
vi.mock('@/store/workspace-preferences.store', () => ({
  useWorkspacePreferencesStore: {
    getState: () => ({ setPinnedWorkspaceIds: mocks.setPinnedWorkspaceIds }),
  },
}))
vi.mock('@/store/conversation.store', () => ({
  useConversationStore: { getState: () => ({ setActive: mocks.setActive }) },
}))
vi.mock('@/opfs/workspace/workspace-runtime', () => ({
  WorkspaceRuntime: class {
    pendingCount = 0
    constructor(readonly workspaceId: string) {}
  },
}))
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

import { useWorkspaceStore } from '@/store/workspace.store'

function record(id: string, projectId = 'open-project'): Workspace {
  return {
    id,
    projectId,
    rootDirectory: `workspaces/${id}`,
    name: id,
    status: 'active',
    cacheSize: 0,
    modifiedFiles: 0,
    pendingCount: 0,
    createdAt: 10,
    lastAccessedAt: 20,
  }
}

describe('archiving a pinned workspace unpins it', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.rows.clear()
    mocks.rows.set('open-chat', record('open-chat'))
    mocks.rows.set('pinned-chat', record('pinned-chat'))
    mocks.route.activeProjectId = 'open-project'
    useWorkspaceStore.setState({
      activeWorkspaceId: 'open-chat',
      workspaces: [record('open-chat'), record('pinned-chat')],
      currentPendingCount: 0,
      initialized: true,
      error: null,
      pinnedWorkspaceIds: ['pinned-chat'],
    })
  })

  it('removes the archived workspace from pinnedWorkspaceIds and persists the change', async () => {
    await useWorkspaceStore.getState().archiveWorkspace('pinned-chat')

    expect(useWorkspaceStore.getState().pinnedWorkspaceIds).toEqual([])
    // Persistence is a fire-and-forget dynamic import — wait for it to land.
    await vi.waitFor(() => {
      expect(mocks.setPinnedWorkspaceIds).toHaveBeenCalledWith([])
    })
    expect(useWorkspaceStore.getState().workspaces.find((w) => w.id === 'pinned-chat')?.status).toBe(
      'archived'
    )
  })

  it('leaves the pinned list untouched when archiving a non-pinned workspace', async () => {
    await useWorkspaceStore.getState().archiveWorkspace('open-chat')

    expect(useWorkspaceStore.getState().pinnedWorkspaceIds).toEqual(['pinned-chat'])
    expect(mocks.setPinnedWorkspaceIds).not.toHaveBeenCalled()
  })

  it('does not restore the pin when the workspace is unarchived again', async () => {
    await useWorkspaceStore.getState().archiveWorkspace('pinned-chat')
    expect(useWorkspaceStore.getState().pinnedWorkspaceIds).toEqual([])

    await useWorkspaceStore.getState().unarchiveWorkspace('pinned-chat')

    expect(useWorkspaceStore.getState().pinnedWorkspaceIds).toEqual([])
    expect(useWorkspaceStore.getState().workspaces.find((w) => w.id === 'pinned-chat')?.status).toBe(
      'active'
    )
  })
})
