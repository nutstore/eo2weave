import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../tool-types'

const findByProjectMock = vi.hoisted(() => vi.fn())
const isOpfsTopLevelMock = vi.hoisted(() => vi.fn())
const listOpfsTopLevelNamesMock = vi.hoisted(() => vi.fn())

vi.mock('@/sqlite/repositories/project-root.repository', () => ({
  getProjectRootRepository: () => ({ findByProject: findByProjectMock }),
}))

vi.mock('@/opfs/workspace/opfs-top-level', () => ({
  isWorkspaceOpfsTopLevelEntry: isOpfsTopLevelMock,
  listWorkspaceOpfsTopLevelNames: listOpfsTopLevelNamesMock,
}))

vi.mock('../vfs-resolver', () => ({
  isVfsPath: (path: string) => path.startsWith('vfs://'),
}))

import { validateRootPrefix } from '../path-guards'

const context = { projectId: 'project-1', workspaceId: 'ws-1' } as unknown as ToolContext

describe('validateRootPrefix — OPFS top-level lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findByProjectMock.mockResolvedValue([{ name: 'my-root' }])
    isOpfsTopLevelMock.mockResolvedValue(false)
    listOpfsTopLevelNamesMock.mockResolvedValue(['git-probe'])
  })

  it('accepts a mounted-root prefix without touching OPFS at all', async () => {
    const result = await validateRootPrefix('read', 'my-root/src/app.ts', context)

    expect(result).toBeNull()
    expect(isOpfsTopLevelMock).not.toHaveBeenCalled()
    expect(listOpfsTopLevelNamesMock).not.toHaveBeenCalled()
  })

  it('accepts a browser-only top-level folder via a single probe, without enumerating files/', async () => {
    isOpfsTopLevelMock.mockResolvedValue(true)

    const result = await validateRootPrefix('read', 'git-probe/hello.txt', context)

    expect(result).toBeNull()
    expect(isOpfsTopLevelMock).toHaveBeenCalledWith('ws-1', 'git-probe')
    expect(listOpfsTopLevelNamesMock).not.toHaveBeenCalled()
  })

  it('rejects an unknown prefix and lists top-level entries in the error', async () => {
    const result = await validateRootPrefix('read', 'nope/file.ts', context)

    expect(result).not.toBeNull()
    const envelope = JSON.parse(result!) as {
      ok: boolean
      error: { code: string; message: string; details?: Record<string, unknown> }
    }
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('missing_root_prefix')
    expect(envelope.error.message).toContain('my-root')
    expect(envelope.error.message).toContain('git-probe')
    expect(envelope.error.details?.mounted_roots).toEqual(['my-root'])
    expect(envelope.error.details?.opfs_top_level).toEqual(['git-probe'])
  })

  it('skips validation when the project has no mounted roots', async () => {
    findByProjectMock.mockResolvedValue([])

    const result = await validateRootPrefix('read', 'anything/here.ts', context)

    expect(result).toBeNull()
    expect(isOpfsTopLevelMock).not.toHaveBeenCalled()
    expect(listOpfsTopLevelNamesMock).not.toHaveBeenCalled()
  })
})
