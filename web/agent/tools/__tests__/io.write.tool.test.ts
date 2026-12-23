import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../tool-types'
import { writeExecutor } from '../write.tool'

type PendingChangeMock = {
  id: string
  path: string
  type: 'create' | 'modify' | 'delete'
  fsMtime: number
  timestamp: number
}

const writeFileMock = vi.fn()
const getPendingChangesMock = vi.fn<() => PendingChangeMock[]>(() => [])
const hasCachedFileMock = vi.fn(() => false)
const resolveVfsTargetMock = vi.fn()

vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: {
    getState: () => ({
      writeFile: writeFileMock,
      getPendingChanges: getPendingChangesMock,
      hasCachedFile: hasCachedFileMock,
      readFile: vi.fn(),
    }),
  },
}))

vi.mock('@/store/workspace.store', () => ({
  useWorkspaceStore: {
    getState: () => ({ activeWorkspaceId: null }),
    subscribe: vi.fn(),
  },
}))

vi.mock('../vfs-resolver', () => ({
  resolveVfsTarget: async (...args: unknown[]) => {
    const target = await resolveVfsTargetMock(...args)
    if (!target || target.backend) return target
    if (target.kind === 'workspace') {
      return {
        ...target,
        backend: {
          label: 'workspace',
          writeFile: async (path: string, content: string) =>
            writeFileMock(path, content, null, undefined, 'project-1'),
        },
      }
    }
    if (target.kind === 'agent') {
      return {
        ...target,
        backend: {
          label: 'agent',
          exists: async (path: string) =>
            Boolean(await target.agentManager.readPath(target.agentId, path)),
          writeFile: async (path: string, content: string | ArrayBuffer | Blob) => {
            const text =
              typeof content === 'string'
                ? content
                : content instanceof Blob
                  ? await content.text()
                  : new TextDecoder().decode(content)
            return target.agentManager.writePath(target.agentId, path, text)
          },
        },
      }
    }
    return target
  },
  isVfsPath: (path: string) => path.startsWith('vfs://'),
  withVfsAgentIdHint: (message: string) => message,
}))

function makeContext(overrides?: Partial<ToolContext>): ToolContext {
  return {
    directoryHandle: null,
    projectId: 'project-1',
    currentAgentId: 'default',
    ...overrides,
  }
}

function unwrapOk(result: string) {
  const parsed = JSON.parse(result)
  expect(parsed.ok).toBe(true)
  expect(parsed.version).toBe(2)
  return parsed.data
}

describe('io write tool', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('reports updated for workspace write when pending type is modify even if not cached', async () => {
    hasCachedFileMock.mockReturnValue(false)
    getPendingChangesMock.mockReturnValue([
      {
        id: 'p-1',
        path: 'src/existing.ts',
        type: 'modify',
        fsMtime: 1,
        timestamp: Date.now(),
      },
    ])

    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/existing.ts',
    })

    const result = await writeExecutor(
      {
        path: 'src/existing.ts',
        content: 'next',
      },
      makeContext()
    )

    const data = unwrapOk(result)
    expect(data.action).toBe('modify')
    expect(data.message).toContain('updated')
  })

  it('auto-creates missing agent for single write to agents namespace', async () => {
    const hasAgentMock = vi.fn(async () => false)
    const createAgentMock = vi.fn(async () => ({
      id: 'novel-editor',
    }))
    const readPathMock = vi.fn(async () => null)
    const writePathMock = vi.fn(async () => {})

    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'agent',
      path: 'SOUL.md',
      agentId: 'novel-editor',
      projectId: 'project-1',
      agentManager: {
        hasAgent: hasAgentMock,
        createAgent: createAgentMock,
        readPath: readPathMock,
        writePath: writePathMock,
      },
    })

    const result = await writeExecutor(
      {
        path: 'vfs://agents/novel-editor/SOUL.md',
        content: 'soul',
      },
      makeContext()
    )

    unwrapOk(result)
    expect(createAgentMock).toHaveBeenCalledTimes(0)
    expect(writePathMock).toHaveBeenCalledWith('novel-editor', 'SOUL.md', 'soul')
  })
})
