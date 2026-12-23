import { describe, expect, it } from 'vitest'
import { isOpfsTopLevelEntry, listOpfsTopLevelEntries } from '@/opfs/workspace/opfs-top-level'

function makeDirHandle(entries: Array<[string, 'directory' | 'file']>): FileSystemDirectoryHandle {
  return {
    kind: 'directory',
    name: 'files',
    entries: async function* () {
      for (const [name, kind] of entries) {
        yield [name, { kind, name }] as unknown as [string, FileSystemHandle]
      }
    },
  } as unknown as FileSystemDirectoryHandle
}

describe('opfs top-level entries', () => {
  it('lists directory and file entries under files/', async () => {
    const filesDir = makeDirHandle([
      ['git-probe', 'directory'],
      ['notes.md', 'file'],
    ])

    expect(await listOpfsTopLevelEntries(filesDir)).toEqual([
      { name: 'git-probe', kind: 'directory' },
      { name: 'notes.md', kind: 'file' },
    ])
  })

  it('matches entries by exact name only', async () => {
    const filesDir = makeDirHandle([['git-probe', 'directory']])

    expect(await isOpfsTopLevelEntry(filesDir, 'git-probe')).toBe(true)
    expect(await isOpfsTopLevelEntry(filesDir, 'git-probe/hello.txt')).toBe(false)
    expect(await isOpfsTopLevelEntry(filesDir, 'other')).toBe(false)
    expect(await isOpfsTopLevelEntry(filesDir, '')).toBe(false)
  })

  it('answers empty instead of throwing when the handle cannot be listed', async () => {
    const broken = {
      kind: 'directory',
      name: 'files',
      entries: () => {
        throw new Error('OPFS unavailable')
      },
    } as unknown as FileSystemDirectoryHandle

    expect(await listOpfsTopLevelEntries(broken)).toEqual([])
    expect(await isOpfsTopLevelEntry(broken, 'git-probe')).toBe(false)
  })

  it('probes with getDirectoryHandle/getFileHandle instead of enumerating entries()', async () => {
    const entries = async function* () {
      throw new Error('entries() must not be called on the probe path')
    }
    const filesDir = {
      kind: 'directory',
      name: 'files',
      entries,
      getDirectoryHandle: async (name: string) => {
        if (name === 'git-probe')
          return { kind: 'directory', name } as unknown as FileSystemDirectoryHandle
        throw new Error(`NotFoundError: ${name}`)
      },
      getFileHandle: async (name: string) => {
        if (name === 'notes.md') return { kind: 'file', name } as unknown as FileSystemFileHandle
        throw new Error(`NotFoundError: ${name}`)
      },
    } as unknown as FileSystemDirectoryHandle

    expect(await isOpfsTopLevelEntry(filesDir, 'git-probe')).toBe(true)
    expect(await isOpfsTopLevelEntry(filesDir, 'notes.md')).toBe(true)
    expect(await isOpfsTopLevelEntry(filesDir, 'other')).toBe(false)
    expect(await isOpfsTopLevelEntry(filesDir, 'git-probe/hello.txt')).toBe(false)
  })

  it('falls back to entries() when the handle exposes no lookup API', async () => {
    const filesDir = makeDirHandle([['git-probe', 'directory']])
    expect(await isOpfsTopLevelEntry(filesDir, 'git-probe')).toBe(true)
    expect(await isOpfsTopLevelEntry(filesDir, 'notes.md')).toBe(false)
  })
})
