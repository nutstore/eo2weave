import { describe, it, expect, beforeEach, vi } from 'vitest'
import { makeOpfsRoot } from '@/opfs/git/__tests__/opfs-mock'
import { makeOpfsFs } from '@/opfs/git/fs-adapter'
import { removeRootMirrorDirs } from '../root-mirror-cleanup'

/** Directory names directly under `dir`, sorted. */
async function names(dir: FileSystemDirectoryHandle): Promise<string[]> {
  const out: string[] = []
  for await (const name of (dir as unknown as { keys(): AsyncIterableIterator<string> }).keys()) {
    out.push(name)
  }
  return out.sort()
}

async function dirAt(root: FileSystemDirectoryHandle, ...segments: string[]): Promise<FileSystemDirectoryHandle> {
  let current = root
  for (const segment of segments) {
    current = await current.getDirectoryHandle(segment, { create: true })
  }
  return current
}

describe('removeRootMirrorDirs', () => {
  let opfsRoot: FileSystemDirectoryHandle

  beforeEach(() => {
    opfsRoot = makeOpfsRoot()
    Object.defineProperty(navigator, 'storage', {
      value: { getDirectory: vi.fn(async () => opfsRoot) },
      configurable: true,
    })
  })

  it('removes the root mirror from every workspace of the project', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const ws2Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2', 'files')
    // The mirror is a directory with content — removal must be recursive.
    await dirAt(ws1Files, 'my-root', 'nested')
    await dirAt(ws1Files, 'other-root')
    await dirAt(ws2Files, 'my-root')
    await dirAt(ws2Files, 'other-root')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(2)
    expect(await names(ws1Files)).toEqual(['other-root'])
    expect(await names(ws2Files)).toEqual(['other-root'])
  })

  it('leaves other projects untouched', async () => {
    const mine = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const theirs = await dirAt(opfsRoot, 'projects', 'proj-2', 'workspaces', 'ws-1', 'files')
    await dirAt(mine, 'my-root')
    await dirAt(theirs, 'my-root')

    await removeRootMirrorDirs('proj-1', 'my-root')

    expect(await names(mine)).toEqual([])
    expect(await names(theirs)).toEqual(['my-root'])
  })

  it('skips workspaces that have no files directory or no mirror', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    await dirAt(ws1Files, 'my-root')
    await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2') // no files dir
    const ws3Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-3', 'files')
    await dirAt(ws3Files, 'unrelated')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(1)
    expect(await names(ws3Files)).toEqual(['unrelated'])
  })

  it('skips a directory whose .git is a file rather than a directory', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    await dirAt(ws1Files, 'my-root')
    const fs = makeOpfsFs(opfsRoot)
    // A `.git` file is not a plain mirror either — a worktree/submodule pointer
    // counts as real repo content, so leave the directory alone.
    await fs.promises.writeFile(
      'projects/proj-1/workspaces/ws-1/files/my-root/.git',
      'gitdir: elsewhere'
    )

    expect(await removeRootMirrorDirs('proj-1', 'my-root')).toBe(0)
    expect(await names(ws1Files)).toEqual(['my-root'])
  })

  it('returns 0 when the project has no workspace directory', async () => {
    expect(await removeRootMirrorDirs('missing-project', 'my-root')).toBe(0)
  })

  it('skips directories that are OPFS-native git repositories', async () => {
    const ws1Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-1', 'files')
    const ws2Files = await dirAt(opfsRoot, 'projects', 'proj-1', 'workspaces', 'ws-2', 'files')
    // ws-1 holds a real git repo cloned under the same name the unmounted
    // root had — it must survive (unpushed commits would be lost).
    const repo = await dirAt(ws1Files, 'my-root', '.git', 'objects')
    await dirAt(repo, 'pack')
    // ws-2 holds the plain mirror — it must be removed.
    await dirAt(ws2Files, 'my-root')

    const removed = await removeRootMirrorDirs('proj-1', 'my-root')

    expect(removed).toBe(1)
    expect(await names(ws1Files)).toEqual(['my-root'])
    expect(await names(ws2Files)).toEqual([])
  })
})
