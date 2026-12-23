import { describe, it, expect, beforeEach } from 'vitest'
import * as git from 'isomorphic-git'
import { makeOpfsFs } from '../fs-adapter'
import { makeOpfsRoot } from './opfs-mock'

describe('makeOpfsFs', () => {
  let root: FileSystemDirectoryHandle
  let fs: ReturnType<typeof makeOpfsFs>

  beforeEach(() => {
    root = makeOpfsRoot()
    fs = makeOpfsFs(root)
  })

  it('writes and reads back bytes and utf8 text', async () => {
    await fs.promises.mkdir('a')
    await fs.promises.writeFile('a/b.txt', new TextEncoder().encode('hello'))
    const bytes = await fs.promises.readFile('a/b.txt')
    expect(new TextDecoder().decode(bytes as Uint8Array)).toBe('hello')

    const text = await fs.promises.readFile('a/b.txt', 'utf8')
    expect(text).toBe('hello')
  })

  it('does not create missing parent directories on writeFile', async () => {
    await expect(
      fs.promises.writeFile('missing/b.txt', new TextEncoder().encode('x'))
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('aborts the writable when the write itself fails, leaving the old content in place', async () => {
    await fs.promises.writeFile('kept.txt', new TextEncoder().encode('original'))

    // Force the next createWritable() to fail halfway through a write. The file
    // handle is minted fresh on every lookup, so the directory handle is where
    // the wrapper has to go.
    const dir = root as unknown as {
      getFileHandle: (
        name: string,
        options?: { create?: boolean }
      ) => Promise<{
        createWritable: () => Promise<{
          write: (chunk: unknown) => Promise<void>
          close: () => Promise<void>
          abort: () => Promise<void>
        }>
      }>
    }
    const realGetFileHandle = dir.getFileHandle.bind(dir)
    let aborted = false
    let closed = false
    dir.getFileHandle = async (name, options) => {
      const handle = await realGetFileHandle(name, options)
      const inner = await handle.createWritable()
      // Patch the handle in place: the rest of the adapter still reads through
      // getFile(), and the mock mints a fresh object on every lookup anyway.
      handle.createWritable = async () => ({
        async write(chunk: unknown) {
          await inner.write(chunk)
          throw new Error('disk full')
        },
        async close() {
          closed = true
          await inner.close()
        },
        async abort() {
          aborted = true
          await inner.abort()
        },
      })
      return handle
    }

    await expect(
      fs.promises.writeFile('kept.txt', new TextEncoder().encode('a much longer replacement'))
    ).rejects.toThrow('disk full')

    expect(aborted).toBe(true)
    expect(closed).toBe(false)
    expect(new TextDecoder().decode(await fs.promises.readFile('kept.txt'))).toBe('original')
  })

  it('translates a missing file into ENOENT', async () => {
    await expect(fs.promises.readFile('nope.txt')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('translates reading a directory into EISDIR', async () => {
    await fs.promises.mkdir('dir')
    await expect(fs.promises.readFile('dir')).rejects.toMatchObject({ code: 'EISDIR' })
  })

  it('translates mkdir on an existing directory into EEXIST', async () => {
    await fs.promises.mkdir('dir')
    await expect(fs.promises.mkdir('dir')).rejects.toMatchObject({ code: 'EEXIST' })
  })

  it('translates readdir on a file into ENOTDIR', async () => {
    await fs.promises.writeFile('file.txt', new TextEncoder().encode('x'))
    await expect(fs.promises.readdir('file.txt')).rejects.toMatchObject({ code: 'ENOTDIR' })
  })

  it('translates unlink on a missing path into ENOENT', async () => {
    await expect(fs.promises.unlink('ghost.txt')).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('stats a file with its size and a directory as a directory', async () => {
    await fs.promises.writeFile('f.txt', new TextEncoder().encode('12345'))
    const fileStat = await fs.promises.stat('f.txt')
    expect(fileStat.isFile()).toBe(true)
    expect(fileStat.isDirectory()).toBe(false)
    expect(fileStat.size).toBe(5)

    await fs.promises.mkdir('d')
    const dirStat = await fs.promises.stat('d')
    expect(dirStat.isDirectory()).toBe(true)
  })

  it('lists directory names', async () => {
    await fs.promises.writeFile('x.txt', new TextEncoder().encode('x'))
    await fs.promises.mkdir('sub')
    expect((await fs.promises.readdir('')).sort()).toEqual(['sub', 'x.txt'])
  })
})

describe('makeOpfsFs with isomorphic-git', () => {
  it('init, add, commit, log and statusMatrix all work', async () => {
    const root = makeOpfsRoot()
    const fs = makeOpfsFs(root)
    const dir = 'my-app'

    await git.init({ fs, dir })
    await fs.promises.writeFile(`${dir}/hello.txt`, new TextEncoder().encode('hello'))
    await git.add({ fs, dir, filepath: 'hello.txt' })
    const sha = await git.commit({
      fs,
      dir,
      message: 'first commit',
      author: { name: 'Tester', email: 'tester@example.com' },
    })

    const commits = await git.log({ fs, dir })
    expect(commits).toHaveLength(1)
    expect(commits[0].oid).toBe(sha)
    expect(commits[0].commit.message.trim()).toBe('first commit')

    // Clean after commit, dirty again after a modification.
    const clean = await git.statusMatrix({ fs, dir })
    expect(clean.find(([path]) => path === 'hello.txt')).toEqual(['hello.txt', 1, 1, 1])

    await fs.promises.writeFile(`${dir}/hello.txt`, new TextEncoder().encode('changed'))
    const dirty = await git.statusMatrix({ fs, dir })
    expect(dirty.find(([path]) => path === 'hello.txt')).toEqual(['hello.txt', 1, 2, 1])
  })

  it('remove records a deletion, add cannot', async () => {
    const root = makeOpfsRoot()
    const fs = makeOpfsFs(root)
    const dir = 'my-app'

    await git.init({ fs, dir })
    await fs.promises.writeFile(`${dir}/gone.txt`, new TextEncoder().encode('bye'))
    await git.add({ fs, dir, filepath: 'gone.txt' })
    await git.commit({ fs, dir, message: 'add', author: { name: 'T', email: 't@e.com' } })

    await fs.promises.unlink(`${dir}/gone.txt`)
    // git.add cannot stage a deletion — isomorphic-git raises its own NotFoundError.
    await expect(git.add({ fs, dir, filepath: 'gone.txt' })).rejects.toThrow(/gone\.txt/)

    await git.remove({ fs, dir, filepath: 'gone.txt' })
    const matrix = await git.statusMatrix({ fs, dir })
    expect(matrix.find(([path]) => path === 'gone.txt')).toEqual(['gone.txt', 1, 0, 0])
  })
})
