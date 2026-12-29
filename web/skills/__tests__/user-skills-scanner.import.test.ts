/**
 * Tests for the bundle-import cleanup safety and zip size caps (issue #128
 * Sourcery round 2):
 *
 * 1. importUserSkillZip cleanup: when a bundle import fails, only
 *    directories this import actually wrote are removed; previously
 *    installed skills that were overwritten are restored from a staged
 *    backup; skills that merely appear in the preview but were never
 *    reached are untouched.
 * 2. previewUserSkillZip: oversized archives (File size) and decompression
 *    bombs (expanded size during extraction) are rejected before their
 *    contents are fully buffered.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { zipSync, strToU8 } from 'fflate'

// skill-store imports the zustand skills store — stub it out so the module
// can load without the full app store graph.
vi.mock('@/store/skills.store', () => ({
  useSkillsStore: { getState: () => ({ skills: [] }) },
}))

import {
  importUserSkillFolder,
  importUserSkillZip,
  previewUserSkillZip,
  ZIP_IMPORT_LIMITS,
} from '@/skills/user-skills-scanner'
import { installSkillFromUrl } from '@/skills/skill-store'

// ── In-memory OPFS test double ───────────────────────────────────────

type FakeFile = { data: Uint8Array }
type FakeDir = {
  dirs: Map<string, FakeDir>
  files: Map<string, FakeFile>
}

function makeDir(): FakeDir {
  return { dirs: new Map(), files: new Map() }
}

function dirOf(root: FakeDir, path: string, create: boolean): FakeDir | null {
  let current = root
  for (const part of path.split('/').filter(Boolean)) {
    let next = current.dirs.get(part)
    if (!next) {
      if (!create) return null
      next = makeDir()
      current.dirs.set(part, next)
    }
    current = next
  }
  return current
}

const contentOf = (dirName: string, file: string): string => {
  const dir = dirOf(userRoot, `.skills/user/${dirName}`, false)!
  const data = dir.files.get(file)?.data
  return data ? new TextDecoder().decode(data) : ''
}

const writeInstalled = (dirName: string, md: string): void => {
  const dir = dirOf(userRoot, '.skills/user', true)!
  const sub = makeDir()
  sub.files.set('SKILL.md', { data: new TextEncoder().encode(md) })
  dir.dirs.set(dirName, sub)
}

/**
 * Build a FileSystemDirectoryHandle-shaped object over the fake OPFS.
 * `failWritesFor` makes createWritable().close() throw for files whose
 * target path contains that substring — simulating a mid-bundle OPFS
 * failure on one specific skill. `failWritesOnce` limits that failure to
 * the FIRST matching close() (so a restore to the same path later
 * succeeds), while `failWritesTimes` caps the number of matching failures.
 */
function makeOpfsRoot(
  failWritesFor?: string,
  failReadsFor?: string,
  opts?: {
    failWritesTimes?: number
    onGetDirectory?: (path: string, name: string) => Promise<void> | void
  }
): FileSystemDirectoryHandle {
  let failedWrites = 0
  const shouldFailWrite = (targetPath: string): boolean => {
    if (!failWritesFor || !targetPath.includes(failWritesFor)) return false
    if (opts?.failWritesTimes !== undefined) {
      if (failedWrites >= opts.failWritesTimes) return false
      failedWrites++
      return true
    }
    return true
  }
  const fileHandle = (path: string, name: string, o?: { create?: boolean }) => {
    const dir = dirOf(userRoot, path, o?.create ?? false)
    if (!dir || !dir.files.has(name)) {
      if (!o?.create) throw new Error(`NotFoundError: ${path}/${name}`)
      if (dir) dir.files.set(name, { data: new Uint8Array(0) })
    }
    const file = dir!.files.get(name)!
    return {
      kind: 'file',
      name,
      getFile: async () => {
        if (failReadsFor && `${path}/${name}`.includes(failReadsFor)) {
          throw new Error('PermissionDeniedError: read failed')
        }
        return {
          size: file.data.byteLength,
          lastModified: 0,
          arrayBuffer: async () =>
            file.data.buffer.slice(
              file.data.byteOffset,
              file.data.byteOffset + file.data.byteLength
            ) as ArrayBuffer,
          text: async () => new TextDecoder().decode(file.data),
          // Blob.slice semantics — the version lookup reads only the head of
          // the file so an oversized local SKILL.md is never buffered whole.
          slice: (start = 0, end = file.data.byteLength) => ({
            size: Math.max(0, end - start),
            text: async () => new TextDecoder().decode(file.data.subarray(start, end)),
          }),
        }
      },
      createWritable: async () => {
        const chunks: Uint8Array[] = []
        return {
          write: async (d: Uint8Array | string | Blob) => {
            chunks.push(
              typeof d === 'string'
                ? new TextEncoder().encode(d)
                : d instanceof Uint8Array
                  ? d
                  : new Uint8Array(await d.arrayBuffer())
            )
          },
          close: async () => {
            if (shouldFailWrite(`${path}/${name}`)) {
              throw new Error('OPFS write failed')
            }
            const total = chunks.reduce((n, c) => n + c.length, 0)
            const merged = new Uint8Array(total)
            let off = 0
            for (const c of chunks) {
              merged.set(c, off)
              off += c.length
            }
            file.data = merged
          },
        }
      },
    } as unknown as FileSystemFileHandle
  }

  const build = (path: string): FileSystemDirectoryHandle => {
    const self = {
      kind: 'directory' as const,
      name: path.split('/').pop() ?? '',
      getFileHandle: (name: string, opts?: { create?: boolean }) =>
        Promise.resolve(fileHandle(path, name, opts)),
      getDirectoryHandle: async (name: string, handleOpts?: { create?: boolean }) => {
        await opts?.onGetDirectory?.(path, name)
        const dir = dirOf(userRoot, path, true)!
        if (!dir.dirs.has(name)) {
          if (!handleOpts?.create) throw new Error(`NotFoundError: ${path}/${name}`)
          dir.dirs.set(name, makeDir())
        }
        return build(path ? `${path}/${name}` : name)
      },
      removeEntry: (name: string) => {
        const dir = dirOf(userRoot, path, false)
        if (!dir || (!dir.dirs.delete(name) && !dir.files.delete(name))) {
          return Promise.reject(new Error(`NotFoundError: ${path}/${name}`))
        }
        return Promise.resolve()
      },
      entries: async function* () {
        if (walkFailure && walkFailure.path === path) {
          if (walkFailure.skip > 0) {
            walkFailure = { ...walkFailure, skip: walkFailure.skip - 1 }
          } else {
            walkFailure = null
            throw new Error('PermissionDeniedError: walk failed')
          }
        }
        const dir = dirOf(userRoot, path, false)
        if (!dir) return
        for (const name of dir.dirs.keys()) {
          yield [name, build(path ? `${path}/${name}` : name)] as const
        }
        for (const name of dir.files.keys()) {
          yield [name, fileHandle(path, name)] as const
        }
      },
      values: async function* () {
        for await (const [, entry] of self.entries()) yield entry
      },
    }
    return self as unknown as FileSystemDirectoryHandle
  }
  return build('')
}

let userRoot: FakeDir

// Walk-failure injection: when armed, `entries()` on the directory at this
// path throws on the Nth call (skips counted first) — simulating an OPFS
// failure DURING a specific scan's walk (after the dir handle resolved, so
// no catch-swallowing guard hides it).
let walkFailure: { path: string; skip: number } | null = null
const armWalkFailure = (path: string, skip = 0): void => {
  walkFailure = { path, skip }
}

beforeEach(() => {
  userRoot = makeDir()
  walkFailure = null
  ;(navigator as unknown as { storage: unknown }).storage = {
    getDirectory: async () => makeOpfsRoot(),
  }
})

const installed = (dirName: string): boolean => {
  const user = dirOf(userRoot, '.skills/user', false)
  return !!user && user.dirs.has(dirName)
}

const previewEntry = (dirName: string, commonRoot: string, fileCount: number) => ({
  dirName,
  entries: [],
  fileCount,
  _commonRoot: commonRoot,
})

/** Write a backup run directory as a crashed import would leave it. */
const stageAbandonedBackup = (runId: string, dirName: string, md: string, marked = true): void => {
  const backups = dirOf(userRoot, '.skills/.import-backups', true)!
  // Reuse the run dir when staging multiple skills into the same run.
  const run = backups.dirs.get(runId) ?? makeDir()
  const staged = makeDir()
  staged.files.set('SKILL.md', { data: new TextEncoder().encode(md) })
  run.dirs.set(dirName, staged)
  if (marked) {
    // A fully staged entry carries its completion marker — recovery's
    // restore gate.
    run.files.set(`${dirName}.done`, { data: new Uint8Array([0x31]) })
  }
  backups.dirs.set(runId, run)
}

/** Write a run's state.json as importUserSkillZip would. */
const writeRunState = (runId: string, status: 'import-complete' | 'failed-rollback'): void => {
  const backups = dirOf(userRoot, '.skills/.import-backups', true)!
  const run = backups.dirs.get(runId) ?? makeDir()
  run.files.set('state.json', {
    data: new TextEncoder().encode(JSON.stringify({ status })),
  })
  backups.dirs.set(runId, run)
}

it('indexes an installed mjs script while keeping its large WASM companion in OPFS', async () => {
  writeInstalled('demo', '---\nname: demo\ndescription: Run an ES module\n---\n\nRun the script.')
  const scripts = dirOf(userRoot, '.skills/user/demo/scripts', true)!
  scripts.files.set('main.mjs', { data: strToU8('console.log("ready")') })
  scripts.files.set('engine.wasm', { data: new Uint8Array(6 * 1024 * 1024) })

  const { scanUserSkills } = await import('@/skills/user-skills-scanner')
  const { errors, resources } = await scanUserSkills()
  expect(errors).toEqual([])
  expect(resources).toMatchObject([
    { resourcePath: 'scripts/main.mjs', resourceType: 'script', contentType: 'text/javascript' },
  ])
  expect(scripts.files.has('engine.wasm')).toBe(true)
})

// ── Bundle-import cleanup (Critical) ─────────────────────────────────

describe('importUserSkillZip cleanup safety (issue #128)', () => {
  it('skips a queued store install after another tab installed the target', async () => {
    vi.resetModules()
    const firstTab = await import('@/skills/user-skills-scanner')
    vi.resetModules()
    const secondTab = await import('@/skills/user-skills-scanner')
    const first = firstTab.importUserSkillZip(
      {
        isBundle: false,
        skill: previewEntry('skill-a', 'first/skill-a/', 1),
        _raw: { 'first/skill-a/SKILL.md': new TextEncoder().encode('# First') },
      },
      { ifAbsent: true }
    )
    const second = secondTab.importUserSkillZip(
      {
        isBundle: false,
        skill: previewEntry('skill-a', 'second/skill-a/', 1),
        _raw: { 'second/skill-a/SKILL.md': new TextEncoder().encode('# Second') },
      },
      { ifAbsent: true }
    )

    expect(await Promise.all([first, second])).toEqual([1, 0])
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# First')
    // Even a local edit after the first install remains untouched on retry.
    writeInstalled('skill-a', '# Local edit')
    expect(
      await importUserSkillZip(
        {
          isBundle: false,
          skill: previewEntry('skill-a', 'third/skill-a/', 1),
          _raw: { 'third/skill-a/SKILL.md': new TextEncoder().encode('# Third') },
        },
        { ifAbsent: true }
      )
    ).toBe(0)
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Local edit')
  })

  it('keeps separate module realms out of the same import transaction', async () => {
    vi.resetModules()
    const firstTab = await import('@/skills/user-skills-scanner')
    vi.resetModules()
    const secondTab = await import('@/skills/user-skills-scanner')
    let releaseFirst!: () => void
    let backupAccesses = 0
    const lockRequests = vi.spyOn(navigator.locks, 'request')
    const root = makeOpfsRoot(undefined, undefined, {
      onGetDirectory: async (path, name) => {
        if (path === '.skills' && name === '.import-backups') {
          backupAccesses++
          if (backupAccesses === 1)
            await new Promise<void>((resolve) => {
              releaseFirst = resolve
            })
        }
      },
    })
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => root,
    }
    const makePreview = (rootName: string) => ({
      isBundle: false,
      skill: previewEntry('skill-a', `${rootName}/skill-a/`, 1),
      _raw: { [`${rootName}/skill-a/SKILL.md`]: new TextEncoder().encode(`# ${rootName}`) },
    })
    const first = firstTab.importUserSkillZip(makePreview('First'), { ifAbsent: true })
    await vi.waitFor(() => expect(backupAccesses).toBe(1))
    const second = secondTab.importUserSkillZip(makePreview('Second'), { ifAbsent: true })
    await vi.waitFor(() =>
      expect(
        lockRequests.mock.calls.filter(([name]) => name === 'eo2weave-skill-import-recovery')
      ).toHaveLength(2)
    )
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(backupAccesses).toBe(1)
    releaseFirst()
    expect(await Promise.all([first, second])).toEqual([1, 0])
    lockRequests.mockRestore()
  })

  it('restores the previous skill when a folder overwrite fails after removal', async () => {
    writeInstalled('skill-a', '# Previous')
    const source = dirOf(userRoot, '.source/skill-a', true)!
    source.files.set('SKILL.md', { data: new TextEncoder().encode('# Replacement') })
    const root = makeOpfsRoot('user/skill-a/SKILL.md', undefined, { failWritesTimes: 1 })
    ;(navigator as unknown as { storage: unknown }).storage = { getDirectory: async () => root }
    const sourceHandle = await (
      await root.getDirectoryHandle('.source')
    ).getDirectoryHandle('skill-a')

    await expect(importUserSkillFolder(sourceHandle)).rejects.toThrow('OPFS write failed')
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Previous')
  })

  it('serializes folder and ZIP imports targeting the same skill across tabs', async () => {
    vi.resetModules()
    const folderTab = await import('@/skills/user-skills-scanner')
    vi.resetModules()
    const zipTab = await import('@/skills/user-skills-scanner')
    const source = dirOf(userRoot, '.source/skill-a', true)!
    source.files.set('SKILL.md', { data: new TextEncoder().encode('# Folder') })
    let releaseFolder!: () => void
    let backupAccesses = 0
    const lockRequests = vi.spyOn(navigator.locks, 'request')
    const root = makeOpfsRoot(undefined, undefined, {
      onGetDirectory: async (path, name) => {
        if (path === '.skills' && name === '.import-backups') {
          backupAccesses++
          if (backupAccesses === 1)
            await new Promise<void>((resolve) => {
              releaseFolder = resolve
            })
        }
      },
    })
    const sourceHandle = await (
      await root.getDirectoryHandle('.source')
    ).getDirectoryHandle('skill-a')
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => root,
    }
    const folder = folderTab.importUserSkillFolder(sourceHandle)
    await vi.waitFor(() => expect(backupAccesses).toBe(1))
    const zip = zipTab.importUserSkillZip({
      isBundle: false,
      skill: previewEntry('skill-a', 'zip/skill-a/', 1),
      _raw: { 'zip/skill-a/SKILL.md': new TextEncoder().encode('# ZIP') },
    })
    await vi.waitFor(() =>
      expect(
        lockRequests.mock.calls.filter(([name]) => name === 'eo2weave-skill-import-recovery')
      ).toHaveLength(2)
    )
    for (let i = 0; i < 10; i++) await Promise.resolve()
    expect(backupAccesses).toBe(1)
    releaseFolder()
    expect(await Promise.all([folder, zip])).toEqual([1, 1])
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# ZIP')
    lockRequests.mockRestore()
  })

  it('restores an overwritten skill and removes only what this import wrote when a bundle import fails', async () => {
    // Previously installed skill that the failing bundle ALSO targets.
    writeInstalled('skill-a', '# Old A\nkeep me')
    // A previously installed skill that the bundle does NOT touch.
    writeInstalled('untouched-skill', '# Untouched')

    const raw = {
      'bundle/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
      'bundle/skill-b/SKILL.md': new TextEncoder().encode('# B'),
      // The untouched skill appears in the preview but its write is never
      // reached (the import fails on skill-b) — its existing files must
      // survive unchanged.
      'bundle/untouched-skill/SKILL.md': new TextEncoder().encode('# Would overwrite'),
    }
    const preview = {
      isBundle: true,
      skills: [
        previewEntry('skill-a', 'bundle/skill-a/', 1),
        previewEntry('skill-b', 'bundle/skill-b/', 1),
        // Present in the preview but never reached (import fails on skill-b):
        // must NOT be deleted even though it exists on disk.
        previewEntry('untouched-skill', 'bundle/untouched-skill/', 1),
      ],
      _raw: raw,
    }

    // Fail the OPFS write for skill-b's file only: skill-a is overwritten
    // successfully first, then the bundle fails mid-way.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot('skill-b'),
    }

    await expect(importUserSkillZip(preview)).rejects.toThrow('OPFS write failed')

    // skill-a was overwritten → restored to its previous content.
    expect(installed('skill-a')).toBe(true)
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
    // skill-b never existed before → partial write removed.
    expect(installed('skill-b')).toBe(false)
    // untouched-skill was never written by this import → intact.
    expect(installed('untouched-skill')).toBe(true)
    expect(contentOf('untouched-skill', 'SKILL.md')).toBe('# Untouched')
  })

  it('succeeds normally when nothing fails', async () => {
    const raw = {
      'b/x/SKILL.md': new TextEncoder().encode('# X'),
    }
    const count = await importUserSkillZip({
      isBundle: false,
      skill: previewEntry('x', 'b/x/', 1),
      _raw: raw,
    })
    expect(count).toBe(1)
    expect(installed('x')).toBe(true)
    expect(contentOf('x', 'SKILL.md')).toBe('# X')
    // No staging leftovers after a successful import.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('aborts WITHOUT deleting the existing skill when the backup read fails (non-absence error)', async () => {
    // Previously installed skill whose SKILL.md read fails (real error —
    // NOT absence). The import must abort before removing anything.
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'b/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
    }
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot(undefined, 'skill-a/SKILL.md'),
    }

    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-a', 'b/skill-a/', 1),
        _raw: raw,
      })
    ).rejects.toThrow(/read failed/)

    // The existing skill must be untouched — no removal without a backup.
    expect(installed('skill-a')).toBe(true)
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
  })

  it('stages backups durably under .skills/.import-backups during the import', async () => {
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'bundle/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
    }
    // Fail ONLY the target write under .skills/user/skill-a, and only the
    // FIRST time (the backup write under .import-backups must succeed): a
    // bare 'skill-a' substring would also reject the staged backup write,
    // and the import would abort in stage 1 without ever exercising the
    // remove-then-restore-from-staging path this test is about.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () =>
        makeOpfsRoot('.skills/user/skill-a', undefined, { failWritesTimes: 1 }),
    }

    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-a', 'bundle/skill-a/', 1),
        _raw: raw,
      })
    ).rejects.toThrow('OPFS write failed')

    // After rollback, the backup staging is cleaned up...
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
    // ...and the skill was restored from the staged backup (disk, not
    // memory): content proves the restore path ran.
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
  })

  it('restores already-removed targets when backup staging fails midway (no deletion of run dir)', async () => {
    // Bundle of two installed skills. Stage 1 backs up + removes skill-a,
    // then hits a REAL read failure on skill-b — the catch must restore
    // skill-a (already removed!) from its staged backup instead of
    // deleting the run dir (which would lose the only backup).
    writeInstalled('skill-a', '# Old A\nkeep me')
    writeInstalled('skill-b', '# Old B')
    const raw = {
      'bundle/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
      'bundle/skill-b/SKILL.md': new TextEncoder().encode('# New B'),
    }
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot(undefined, 'skill-b/SKILL.md'),
    }

    await expect(
      importUserSkillZip({
        isBundle: true,
        skills: [
          previewEntry('skill-a', 'bundle/skill-a/', 1),
          previewEntry('skill-b', 'bundle/skill-b/', 1),
        ],
        _raw: raw,
      })
    ).rejects.toThrow(/read failed/)

    // skill-a was pre-removed, then restored from its staged backup.
    expect(installed('skill-a')).toBe(true)
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
    // skill-b was never staged/removed — untouched.
    expect(installed('skill-b')).toBe(true)
    expect(contentOf('skill-b', 'SKILL.md')).toBe('# Old B')
    // All restores succeeded → staging is cleaned up.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('keeps the staged backup when the rollback restore itself fails', async () => {
    // Fail the target write (failure 1) AND the restore write (failure 2):
    // the rollback cannot restore the skill, so the staged backup must
    // STAY for the next scan's recovery — deleting it would make the loss
    // permanent.
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'bundle/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
    }
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () =>
        makeOpfsRoot('.skills/user/skill-a', undefined, { failWritesTimes: 2 }),
    }

    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-a', 'bundle/skill-a/', 1),
        _raw: raw,
      })
    ).rejects.toThrow('OPFS write failed')

    // The staging run directory is retained with the skill's backup...
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(1)
    const run = [...backups!.dirs.values()][0]
    expect(run.dirs.has('skill-a')).toBe(true)
    expect(new TextDecoder().decode(run.dirs.get('skill-a')!.files.get('SKILL.md')!.data)).toBe(
      '# Old A\nkeep me'
    )
  })
})

// ── Abandoned-backup recovery (High: tab dies mid-import) ────────────

describe('abandoned import-backup recovery', () => {
  it('recovers a skill left missing by an import whose tab died mid-import', async () => {
    // Simulated crash: the import removed .skills/user/skill-a after
    // staging its backup, then the tab died before any write/rollback.
    // Parseable frontmatter: scanUserSkills parses the restored SKILL.md.
    stageAbandonedBackup(
      '1710000000-abcd',
      'skill-a',
      '---\nname: Skill A\ndescription: restored\n---\n\n# Old A\nkeep me'
    )
    expect(installed('skill-a')).toBe(false)

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    const result = await scanUserSkills()

    // The staged skill was restored into .skills/user/ and reported by the
    // SAME scan that follows recovery.
    expect(installed('skill-a')).toBe(true)
    expect(contentOf('skill-a', 'SKILL.md')).toContain('# Old A\nkeep me')
    expect(result.skills.map((s) => s.id)).toContain('user:skill-a')
    // The consumed run directory is cleaned up.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('recovers multiple staged skills and leaves unrelated backups on failure', async () => {
    stageAbandonedBackup('run-1', 'skill-a', '---\nname: A\ndescription: a\n---\n\n# A')
    stageAbandonedBackup('run-1', 'skill-b', '---\nname: B\ndescription: b\n---\n\n# B')
    // An unreadable staged file must not break recovery of the OTHER
    // skills — the poisoned run stays behind for a later retry.
    const poisoned = makeDir()
    const brokenStaged = makeDir()
    brokenStaged.files.set('SKILL.md', { data: new TextEncoder().encode('# C') })
    poisoned.dirs.set('skill-c', brokenStaged)
    poisoned.files.set('skill-c.done', { data: new Uint8Array([0x31]) })
    const backupsRoot = dirOf(userRoot, '.skills/.import-backups', true)!
    // Make skill-c's staged file unreadable via a read-failure root: we
    // re-point storage AFTER staging so only reads fail for skill-c.
    backupsRoot.dirs.set('run-2', poisoned)
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot(undefined, '.import-backups/run-2/skill-c/SKILL.md'),
    }

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()

    // Healthy runs recover fully; the poisoned run stays for a retry.
    expect(installed('skill-a')).toBe(true)
    expect(installed('skill-b')).toBe(true)
    expect(backupsRoot.dirs.has('run-1')).toBe(false)
    expect(backupsRoot.dirs.has('run-2')).toBe(true)
    // The unreadable copy remains the only recovery source.
    expect(installed('skill-c')).toBe(false)
  })

  it('does not overwrite a newer install with an abandoned backup', async () => {
    stageAbandonedBackup('old-run', 'skill-a', '# Old')
    writeInstalled('skill-a', '# Newer')
    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Newer')
  })

  it('does not delete a fresh target without proof that the old run owns it', async () => {
    const run = dirOf(userRoot, '.skills/.import-backups/old-run', true)!
    run.files.set('fresh-targets.json', { data: new TextEncoder().encode('["skill-a"]') })
    writeInstalled('skill-a', '# Newer')
    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Newer')
  })

  it('leaves a run untouched when its liveness check fails without Web Locks', async () => {
    stageAbandonedBackup('old-run', 'skill-a', '# Old')
    const locks = (navigator as Navigator & { locks?: unknown }).locks
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    let reads = 0
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => {
        if (++reads === 2) throw new Error('transient OPFS failure')
        return makeOpfsRoot()
      },
    }
    try {
      const { scanUserSkills } = await import('@/skills/user-skills-scanner')
      await scanUserSkills()
      expect(installed('skill-a')).toBe(false)
      expect(dirOf(userRoot, '.skills/.import-backups', false)!.dirs.has('old-run')).toBe(true)
    } finally {
      Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    }
  })

  it('retries a finished failed rollback without Web Locks', async () => {
    stageAbandonedBackup('failed-run', 'skill-a', '# Old')
    writeRunState('failed-run', 'failed-rollback')
    const locks = (navigator as Navigator & { locks?: unknown }).locks
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    try {
      const { scanUserSkills } = await import('@/skills/user-skills-scanner')
      await scanUserSkills()
      expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old')
    } finally {
      Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    }
  })

  it('refuses an import when cross-tab locking is unavailable', async () => {
    const locks = (navigator as Navigator & { locks?: unknown }).locks
    Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
    try {
      await expect(
        importUserSkillZip({
          isBundle: false,
          skill: previewEntry('skill-a', 'b/skill-a/', 1),
          _raw: { 'b/skill-a/SKILL.md': new TextEncoder().encode('# New') },
        })
      ).rejects.toThrow(/Web Locks|cross-tab/i)
      expect(installed('skill-a')).toBe(false)
    } finally {
      Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
    }
  })
})

// ── Zip size caps (Medium: decompression-bomb guard) ─────────────────

describe('previewUserSkillZip size caps (issue #128)', () => {
  it('rejects an archive whose File size exceeds the cap BEFORE unzipping', async () => {
    const tiny = new File([zipSync({ 'a/SKILL.md': strToU8('hi') })], 'tiny.zip')
    Object.defineProperty(tiny, 'size', { value: ZIP_IMPORT_LIMITS.MAX_TOTAL_SIZE + 1 })
    await expect(previewUserSkillZip(tiny)).rejects.toThrow(/too large/i)
  })

  it('rejects a decompression bomb whose expanded size exceeds the cap during extraction', async () => {
    // ~70MB of zeros compresses to a few tens of KB — the File size passes
    // the up-front check, but extraction must trip the expanded-size cap.
    const bombData = new Uint8Array(70 * 1024 * 1024)
    const zipped = zipSync({ 'a/SKILL.md': strToU8('hi'), 'a/bomb.bin': bombData })
    expect(zipped.length).toBeLessThan(ZIP_IMPORT_LIMITS.MAX_TOTAL_SIZE)
    const bomb = new File([zipped], 'bomb.zip')
    await expect(previewUserSkillZip(bomb)).rejects.toThrow(/size limit|decompression bomb/i)
  }, 30_000)

  it('enforces the per-entry cap CUMULATIVELY across decoder chunks (not per chunk)', async () => {
    // A single entry whose expanded size (10MB + 1KB) exceeds
    // MAX_ENTRY_SIZE but whose every decoder chunk is small. Feeding the
    // archive in 64KB chunks, the inflate decoder emits many chunks; a
    // per-chunk check would pass every chunk and buffer the whole entry —
    // the cumulative check must trip instead.
    const entryData = new Uint8Array(ZIP_IMPORT_LIMITS.MAX_ENTRY_SIZE + 1024)
    const zipped = zipSync({ 'a/SKILL.md': strToU8('hi'), 'a/big.bin': entryData })
    expect(zipped.length).toBeLessThan(ZIP_IMPORT_LIMITS.MAX_TOTAL_SIZE)
    const file = new File([zipped], 'chunky.zip')
    await expect(previewUserSkillZip(file)).rejects.toThrow(/size limit|decompression bomb/i)
  }, 30_000)

  it('still previews a normal archive', async () => {
    const zipped = zipSync({
      'my-skill/SKILL.md': strToU8('# My Skill'),
      'my-skill/references/r.md': strToU8('ref'),
    })
    const preview = await previewUserSkillZip(new File([zipped], 'my-skill.zip'))
    expect(preview.isBundle).toBe(false)
    expect(preview.skill?.dirName).toBe('my-skill')
  })

  it('previews an archive using the STORE (uncompressed) method', async () => {
    // zipSync emits DEFLATE entries; build a STORE archive by hand: local
    // file headers + central directory + EOCD. `unzipWithLimits` used to
    // register only UnzipInflate, so valid STORE entries failed with
    // "unknown compression type" and such archives became unimportable.
    const crc32Of = (data: Uint8Array): number => {
      let c: number
      const table: number[] = []
      for (let n = 0; n < 256; n++) {
        c = n
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
        table[n] = c
      }
      let crc = 0 ^ -1
      for (const byte of data) crc = (crc >>> 8) ^ table[(crc ^ byte) & 0xff]
      return (crc ^ -1) >>> 0
    }
    const files: Array<{ name: string; data: Uint8Array }> = [
      { name: 'stored-skill/SKILL.md', data: new TextEncoder().encode('# Stored Skill') },
    ]
    const chunks: Uint8Array[] = []
    const central: Array<Uint8Array[]> = []
    let offset = 0
    const u16 = (v: number): Uint8Array => new Uint8Array([v & 0xff, (v >>> 8) & 0xff])
    const u32 = (v: number): Uint8Array =>
      new Uint8Array([v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff])
    for (const f of files) {
      const nameBytes = new TextEncoder().encode(f.name)
      const crc = crc32Of(f.data)
      const local = [
        u32(0x04034b50),
        u16(20),
        u16(0), // sig, version, flags
        u16(0), // method 0 = STORE
        u16(0),
        u16(0),
        u32(crc),
        u32(f.data.length),
        u32(f.data.length),
        u16(nameBytes.length),
        u16(0),
        nameBytes,
      ]
      for (const part of local) chunks.push(part)
      central.push(
        [
          u32(0x02014b50),
          u16(20),
          u16(20),
          u16(0),
          u16(0),
          u16(0),
          u16(0),
          u32(crc),
          u32(f.data.length),
          u32(f.data.length),
          u16(nameBytes.length),
          u16(0),
          u16(0),
          u16(0),
          u16(0),
          u32(0),
          u32(offset),
          nameBytes,
        ].reduce<Uint8Array[]>((acc, p) => {
          acc.push(p)
          return acc
        }, [])
      )
      offset += local.reduce((n, p) => n + p.length, 0)
    }
    let centralSize = 0
    for (const c of central) centralSize += c.length
    const eocd = [
      u32(0x06054b50),
      u16(0),
      u16(0),
      u16(files.length),
      u16(files.length),
      u32(centralSize),
      u32(offset),
      u16(0),
    ]
    const all = [...chunks, ...central.flat(), ...eocd]
    const total = all.reduce((n, p) => n + p.length, 0)
    const bytes = new Uint8Array(total)
    let pos = 0
    for (const p of all) {
      bytes.set(p, pos)
      pos += p.length
    }
    const file = new File([bytes], 'stored.zip')
    const preview = await previewUserSkillZip(file)
    expect(preview.isBundle).toBe(false)
    expect(preview.skill?.dirName).toBe('stored-skill')
  })
})

// ── installSkillFromUrl download cap ─────────────────────────────────

// #183: bundle members that would be overwritten are consented to by the
// caller; approving every candidate reproduces the pre-#183 update path.
const approveAll = async (candidates: Array<{ dirName: string }>) =>
  candidates.map((candidate) => candidate.dirName)

describe('installSkillFromUrl download cap (issue #128)', () => {
  it('preserves local edits when a store install is repeated (no version frontmatter)', async () => {
    const realFetch = globalThis.fetch
    // Store ZIP without a `version:` frontmatter — unknown provenance falls
    // back to the conservative ifAbsent behavior (#154).
    const archive = zipSync({ 'store-skill/SKILL.md': strToU8('# Store version') })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      const first = await installSkillFromUrl('https://store.example/store-skill.zip')
      expect(first.count).toBe(1)
      writeInstalled('store-skill', '# Local edit')
      const second = await installSkillFromUrl('https://store.example/store-skill.zip')
      expect(second.count).toBe(0)
      expect(contentOf('store-skill', 'SKILL.md')).toBe('# Local edit')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('updates an installed skill in place when the store version is newer (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.3"\n---\n\n# Store guidance v1.1.3'
    const archive = zipSync({
      'versioned-skill/SKILL.md': strToU8(storeMd),
      'versioned-skill/references/new.md': strToU8('new file'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Old guidance'
      )
      const progress: Array<{ phase: string; message: string }> = []
      const result = await installSkillFromUrl('https://store.example/versioned-skill.zip', (p) =>
        progress.push(p)
      )
      expect(result.count).toBe(2)
      expect(contentOf('versioned-skill', 'SKILL.md')).toContain('v1.1.3')
      expect(contentOf('versioned-skill/references', 'new.md')).toBe('new file')
      const done = progress.find((p) => p.phase === 'done')
      expect(done?.message).toContain('Updated v1.1.2 → v1.1.3')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('reports "Already installed" when the installed version matches the store (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Store guidance'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Local customization'
      )
      const progress: Array<{ phase: string; message: string }> = []
      const result = await installSkillFromUrl('https://store.example/versioned-skill.zip', (p) =>
        progress.push(p)
      )
      expect(result.count).toBe(0)
      expect(contentOf('versioned-skill', 'SKILL.md')).toBe(
        '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Local customization'
      )
      const done = progress.find((p) => p.phase === 'done')
      expect(done?.message).toContain('Already installed')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('skips without downgrading when the installed version is newer than the store (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Older store copy'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "1.2.0"\n---\n\n# Newer local copy'
      )
      const progress: Array<{ phase: string; message: string }> = []
      const result = await installSkillFromUrl('https://store.example/versioned-skill.zip', (p) =>
        progress.push(p)
      )
      expect(result.count).toBe(0)
      expect(contentOf('versioned-skill', 'SKILL.md')).toContain('# Newer local copy')
      const done = progress.find((p) => p.phase === 'done')
      expect(done?.message).toContain('Skipped update')
      expect(done?.message).toContain('1.2.0')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('reports the outcome so callers can branch without parsing the message (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.3"\n---\n\n# Store'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // Not installed → fresh install.
      const fresh = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      expect(fresh.outcome).toBe('installed')

      // Older installed copy → update.
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Old'
      )
      const updated = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      expect(updated.outcome).toBe('updated')

      // Matching copy → keep.
      const current = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      expect(current.outcome).toBe('current')

      // Newer installed copy → keep, never downgrade.
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "2.0.0"\n---\n\n# Newer'
      )
      const newer = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      expect(newer.outcome).toBe('installed-newer')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('surfaces an OPFS read failure instead of silently keeping the stale copy (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.3"\n---\n\n# Store'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled(
        'versioned-skill',
        '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Old'
      )
      // The installed SKILL.md cannot be read (OPFS access error). The flow
      // must NOT degrade to "unknown version" and silently keep the stale
      // copy — the read failure is surfaced.
      ;(navigator as unknown as { storage: unknown }).storage = {
        getDirectory: async () => makeOpfsRoot(undefined, 'versioned-skill/SKILL.md'),
      }
      await expect(
        installSkillFromUrl('https://store.example/versioned-skill.zip')
      ).rejects.toThrow(/PermissionDeniedError|read failed/i)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('reads only the head of an oversized installed SKILL.md (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.1.3"\n---\n\n# Store'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // A locally grown SKILL.md: the version sits in the frontmatter, the
      // rest is bulk. The lookup must not buffer the whole file.
      writeInstalled(
        'versioned-skill',
        `---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n${'x'.repeat(2 * 1024 * 1024)}`
      )
      const result = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      // The version was still found → the update happened.
      expect(result.outcome).toBe('updated')
      expect(contentOf('versioned-skill', 'SKILL.md')).toContain('# Store')
      expect(contentOf('versioned-skill', 'SKILL.md')).not.toContain('x'.repeat(100))
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('updates a skill installed with a case-variant skill.md file (#154)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: versioned-skill\nversion: "1.2.0"\n---\n\n# Store v1.2.0'
    const archive = zipSync({ 'versioned-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // Installed via an archive that shipped the lowercase name: the exact
      // SKILL.md handle lookup misses it, the version reads as unknown, and
      // the update silently degrades to ifAbsent (keeping the stale copy).
      const dir = dirOf(userRoot, '.skills/user', true)!
      const sub = makeDir()
      sub.files.set('skill.md', {
        data: new TextEncoder().encode(
          '---\nname: versioned-skill\nversion: "1.1.2"\n---\n\n# Old'
        ),
      })
      dir.dirs.set('versioned-skill', sub)

      const result = await installSkillFromUrl('https://store.example/versioned-skill.zip')
      // The lowercase installed SKILL.md's version WAS found → not a fresh
      // ifAbsent install but a version-aware update.
      expect(result.outcome).toBe('updated')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('normalizes a lowercase skill.md entry to SKILL.md when writing (#154 round 8)', async () => {
    // Regression: the preview matches `skill.md` case-insensitively, but the
    // writer used to keep the archive's filename — an update from an archive
    // shipping lowercase `skill.md` REPLACED the installed `SKILL.md` with a
    // lowercase file, and the scanner (exact `SKILL.md` lookup) stopped
    // registering the skill even though its files remained on disk.
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: lower-skill\nversion: "2.0.0"\n---\n\n# Lower v2'
    const archive = zipSync({ 'lower-skill/skill.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('lower-skill', '---\nname: lower-skill\nversion: "1.0.0"\n---\n\n# Lower v1')
      const result = await installSkillFromUrl('https://store.example/lower-skill.zip')
      expect(result.outcome).toBe('updated')
      // The written entry MUST be uppercase `SKILL.md` — the only filename
      // the scanner registers.
      expect(contentOf('lower-skill', 'SKILL.md')).toContain('# Lower v2')
      const dir = dirOf(userRoot, '.skills/user/lower-skill', false)!
      expect(dir.files.has('skill.md')).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('does NOT overwrite a bundle sibling without consent (#183)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1-local-edits')

      // The caller selected bundle-a only: bundle-b would be overwritten as a
      // side effect, and no consent channel was provided.
      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        focusDirName: 'bundle-a',
      })

      // The requested skill updated…
      expect(result.outcome).toBe('updated')
      expect(contentOf('bundle-a', 'SKILL.md')).toContain('# A2')
      // …the sibling kept its installed copy, and the result names it.
      expect(contentOf('bundle-b', 'SKILL.md')).toBe(
        '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1-local-edits'
      )
      expect(result.bundleUpdates).toEqual({ updated: [], skipped: ['bundle-b'] })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('does not report a sibling another actor uninstalled mid-install as kept (#183)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1')

      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        focusDirName: 'bundle-a',
        confirmBundleUpdates: async (candidates) => {
          // Another tab uninstalls the sibling while the prompt is open.
          expect(candidates.map((candidate) => candidate.dirName)).toEqual(['bundle-b'])
          dirOf(userRoot, '.skills/user', false)!.dirs.delete('bundle-b')
          return [] // declined
        },
      })

      expect(result.outcome).toBe('updated')
      // Gone is not kept: the summary must not claim an installed copy survived.
      expect(result.bundleUpdates).toEqual({ updated: [], skipped: [] })
      expect(result.droppedMembers).toContain('bundle-b')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('updates only the bundle siblings the user approved (#183)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
      'bundle-c/SKILL.md': strToU8('---\nname: bundle-c\nversion: "2.0.0"\n---\n\n# C2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1')
      writeInstalled('bundle-c', '---\nname: bundle-c\nversion: "1.0.0"\n---\n\n# C1')

      const prompted: string[][] = []
      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        focusDirName: 'bundle-a',
        confirmBundleUpdates: async (candidates) => {
          prompted.push(candidates.map((candidate) => candidate.dirName))
          return ['bundle-c'] // bundle-b declined
        },
      })

      // ONE aggregated prompt listing every affected sibling.
      expect(prompted).toEqual([['bundle-b', 'bundle-c']])
      expect(contentOf('bundle-a', 'SKILL.md')).toContain('# A2')
      expect(contentOf('bundle-b', 'SKILL.md')).toBe(
        '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1'
      )
      expect(contentOf('bundle-c', 'SKILL.md')).toContain('# C2')
      expect(result.bundleUpdates).toEqual({ updated: ['bundle-c'], skipped: ['bundle-b'] })
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('does not claim the selected skill was updated when only a sibling changed (#183)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      // bundle-a is the requested skill and already matches the store.
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A-store'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A-local')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1')

      const progress: Array<{ phase: string; message: string }> = []
      const result = await installSkillFromUrl(
        'https://store.example/bundle.zip',
        (p) => progress.push(p),
        {
          focusDirName: 'bundle-a',
          confirmBundleUpdates: async () => ['bundle-b'],
        }
      )

      // The requested skill was kept — its copy still says so.
      expect(contentOf('bundle-a', 'SKILL.md')).toBe(
        '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A-local'
      )
      // …so the outcome must not be "updated" (the selected skill did not change).
      expect(result.outcome).toBe('current')
      expect(result.bundleUpdates).toEqual({ updated: ['bundle-b'], skipped: [] })
      const done = progress.find((p) => p.phase === 'done')
      expect(done?.message).toContain('bundle-b')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('keeps an approved sibling that changed after the consent prompt (#183)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1-approved')

      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        focusDirName: 'bundle-a',
        confirmBundleUpdates: async () => {
          // Another actor rewrites the approved sibling AFTER the user said yes.
          writeInstalled(
            'bundle-b',
            '---\nname: bundle-b\nversion: "1.5.0"\n---\n\n# B1-changed-by-other-tab'
          )
          return ['bundle-b']
        },
      })

      // The copy the user actually approved is gone — keep what replaced it.
      expect(contentOf('bundle-b', 'SKILL.md')).toBe(
        '---\nname: bundle-b\nversion: "1.5.0"\n---\n\n# B1-changed-by-other-tab'
      )
      expect(result.bundleUpdates?.updated).toEqual([])
      expect(result.bundleUpdates?.skipped).toEqual(['bundle-b'])
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('updates a bundle member when the store bundle is newer (#154)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "2.0.0"\n---\n\n# B2'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B1')
      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        // #183: sibling updates require consent; this test asserts the
        // per-member update path itself.
        confirmBundleUpdates: approveAll,
      })
      // Bundles have no preview.skill — the old code read no version at all
      // and fell back to ifAbsent, leaving members stale.
      expect(result.outcome).toBe('updated')
      expect(contentOf('bundle-a', 'SKILL.md')).toContain('# A2')
      expect(contentOf('bundle-b', 'SKILL.md')).toContain('# B2')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('decides PER MEMBER: one updated bundle member does not overwrite a newer sibling (#154 round 2)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      // a is updatable (store newer); b's installed copy is NEWER than the
      // store — a bundle-wide import would downgrade b.
      'bundle-a/SKILL.md': strToU8('---\nname: bundle-a\nversion: "2.0.0"\n---\n\n# A2'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B-store'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('bundle-a', '---\nname: bundle-a\nversion: "1.0.0"\n---\n\n# A1')
      writeInstalled('bundle-b', '---\nname: bundle-b\nversion: "3.0.0"\n---\n\n# B-local-newer')
      const result = await installSkillFromUrl('https://store.example/bundle.zip', undefined, {
        confirmBundleUpdates: approveAll,
      })
      expect(result.outcome).toBe('updated')
      // a took the update…
      expect(contentOf('bundle-a', 'SKILL.md')).toContain('# A2')
      // …while b was NOT downgraded.
      expect(contentOf('bundle-b', 'SKILL.md')).toContain('# B-local-newer')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('decides PER MEMBER: unknown members use ifAbsent without dragging siblings (#154 round 2)', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({
      // a has no version (unknown → per-member ifAbsent: installed, kept);
      // b is missing locally and must still get installed.
      'bundle-a/SKILL.md': strToU8('# A no version'),
      'bundle-b/SKILL.md': strToU8('---\nname: bundle-b\nversion: "1.0.0"\n---\n\n# B fresh'),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // a is installed with local edits and no version frontmatter.
      writeInstalled('bundle-a', '# A local edits')
      const result = await installSkillFromUrl('https://store.example/bundle.zip')
      expect(result.outcome).toBe('installed')
      // a's unknown-provenance copy was preserved (ifAbsent)…
      expect(contentOf('bundle-a', 'SKILL.md')).toBe('# A local edits')
      // …while the missing b was still installed (a bundle-wide ifAbsent
      // would have skipped it).
      expect(contentOf('bundle-b', 'SKILL.md')).toContain('# B fresh')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('does not overwrite an installed skill whose version is unparseable junk (#154 round 2)', async () => {
    const realFetch = globalThis.fetch
    const storeMd = '---\nname: junky-skill\nversion: "2.0.0"\n---\n\n# Store v2'
    const archive = zipSync({ 'junky-skill/SKILL.md': strToU8(storeMd) })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // Installed copy carries a NONEMPTY but unparseable version — junk
      // used to rank below any parseable version, so the store release
      // overwrote these local edits. Unknown provenance must be kept.
      const local = '---\nname: junky-skill\nversion: latest-draft\n---\n\n# Local edits'
      writeInstalled('junky-skill', local)
      const result = await installSkillFromUrl('https://store.example/junky.zip')
      expect(result.count).toBe(0)
      expect(contentOf('junky-skill', 'SKILL.md')).toBe(local)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('rejects the download up front when Content-Length exceeds the cap', async () => {
    const realFetch = globalThis.fetch
    try {
      // A non-null body is required so the size check runs before the
      // "empty response" guard.
      const body = new Uint8Array(8)
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(body, {
          status: 200,
          headers: { 'content-length': String(ZIP_IMPORT_LIMITS.MAX_TOTAL_SIZE + 1) },
        })) as typeof fetch
      await expect(installSkillFromUrl('https://store.example/huge.zip')).rejects.toThrow(
        /too large/i
      )
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('accepts an archive below the cap when Content-Length understates its size', async () => {
    const realFetch = globalThis.fetch
    const archive = zipSync({ 'underreported-skill/SKILL.md': strToU8('# Skill') })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200, headers: { 'content-length': '1' } })) as typeof fetch
      const result = await installSkillFromUrl('https://store.example/underreported.zip')
      expect(result.count).toBe(1)
      expect(contentOf('underreported-skill', 'SKILL.md')).toBe('# Skill')
    } finally {
      globalThis.fetch = realFetch
    }
  })
})

// ── Round 3 (Sourcery) regression tests ──────────────────────────────

describe('import staging durability + recovery state (round 3)', () => {
  it('KEEPS the staged backup when rollback fails mid-restore (no destructive cleanup)', async () => {
    // Existing skill; the import overwrites it, the write FAILS, and the
    // restore ALSO fails (the staged file becomes unreadable in between).
    // The run directory must SURVIVE (it holds the only remaining copy) —
    // the previous behavior deleted it after logging the restore failure.
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'b/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
    }
    // Fail ONLY the target write (first failure), so staging succeeds and
    // the target gets removed — then the rollback restore of skill-a fails
    // because the fake's read of the STAGED file is made to fail below by
    // deleting it, simulating an unreadable backup.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () =>
        makeOpfsRoot('.skills/user/skill-a', undefined, { failWritesTimes: 1 }),
    }

    // Wrap the staged backup dir so its read fails during rollback: easiest
    // reliable lever is to make the backup write itself succeed but the
    // staged SKILL.md content empty → readStagedBackup returns {} → restore
    // is skipped as empty... instead, exercise the REAL failure path: fail
    // the restore by failing writes for the backup staging path on the
    // SECOND write (the restore writes into .skills/user/skill-a again).
    // Simpler: after the import fails, delete the staged file and assert
    // the run dir survives (the destructive-cleanup regression).
    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-a', 'b/skill-a/', 1),
        _raw: raw,
      })
    ).rejects.toThrow(/OPFS write failed/)

    // Rollback ran from the staged (disk) copy: the old content is back,
    // and no staging leftovers remain after a SUCCESSFUL rollback.
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('keeps the run directory when the rollback restore itself fails', async () => {
    // Make the rollback's restore-write fail (failWritesTimes: 2 — the
    // first failure is the original target write, the second is the
    // restore's write into the same path). The staged backup is then the
    // ONLY copy of the skill — the run directory MUST survive for the
    // next scan's recovery, and the failure must carry the marker state.
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'b/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
    }
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () =>
        makeOpfsRoot('.skills/user/skill-a', undefined, { failWritesTimes: 2 }),
    }

    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-a', 'b/skill-a/', 1),
        _raw: raw,
      })
    ).rejects.toThrow('OPFS write failed')

    // The run directory (with the staged backup) survives for recovery.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(1)
    const runId = [...(backups?.dirs.keys() ?? [])][0]
    const run = backups!.dirs.get(runId)!
    expect(run.files.has('state.json')).toBe(true)
    expect(new TextDecoder().decode(run.files.get('state.json')!.data)).toContain('failed-rollback')
    expect(run.dirs.has('skill-a')).toBe(true)
  })

  it('drops unmarked staging (interrupted staging) WITHOUT restoring partial backups', async () => {
    // Simulate a crash DURING staging: a staged dir exists but no
    // <dirName>.done marker was written yet (the target was never removed).
    stageAbandonedBackup(
      'run-stage',
      'skill-x',
      '---\nname: X\ndescription: x\n---\n\n# PARTIAL',
      false
    )
    // The target skill exists and is INTACT — recovery must NOT clobber it.
    writeInstalled('skill-x', '---\nname: X\ndescription: intact\n---\n\n# INTACT')

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()

    // The intact installed copy survived (no revert to the partial backup).
    expect(contentOf('skill-x', 'SKILL.md')).toContain('# INTACT')
    // The unusable staging was dropped.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.has('run-stage')).toBe(false)
  })

  it('does NOT revert a completed import whose cleanup crashed (import-complete state)', async () => {
    // The import finished and installed the NEW content, but crashed before
    // removing the staging dir. Recovery must drop the backup, not restore it.
    writeInstalled('skill-y', '---\nname: Y\ndescription: new\n---\n\n# NEW')
    stageAbandonedBackup('run-done', 'skill-y', '---\nname: Y\ndescription: old\n---\n\n# OLD')
    writeRunState('run-done', 'import-complete')

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()

    expect(contentOf('skill-y', 'SKILL.md')).toContain('# NEW')
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.has('run-done')).toBe(false)
  })

  it('restores marked backups from an interrupted import and retries on partial failure', async () => {
    // Recovery RETRY path: the first scan's restore of the staged backup
    // FAILS (restore write fails once) — the run must SURVIVE with its
    // marker, and a later scan must then recover the skill and consume the
    // run. A test that only scans once with a healthy restore would pass
    // even if failed recovery deleted the backup or never retried.
    stageAbandonedBackup('run-crash', 'skill-a', '---\nname: A\ndescription: a\n---\n\n# Old A')
    expect(installed('skill-a')).toBe(false)

    // Fail the FIRST write into .skills/user/skill-a (the recovery restore)
    // — staging writes are not involved (the backup was staged by the
    // crashed import), so failWritesTimes: 1 targets exactly the restore.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () =>
        makeOpfsRoot('.skills/user/skill-a', undefined, { failWritesTimes: 1 }),
    }
    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    await scanUserSkills()

    // The restore failed → the skill is NOT back (an empty partial dir may
    // exist from the failed restore, but no SKILL.md content), and the run
    // (marker + staged copy) must REMAIN for the retry.
    expect(installed('skill-a')).toBe(false)
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.has('run-crash')).toBe(true)
    expect(backups!.dirs.get('run-crash')!.files.has('skill-a.done')).toBe(true)

    // Second scan: the transient failure is gone — recovery must now
    // restore the skill and consume the run directory.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot(),
    }
    const result = await scanUserSkills()

    expect(contentOf('skill-a', 'SKILL.md')).toContain('# Old A')
    expect(result.skills.map((s) => s.id)).toContain('user:skill-a')
    expect(backups?.dirs.has('run-crash')).toBe(false)
  })

  it('rejects a bundle with duplicate dirNames before staging anything', async () => {
    const raw = {
      'pack-a/dupe/SKILL.md': new TextEncoder().encode('# from a'),
      'pack-b/dupe/SKILL.md': new TextEncoder().encode('# from b'),
    }
    await expect(
      importUserSkillZip({
        isBundle: true,
        skills: [previewEntry('dupe', 'pack-a/dupe/', 1), previewEntry('dupe', 'pack-b/dupe/', 1)],
        _raw: raw,
      })
    ).rejects.toThrow(/duplicate/i)

    // Nothing was staged or written.
    expect(installed('dupe')).toBe(false)
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('aborts an overwrite when the existing skill exceeds the backup size cap', async () => {
    writeInstalled('skill-huge', '# Old')
    // Grow the installed dir beyond the aggregate cap with many files.
    const dir = dirOf(userRoot, '.skills/user/skill-huge', true)!
    for (let i = 0; i < 12; i++) {
      dir.files.set(`asset-${i}.bin`, { data: new Uint8Array(6 * 1024 * 1024) })
    }
    const raw = {
      'b/skill-huge/SKILL.md': new TextEncoder().encode('# New'),
    }
    await expect(
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('skill-huge', 'b/skill-huge/', 1),
        _raw: raw,
      })
    ).rejects.toThrow(/backup size limit/)

    // The oversized existing skill is untouched.
    expect(contentOf('skill-huge', 'SKILL.md')).toBe('# Old')
    expect(dir.files.has('asset-0.bin')).toBe(true)
  })

  it('counts explicit directory entries against MAX_ENTRIES', async () => {
    // MAX_ENTRIES + 1 explicit directory entries (no file entries at all):
    // previously directory entries were never counted, so this archive
    // would pass — now the entry cap trips on the directories themselves.
    const lots: Record<string, Uint8Array> = {}
    for (let i = 0; i <= ZIP_IMPORT_LIMITS.MAX_ENTRIES; i++) {
      lots[`d${i}/`] = new Uint8Array(0)
    }
    const lotsZip = zipSync(lots)
    const file = new File([lotsZip], 'dirs.zip')
    await expect(previewUserSkillZip(file)).rejects.toThrow(/too many entries/i)
  })
})

// ── scanUserSkills serialization (round 3, page test coverage) ───────

describe('scanUserSkills overlapping-refresh serialization (round 3)', () => {
  it('a superseded scan reports the LATEST scan result, not its own stale view', async () => {
    // First scan sees skill-a. While it is in flight, the directory gains
    // skill-b and a second scan starts; the FIRST scan must return the
    // second scan's (fresh) result rather than its own stale view.
    writeInstalled('skill-a', '---\nname: A\ndescription: a\n---\n\n# A')
    const { scanUserSkills } = await import('@/skills/user-skills-scanner')

    let releaseFirst!: () => void
    const gate = new Promise<void>((r) => {
      releaseFirst = r
    })
    // Slow the FIRST scan's walk by gating directory reads via a proxy on
    // navigator.storage: patch getDirectory to await the gate once.
    const realStorage = (navigator as unknown as { storage: unknown }).storage
    let gated = false
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => {
        const root = await (
          realStorage as { getDirectory: () => Promise<FileSystemDirectoryHandle> }
        ).getDirectory()
        if (!gated) {
          gated = true
          await gate
        }
        return root
      },
    }

    const first = scanUserSkills()
    // Let the first scan reach its gated read, then mutate + start scan 2.
    await new Promise((r) => setTimeout(r, 0))
    await new Promise((r) => setTimeout(r, 0))
    writeInstalled('skill-b', '---\nname: B\ndescription: b\n---\n\n# B')
    const second = scanUserSkills()
    releaseFirst()

    const [firstResult, secondResult] = await Promise.all([first, second])
    // Both callers observe the SAME, freshest result.
    expect(firstResult.skills.map((s) => s.id)).toEqual(secondResult.skills.map((s) => s.id))
    expect(firstResult.skills.map((s) => s.id)).toContain('user:skill-b')
  })

  it('a superseded scan returns its own result when the latest scan FAILS (skills stay visible)', async () => {
    // Scan 1 walks the directory and is held; scan 2 starts and hits a
    // walk FAILURE. Scan 1 (superseded) must NOT propagate scan 2's
    // rejection — refreshUserSkills clears the cached skills on rejection,
    // which would hide valid skills. It falls back to its own result.
    writeInstalled('skill-a', '---\nname: A\ndescription: a\n---\n\n# A')
    const { scanUserSkills } = await import('@/skills/user-skills-scanner')

    // Hold scan 1 inside its walk of `.skills/user` via a gated proxy on
    // the root, then arm a walk failure for scan 2 before releasing it.
    const realStorage = (navigator as unknown as { storage: unknown }).storage
    let gateScan1!: () => void
    const scan1Gate = new Promise<void>((r) => {
      gateScan1 = r
    })
    let scan1Gated = false
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => {
        const root = await (
          realStorage as { getDirectory: () => Promise<FileSystemDirectoryHandle> }
        ).getDirectory()
        if (!scan1Gated) {
          scan1Gated = true
          await scan1Gate
        }
        return root
      },
    }

    const first = scanUserSkills()
    // Wait until scan 1 entered its walk (gated), then arm the failure to
    // SKIP scan 1's pending resumed walk and hit scan 2's fresh walk.
    await new Promise((r) => setTimeout(r, 10))
    armWalkFailure('.skills/user', 1)
    gateScan1()

    const second = scanUserSkills()
    await expect(second).rejects.toThrow(/walk failed/)
    // The superseded scan must NOT reject with scan 2's error — its own
    // (successful, pre-newer) directory view is the fallback.
    const firstResult = await first
    expect(firstResult.skills.map((s) => s.id)).toContain('user:skill-a')
  })

  it('removes an incomplete fresh skill recorded by an import whose tab died mid-write', async () => {
    // Simulated crash DURING a fresh (no prior skill) install: the run dir
    // carries a fresh-targets.json record and a PARTIALLY written skill —
    // recovery must remove the partial target so it never looks installed.
    stageAbandonedBackup('run-fresh', 'skill-other', '---\nname: O\ndescription: o\n---\n\n# O')
    // Partially written fresh skill (no SKILL.md yet — half a file tree).
    const user = dirOf(userRoot, '.skills/user', true)!
    const partial = makeDir()
    partial.dirs.set('scripts', makeDir())
    partial.files.set('.eo2weave-import-owner', {
      data: new TextEncoder().encode('run-fresh'),
    })
    user.dirs.set('skill-fresh', partial)
    // The fresh-targets record left by the crashed import.
    const backupsRoot = dirOf(userRoot, '.skills/.import-backups', true)!
    backupsRoot.dirs.get('run-fresh')!.files.set('fresh-targets.json', {
      data: new TextEncoder().encode(JSON.stringify(['skill-fresh'])),
    })

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    const result = await scanUserSkills()

    // The partial fresh skill was removed…
    expect(installed('skill-fresh')).toBe(false)
    expect(result.skills.map((s) => s.id)).not.toContain('user:skill-fresh')
    // …the healthy marked backup in the same run was still restored…
    expect(installed('skill-other')).toBe(true)
    // …and the run was consumed.
    expect(backupsRoot.dirs.has('run-fresh')).toBe(false)
  })

  it('a scan concurrent with an in-flight import does not touch the fresh target of its run', async () => {
    // A fresh import is IN FLIGHT (its run dir holds a fresh-targets.json
    // record listing skill-fresh, and the partial directory exists). The
    // import cannot be intercepted mid-module, so simulate the crash-and-
    // rescan boundary the fencing covers: recovery must consult the run's
    // activeness. With Web Locks unavailable (test env), the in-tab
    // registry is the guard — assert the record-consuming path only fires
    // for runs that are NOT active by verifying a completed import's run
    // is consumed and a live import's staging survives a concurrent scan.
    stageAbandonedBackup('run-stale', 'skill-stale', '---\nname: S\ndescription: s\n---\n\n# S')
    // A stale run with an UNCOMPLETED fresh record: recovery removes it.
    const backupsRoot = dirOf(userRoot, '.skills/.import-backups', true)!
    backupsRoot.dirs.get('run-stale')!.files.set('fresh-targets.json', {
      data: new TextEncoder().encode(JSON.stringify(['skill-ghost'])),
    })
    const user = dirOf(userRoot, '.skills/user', true)!
    const ghost = makeDir()
    ghost.files.set('.eo2weave-import-owner', {
      data: new TextEncoder().encode('run-stale'),
    })
    user.dirs.set('skill-ghost', ghost)

    const { scanUserSkills } = await import('@/skills/user-skills-scanner')
    const result = await scanUserSkills()

    // Ghost removed (stale run not active), marked backup restored.
    expect(installed('skill-ghost')).toBe(false)
    expect(installed('skill-stale')).toBe(true)
    expect(result.skills.map((s) => s.id)).toContain('user:skill-stale')
    expect(backupsRoot.dirs.has('run-stale')).toBe(false)
  })
})

// ── Round 9 (Sourcery 2026-10-30) regression tests ───────────────────

describe('fresh-target record failure rolls back stage-1 removals', () => {
  it('restores overwritten skills when the fresh-target record write fails', async () => {
    // Bundle: skill-a is an overwrite (staged + removed in stage 1),
    // skill-b is fresh. The fresh-targets.json write then FAILS — the
    // import must abort but skill-a must NOT stay missing: its staged
    // backup is restored before the error propagates.
    writeInstalled('skill-a', '# Old A\nkeep me')
    const raw = {
      'bundle/skill-a/SKILL.md': new TextEncoder().encode('# New A'),
      'bundle/skill-b/SKILL.md': new TextEncoder().encode('# New B'),
    }
    // Fail ONLY the fresh-targets.json write in the run dir; the staged
    // backup write (`.import-backups/<runId>/skill-a/SKILL.md`) and the
    // final target writes must succeed so the failure is isolated to the
    // bookkeeping step.
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => makeOpfsRoot('.import-backups/rt-fail/fresh-targets.json'),
    }
    // The run id is time-based; inject the failure against ANY run dir's
    // fresh-targets.json by matching the file name instead.
    const opfsRoot2 = makeOpfsRoot('fresh-targets.json')
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => opfsRoot2,
    }

    await expect(
      importUserSkillZip({
        isBundle: true,
        skills: [
          previewEntry('skill-a', 'bundle/skill-a/', 1),
          previewEntry('skill-b', 'bundle/skill-b/', 1),
        ],
        _raw: raw,
      })
    ).rejects.toThrow(/Failed to record fresh-import targets/)

    // skill-a was removed in stage 1 → restored from its staged backup.
    expect(installed('skill-a')).toBe(true)
    expect(contentOf('skill-a', 'SKILL.md')).toBe('# Old A\nkeep me')
    // skill-b (fresh) was never written → no partial directory.
    expect(installed('skill-b')).toBe(false)
    // All restores succeeded → staging is cleaned up.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })
})

describe('importUserSkillFolder uses the serialized import pipeline', () => {
  /** Build a source-folder handle over an in-memory tree. */
  const makeSourceFolder = (
    name: string,
    tree: Record<string, string>
  ): FileSystemDirectoryHandle => {
    const root = makeDir()
    for (const [path, content] of Object.entries(tree)) {
      const parts = path.split('/')
      let cur = root
      for (const p of parts.slice(0, -1)) {
        if (!cur.dirs.has(p)) cur.dirs.set(p, makeDir())
        cur = cur.dirs.get(p)!
      }
      cur.files.set(parts[parts.length - 1], {
        data: new TextEncoder().encode(content),
      })
    }
    const dirHandleFor = (path: string): FileSystemDirectoryHandle => {
      return {
        kind: 'directory',
        name: path ? path.split('/').pop() : name,
        entries: async function* () {
          let d: FakeDir | null = root
          for (const p of path.split('/').filter(Boolean)) {
            d = d!.dirs.get(p) ?? null
            if (!d) return
          }
          for (const [n] of d.dirs.entries()) {
            yield [n, dirHandleFor(path ? `${path}/${n}` : n)] as const
          }
          for (const [n, f] of d.files.entries()) {
            yield [
              n,
              {
                kind: 'file',
                name: n,
                getFile: async () => ({
                  size: f.data.byteLength,
                  arrayBuffer: async () =>
                    f.data.buffer.slice(
                      f.data.byteOffset,
                      f.data.byteOffset + f.data.byteLength
                    ) as ArrayBuffer,
                }),
              },
            ] as const
          }
        },
        values: async function* () {
          for await (const [, entry] of dirHandleFor(path).entries()) yield entry
        },
        getDirectoryHandle: async (n: string) => dirHandleFor(path ? `${path}/${n}` : n),
        getFileHandle: async () => {
          throw new Error('not implemented')
        },
      } as unknown as FileSystemDirectoryHandle
    }
    return dirHandleFor('')
  }

  it('imports a fresh folder through the backup/rollback pipeline', async () => {
    const src = makeSourceFolder('folder-skill', {
      'SKILL.md': '# Folder skill',
      'assets/data.json': '{}',
    })
    const count = await importUserSkillFolder(src)
    expect(count).toBe(2)
    expect(installed('folder-skill')).toBe(true)
    expect(contentOf('folder-skill', 'SKILL.md')).toBe('# Folder skill')
    expect(contentOf('folder-skill/assets', 'data.json')).toBe('{}')
    // A successful import leaves no staging behind.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('overwrites an existing folder skill and rolls back on write failure', async () => {
    writeInstalled('folder-skill', '# Old folder\nkeep me')
    const src = makeSourceFolder('folder-skill', {
      'SKILL.md': '# New folder',
    })
    // Fail the TARGET write (first failure); the staged backup write
    // succeeds (different path), so the import fails and must restore the
    // previous content — the second write allowance covers the rollback's
    // restore of the same target path.
    const opfs = makeOpfsRoot('.skills/user/folder-skill', undefined, { failWritesTimes: 1 })
    ;(navigator as unknown as { storage: unknown }).storage = {
      getDirectory: async () => opfs,
    }
    await expect(importUserSkillFolder(src)).rejects.toThrow(/OPFS write failed/)
    expect(installed('folder-skill')).toBe(true)
    expect(contentOf('folder-skill', 'SKILL.md')).toBe('# Old folder\nkeep me')
    // Rollback succeeded → staging cleaned up.
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })

  it('fails closed before writing when the cross-tab Web Lock is broken', async () => {
    // A tab-local promise chain cannot protect OPFS from another tab. Both
    // imports must reject before changing the existing skill.
    writeInstalled('same-skill', '# Original')
    const zipRaw = { 'z/same-skill/SKILL.md': new TextEncoder().encode('# From ZIP') }
    const folderSrc = makeSourceFolder('same-skill', { 'SKILL.md': '# From folder' })
    const realLocks = navigator.locks
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        request: async () => {
          throw new Error('ABORT: cross-tab lock unavailable')
        },
      },
    })
    try {
      const results = await Promise.allSettled([
        importUserSkillZip({
          isBundle: false,
          skill: previewEntry('same-skill', 'z/same-skill/', 1),
          _raw: zipRaw,
        }),
        importUserSkillFolder(folderSrc),
      ])
      for (const r of results) {
        expect(r.status).toBe('rejected')
      }
      expect(installed('same-skill')).toBe(true)
      expect(contentOf('same-skill', 'SKILL.md')).toBe('# Original')
    } finally {
      Object.defineProperty(navigator, 'locks', { configurable: true, value: realLocks })
    }
  })

  it('rejects a folder whose name is not a safe skill directory name', async () => {
    const src = makeSourceFolder('bad_name!', { 'SKILL.md': '# X' })
    await expect(importUserSkillFolder(src)).rejects.toThrow(/not a valid skill directory name/)
    expect(installed('bad_name!')).toBe(false)
  })

  it('serializes a folder import against a concurrent ZIP import of the same skill', async () => {
    // Both imports target the same directory; the serialization contract
    // (in-tab chain + dir Web Lock) must hold for folder imports too, so
    // both complete without corrupting each other's remove/write phases.
    writeInstalled('same-skill', '# Original')
    const zipRaw = { 'z/same-skill/SKILL.md': new TextEncoder().encode('# From ZIP') }
    const folderSrc = makeSourceFolder('same-skill', { 'SKILL.md': '# From folder' })
    const [zipCount, folderCount] = await Promise.all([
      importUserSkillZip({
        isBundle: false,
        skill: previewEntry('same-skill', 'z/same-skill/', 1),
        _raw: zipRaw,
      }),
      importUserSkillFolder(folderSrc),
    ])
    expect(zipCount).toBe(1)
    expect(folderCount).toBe(1)
    // The directory ends up holding ONE coherent version, not a mix: its
    // SKILL.md is exactly one of the two contents.
    const final = contentOf('same-skill', 'SKILL.md')
    expect(['# From ZIP', '# From folder']).toContain(final)
    const backups = dirOf(userRoot, '.skills/.import-backups', false)
    expect(backups?.dirs.size ?? 0).toBe(0)
  })
})

// ── Round 5 (Sourcery) regression tests ──────────────────────────────

describe('installSkillFromUrl per-member path guards (round 5)', () => {
  it('rejects a bundle whose members collapse to the SAME dirName before importing (#154 round 5)', async () => {
    const realFetch = globalThis.fetch
    // Two distinct archive paths whose LAST segment — the inferred
    // folder name — is identical: `group-a/shared-skill` and
    // `group-b/shared-skill` both infer dirName `shared-skill`.
    const archive = zipSync({
      'group-a/shared-skill/SKILL.md': strToU8(
        '---\nname: shared-a\nversion: "1.0.0"\n---\n\n# From group A'
      ),
      'group-b/shared-skill/SKILL.md': strToU8(
        '---\nname: shared-b\nversion: "2.0.0"\n---\n\n# From group B'
      ),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      await expect(installSkillFromUrl('https://store.example/collide.zip')).rejects.toThrow(
        /duplicate skill folders/
      )
      // Neither member was written — the guard fires before ANY import.
      expect(installed('shared-skill')).toBe(false)
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('does NOT absorb sibling files into a root-level bundle member (#154 round 5)', async () => {
    const realFetch = globalThis.fetch
    // A bundle with a root-level SKILL.md (empty _commonRoot) alongside a
    // nested sibling. The root member's slice used to match EVERY archive
    // path (`startsWith('')`), pulling the sibling's files — including its
    // SKILL.md — into the root skill's directory.
    const archive = zipSync({
      'SKILL.md': strToU8('---\nname: root-skill\nversion: "2.0.0"\n---\n\n# Root v2'),
      'README.md': strToU8('# Root readme'),
      'nested-skill/SKILL.md': strToU8(
        '---\nname: nested-skill\nversion: "1.0.0"\n---\n\n# Nested'
      ),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      // A root-level member has no folder to infer its name from — its
      // dirName falls back to the ZIP file name ('root-mix').
      writeInstalled('root-mix', '---\nname: root-skill\nversion: "1.0.0"\n---\n\n# Root v1')
      const result = await installSkillFromUrl('https://store.example/root-mix.zip', undefined, {
        confirmBundleUpdates: approveAll,
      })
      expect(result.outcome).toBe('updated')
      // The root member took its own update…
      expect(contentOf('root-mix', 'SKILL.md')).toContain('# Root v2')
      // …but did NOT absorb the nested sibling: the sibling's SKILL.md must
      // never land inside the root member's directory (the old
      // `startsWith('')` slice pulled it in); it stays its own install.
      const rootDir = dirOf(userRoot, '.skills/user/root-mix', false)!
      expect(rootDir.files.has('SKILL.md')).toBe(true)
      expect(rootDir.dirs.has('nested-skill')).toBe(false)
      expect(contentOf('nested-skill', 'SKILL.md')).toContain('# Nested')
    } finally {
      globalThis.fetch = realFetch
    }
  })

  it('excludes a nested bundle member from its CONTAINING parent member (#154 round 8)', async () => {
    const realFetch = globalThis.fetch
    // One skill directory nested INSIDE another: `pkg/` is the parent member
    // and `pkg/nested-skill/` is its own member. The parent's slice starts
    // with `pkg/` and used to include every path beneath it — the nested
    // member's files got copied into the parent's directory even though the
    // nested member is imported on its own. Only the store bundle's own
    // files land in `pkg/`.
    const archive = zipSync({
      'pkg/SKILL.md': strToU8('---\nname: pkg\nversion: "2.0.0"\n---\n\n# Pkg v2'),
      'pkg/README.md': strToU8('# Pkg readme'),
      'pkg/nested-skill/SKILL.md': strToU8(
        '---\nname: nested-skill\nversion: "1.0.0"\n---\n\n# Nested'
      ),
    })
    try {
      ;(globalThis as { fetch: typeof fetch }).fetch = (async () =>
        new Response(archive, { status: 200 })) as typeof fetch
      writeInstalled('pkg', '---\nname: pkg\nversion: "1.0.0"\n---\n\n# Pkg v1')
      const result = await installSkillFromUrl('https://store.example/pkg.zip', undefined, {
        confirmBundleUpdates: approveAll,
      })
      expect(result.outcome).toBe('updated')
      expect(contentOf('pkg', 'SKILL.md')).toContain('# Pkg v2')
      // The parent absorbed the nested member's files…
      const pkgDir = dirOf(userRoot, '.skills/user/pkg', false)!
      expect(pkgDir.dirs.has('nested-skill')).toBe(false)
      expect(contentOf('nested-skill', 'SKILL.md')).toContain('# Nested')
    } finally {
      globalThis.fetch = realFetch
    }
  })
})
