import { describe, it, expect } from 'vitest'
import { makeOpfsFs } from '../fs-adapter'
import { addRepo, commitRepo, diffRepo, initRepo, logRepo, statusRepo } from '../index'
import { makeOpfsRoot } from './opfs-mock'

const enc = (text: string) => new TextEncoder().encode(text)

async function setup() {
  const filesDir = makeOpfsRoot()
  const assetsDir = makeOpfsRoot()
  const fs = makeOpfsFs(filesDir)
  const assetsFs = makeOpfsFs(assetsDir)
  const dir = 'my-app'
  await initRepo({ filesDir, assetsDir, dir })
  return { filesDir, assetsDir, fs, assetsFs, dir }
}

/** Stage everything new, then commit — `commit` alone leaves untracked files alone. */
async function commitAll(options: Parameters<typeof commitRepo>[0]) {
  await addRepo({ filesDir: options.filesDir, dir: options.dir, assetsDir: options.assetsDir })
  return commitRepo(options)
}

describe('diffRepo patches', () => {
  it('returns a unified patch for a modified text file', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one\n'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc('two\n'))

    const diff = await diffRepo({ filesDir, dir })
    const [file] = diff.files
    expect(file.path).toBe('a.txt')
    expect(file.status).toBe('modified')
    expect(file.noPatch).toBeUndefined()
    expect(file.patch).toBe('--- a/a.txt\n+++ b/a.txt\n@@ -1,1 +1,1 @@\n-one\n+two\n')
  })

  it('uses /dev/null for added and deleted files', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/old.txt', enc('gone\n'))
    await commitAll({ filesDir, dir, message: 'first' })

    await fs.promises.unlink('my-app/old.txt')
    await fs.promises.writeFile('my-app/new.txt', enc('fresh\n'))

    // `git diff` compares the index with the working tree: the deletion shows
    // up, the untracked file does not.
    const unstaged = await diffRepo({ filesDir, dir })
    const deleted = unstaged.files.find((file) => file.path === 'old.txt')
    expect(unstaged.files.map((file) => file.path)).toEqual(['old.txt'])
    expect(deleted?.status).toBe('deleted')
    expect(deleted?.patch).toContain('--- a/old.txt')
    expect(deleted?.patch).toContain('+++ /dev/null')
    expect(deleted?.patch).toContain('-gone')

    // Once added it is a change a commit would record, which `staged` shows.
    await addRepo({ filesDir, dir, path: 'new.txt' })
    const staged = await diffRepo({ filesDir, dir, staged: true })
    const added = staged.files.find((file) => file.path === 'new.txt')
    expect(added?.status).toBe('added')
    expect(added?.patch).toContain('--- /dev/null')
    expect(added?.patch).toContain('+++ b/new.txt')
    expect(added?.patch).toContain('+fresh')
    // …and the unstaged deletion is no longer part of the index comparison.
    expect(staged.files.map((file) => file.path)).toEqual(['new.txt'])
  })

  it('reports only files — directories are not changes', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.mkdir('my-app/sub')
    await fs.promises.writeFile('my-app/sub/inner.txt', enc('before\n'))
    await commitAll({ filesDir, dir, message: 'first' })

    await fs.promises.writeFile('my-app/sub/inner.txt', enc('after\n'))
    await fs.promises.writeFile('my-app/sub/second.txt', enc('added\n'))

    // Both are staged changes here; the point is that directories stay out.
    await addRepo({ filesDir, dir })
    const diff = await diffRepo({ filesDir, dir, staged: true })
    expect(diff.files.map((file) => file.path).sort()).toEqual([
      'sub/inner.txt',
      'sub/second.txt',
    ])
    expect(diff.files.every((file) => file.patch)).toBe(true)
  })

  it('reports a binary file without a patch', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/logo.png', enc('v1'))
    await commitAll({ filesDir, dir, message: 'first' })
    // A NUL byte in the first 8000 bytes is what git itself treats as binary.
    await fs.promises.writeFile('my-app/logo.png', new Uint8Array([0x89, 0x50, 0x00, 0x47]))

    const diff = await diffRepo({ filesDir, dir })
    const file = diff.files.find((entry) => entry.path === 'logo.png')
    expect(file?.noPatch).toBe('binary')
    expect(file?.patch).toBeUndefined()
  })

  it('reports a file over the size cap without a patch', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/big.txt', enc('small\n'))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/big.txt', enc('x'.repeat(1024 * 1024 + 1)))

    const diff = await diffRepo({ filesDir, dir })
    const file = diff.files.find((entry) => entry.path === 'big.txt')
    expect(file?.noPatch).toBe('too_large')
    expect(file?.patch).toBeUndefined()
  })

  it('caps the returned patch text and flags what was cut', async () => {
    const { filesDir, fs, dir } = await setup()
    // Each file diffs to ~19.6k characters of patch: the first fits in the 30k
    // budget, the second is cut short, the third gets no patch at all.
    const lines = (char: string) => `${char.repeat(60)}\n`.repeat(160)
    await fs.promises.writeFile('my-app/a.txt', enc(lines('a')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('b')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('c')))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc(lines('A')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('B')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('C')))

    const diff = await diffRepo({ filesDir, dir })
    const byPath = new Map(diff.files.map((file) => [file.path, file]))

    // Every file is still listed.
    expect(diff.files.map((file) => file.path).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])

    const first = byPath.get('a.txt')
    expect(first?.patchTruncated).toBeUndefined()
    expect(first?.patch).toContain('--- a/a.txt')
    expect(first?.patch).toContain(`+${'A'.repeat(60)}`)

    const second = byPath.get('b.txt')
    expect(second?.patchTruncated).toBe(true)
    expect(second?.patch).toContain('--- a/b.txt')
    expect(second?.patch).toMatch(/\(patch truncated: \d+ characters omitted\)\n$/)

    const third = byPath.get('c.txt')
    expect(third?.noPatch).toBe('budget_exhausted')
    expect(third?.patch).toBeUndefined()

    const totalPatchChars = diff.files.reduce((sum, file) => sum + (file.patch?.length ?? 0), 0)
    expect(totalPatchChars).toBeLessThan(30_000 + 100)
  })

  it('raises the cap with maxChars and clamps tiny values', async () => {
    const { filesDir, fs, dir } = await setup()
    const lines = (char: string) => `${char.repeat(60)}\n`.repeat(160)
    await fs.promises.writeFile('my-app/a.txt', enc(lines('a')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('b')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('c')))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc(lines('A')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('B')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('C')))

    // ~19.6k per file: all three fit once the cap is raised past ~59k.
    const roomy = await diffRepo({ filesDir, dir, maxChars: 70_000 })
    expect(roomy.files.every((file) => file.patch && !file.patchTruncated)).toBe(true)

    // Too little room for anything useful — say so instead of emitting a stub.
    const stingy = await diffRepo({ filesDir, dir, maxChars: 10 })
    expect(stingy.files[0].noPatch).toBe('budget_exhausted')
  })

  it('spills the full diff when patches are cut, then cleans it up', async () => {
    const { filesDir, assetsDir, fs, assetsFs, dir } = await setup()
    const lines = (char: string) => `${char.repeat(60)}\n`.repeat(160)
    await fs.promises.writeFile('my-app/a.txt', enc(lines('a')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('b')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('c')))
    await commitAll({ filesDir, dir, message: 'first' })
    await fs.promises.writeFile('my-app/a.txt', enc(lines('A')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('B')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('C')))

    const capped = await diffRepo({ filesDir, assetsDir, dir })
    expect(capped.fullDiffPath).toBe('vfs://assets/git-diffs/my-app.patch')
    expect(capped.fullDiffTruncated).toBeUndefined()

    const spilled = await assetsFs.promises.readFile('git-diffs/my-app.patch', 'utf8')
    // Every file sits in the spill in full — 160 added lines each.
    expect(spilled.split(`+${'B'.repeat(60)}`).length - 1).toBe(160)
    expect(spilled.split(`+${'C'.repeat(60)}`).length - 1).toBe(160)
    expect(spilled.length).toBeGreaterThan(30_000)

    // Git itself never sees the spill.
    const status = await statusRepo({ filesDir, dir })
    expect(status.files.map((file) => file.path).sort()).toEqual(['a.txt', 'b.txt', 'c.txt'])

    // A diff that fits removes the stale spill instead of leaving it behind.
    const small = await diffRepo({ filesDir, assetsDir, dir, file: 'a.txt' })
    expect(small.fullDiffPath).toBeUndefined()
    await expect(assetsFs.promises.readFile('git-diffs/my-app.patch', 'utf8')).rejects.toThrow()
    // …and the folder goes with it once nothing else is in there.
    await expect(assetsFs.promises.stat('git-diffs')).rejects.toThrow()

    // Committing also clears it: once the diff is committed the spill is stale.
    await fs.promises.writeFile('my-app/a.txt', enc(lines('D')))
    await fs.promises.writeFile('my-app/b.txt', enc(lines('D')))
    await fs.promises.writeFile('my-app/c.txt', enc(lines('D')))
    const again = await diffRepo({ filesDir, assetsDir, dir })
    expect(again.fullDiffPath).toBe('vfs://assets/git-diffs/my-app.patch')
    await commitAll({ filesDir, assetsDir, dir, message: 'second' })
    await expect(assetsFs.promises.readFile('git-diffs/my-app.patch', 'utf8')).rejects.toThrow()
  })

  it('compares two commits when `to` is given and honours `file`', async () => {
    const { filesDir, fs, dir } = await setup()
    await fs.promises.writeFile('my-app/a.txt', enc('one\n'))
    await fs.promises.writeFile('my-app/b.txt', enc('keep\n'))
    await commitAll({ filesDir, dir, message: 'first' })
    const first = (await logRepo({ filesDir, dir })).commits[0].sha

    await fs.promises.writeFile('my-app/a.txt', enc('two\n'))
    await commitAll({ filesDir, dir, message: 'second' })
    const second = (await logRepo({ filesDir, dir })).commits[0].sha

    const all = await diffRepo({ filesDir, dir, from: first, to: second })
    expect(all.from).toBe(first)
    expect(all.to).toBe(second)
    expect(all.files.map((file) => file.path)).toEqual(['a.txt'])
    expect(all.files[0].patch).toContain('-one')

    const single = await diffRepo({ filesDir, dir, from: first, to: second, file: 'b.txt' })
    expect(single.files).toEqual([])

    // context=0 keeps hunks to the changed lines only.
    await fs.promises.writeFile('my-app/b.txt', enc('line1\nchange\nline3\n'))
    await commitAll({ filesDir, dir, message: 'third' })
    await fs.promises.writeFile('my-app/b.txt', enc('line1\nchanged\nline3\n'))
    const tight = await diffRepo({ filesDir, dir, file: 'b.txt', context: 0 })
    expect(tight.files[0].patch).not.toContain(' line1')
    expect(tight.files[0].patch).toContain('-change')
  })
})
