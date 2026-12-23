import { describe, expect, it, vi } from 'vitest'
import {
  GITIGNORED_PATH_ERROR_CODE,
  GitignoredPathError,
  assertAgentMayRead,
  isGitignoredPathError,
  type GitignoreGateWorkspace,
} from '../gitignore-gate'

describe('gitignore-gate — assertAgentMayRead', () => {
  it('refuses a mounted-root file matched by .gitignore', async () => {
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({
        rootId: 'project:my-root',
        relativePath: 'pkg/debug.log',
      })),
      isGitIgnoredPath: vi.fn(async () => true),
    }

    await expect(assertAgentMayRead(workspace, 'my-root/pkg/debug.log', 'project')).rejects.toThrow(
      GitignoredPathError
    )
    await expect(
      assertAgentMayRead(workspace, 'my-root/pkg/debug.log', 'project')
    ).rejects.toMatchObject({
      code: GITIGNORED_PATH_ERROR_CODE,
      path: 'my-root/pkg/debug.log',
    })
    expect(workspace.isGitIgnoredPath).toHaveBeenCalledWith(
      'pkg/debug.log',
      null,
      'project:my-root',
      'file'
    )
  })

  it('allows a mounted-root file that is not ignored', async () => {
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({ rootId: 'project:my-root', relativePath: 'src/app.ts' })),
      isGitIgnoredPath: vi.fn(async () => false),
    }

    await expect(
      assertAgentMayRead(workspace, 'my-root/src/app.ts', 'project')
    ).resolves.toBeUndefined()
  })

  it('fails open when the mounted-root table is unknown', async () => {
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({
        rootId: null,
        relativePath: 'my-root/.env',
        rootsUnknown: true,
      })),
      isGitIgnoredPath: vi.fn(async () => true),
      readFile: vi.fn(async () => ({ content: '*.env\n' })),
    }

    await expect(assertAgentMayRead(workspace, 'my-root/.env', 'project')).resolves.toBeUndefined()
    expect(workspace.isGitIgnoredPath).not.toHaveBeenCalled()
    expect(workspace.readFile).not.toHaveBeenCalled()
  })

  it('fails open when the ignore check itself throws', async () => {
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({ rootId: 'project:my-root', relativePath: 'pkg/a.log' })),
      isGitIgnoredPath: vi.fn(async () => {
        throw new Error('disk root unreachable')
      }),
    }

    await expect(
      assertAgentMayRead(workspace, 'my-root/pkg/a.log', 'project')
    ).resolves.toBeUndefined()
  })

  it('refuses a browser-only (OPFS) file matched by an ancestor .gitignore', async () => {
    const gitignores: Record<string, string> = {
      'git-probe/.gitignore': '*.log\n',
    }
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({ rootId: null, relativePath: 'git-probe/pkg/debug.log' })),
      readFile: vi.fn(async (path: string) => {
        if (path in gitignores) return { content: gitignores[path] }
        throw new Error('NotFoundError')
      }),
    }

    await expect(
      assertAgentMayRead(workspace, 'git-probe/pkg/debug.log', 'project')
    ).rejects.toMatchObject({
      code: GITIGNORED_PATH_ERROR_CODE,
      path: 'git-probe/pkg/debug.log',
    })
    expect(workspace.readFile).toHaveBeenCalledWith('git-probe/.gitignore', null, {
      projectId: 'project',
    })
    expect(workspace.readFile).toHaveBeenCalledWith('git-probe/pkg/.gitignore', null, {
      projectId: 'project',
    })
  })

  it('allows a browser-only (OPFS) file that no .gitignore matches', async () => {
    const workspace: GitignoreGateWorkspace = {
      resolvePath: vi.fn(async () => ({ rootId: null, relativePath: 'git-probe/pkg/app.ts' })),
      readFile: vi.fn(async (path: string) => {
        if (path === 'git-probe/.gitignore') return { content: '*.log\n' }
        throw new Error('NotFoundError')
      }),
    }

    await expect(
      assertAgentMayRead(workspace, 'git-probe/pkg/app.ts', 'project')
    ).resolves.toBeUndefined()
  })

  it('allows reads when no workspace is available', async () => {
    await expect(assertAgentMayRead(null, 'my-root/.env', 'project')).resolves.toBeUndefined()
    await expect(assertAgentMayRead(undefined, 'my-root/.env', 'project')).resolves.toBeUndefined()
  })

  it('recognizes its own error type', () => {
    const error = new GitignoredPathError('my-root/.env')
    expect(isGitignoredPathError(error)).toBe(true)
    expect(isGitignoredPathError(new Error('nope'))).toBe(false)
    expect(error.message).toContain('.gitignore')
  })
})
