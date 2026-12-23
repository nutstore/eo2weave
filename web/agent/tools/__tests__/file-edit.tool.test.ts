import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ToolContext } from '../tool-types'
import type { ReadFileStateEntry } from '../tool-types'
import { editExecutor } from '../file-edit.tool'

const readFileMock = vi.fn()
const writeFileMock = vi.fn()
const getPendingChangesMock = vi.fn(() => [])
const resolveVfsTargetMock = vi.fn()
const resolveNativeDirectoryHandleMock = vi.fn()
const readPathMock = vi.fn()
const writePathMock = vi.fn()

vi.mock('@/store/opfs.store', () => ({
  useOPFSStore: {
    getState: () => ({
      readFile: readFileMock,
      writeFile: writeFileMock,
      getPendingChanges: getPendingChangesMock,
    }),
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
          readFile: async (path: string) => readFileMock(path, null, 'ws-1', 'auto'),
          writeFile: async (path: string, content: string | ArrayBuffer | Blob) => {
            const text =
              typeof content === 'string'
                ? content
                : content instanceof Blob
                  ? await content.text()
                  : new TextDecoder().decode(content)
            return writeFileMock(path, text, null, 'ws-1')
          },
        },
      }
    }
    if (target.kind === 'agent') {
      return {
        ...target,
        backend: {
          label: 'agent',
          readFile: async (path: string) => {
            const content = (await readPathMock(target.agentId, path)) ?? ''
            return {
              content,
              metadata: {
                size: typeof content === 'string' ? content.length : 0,
                contentType: 'text/plain',
              },
            }
          },
          writeFile: async (path: string, content: string | ArrayBuffer | Blob) => {
            const text =
              typeof content === 'string'
                ? content
                : content instanceof Blob
                  ? await content.text()
                  : new TextDecoder().decode(content)
            return writePathMock(target.agentId, path, text)
          },
        },
      }
    }
    return target
  },
  isVfsPath: (path: string) => path.startsWith('vfs://'),
  withVfsAgentIdHint: (message: string) => message,
}))

vi.mock('../tool-utils', () => ({
  resolveNativeDirectoryHandle: (...args: unknown[]) => resolveNativeDirectoryHandleMock(...args),
  withToolTimeout: <T>(promise: Promise<T>) => promise,
  isToolTimeoutError: () => false,
}))

function makeContext(overrides?: Partial<ToolContext>): ToolContext {
  return {
    directoryHandle: null,
    workspaceId: 'ws-1',
    projectId: 'project-1',
    currentAgentId: 'default',
    readFileState: new Map(),
    ...overrides,
  }
}

function unwrapOk(result: string) {
  const parsed = JSON.parse(result)
  expect(parsed.ok).toBe(true)
  expect(parsed.version).toBe(2)
  return parsed.data
}

function unwrapError(result: string) {
  const parsed = JSON.parse(result)
  expect(parsed.ok).toBe(false)
  expect(parsed.version).toBe(2)
  return parsed.error
}

describe('file edit tool (edits-array-only)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resolveNativeDirectoryHandleMock.mockResolvedValue(null)
  })

  it('allows editing without prior read (read-before-edit is advisory)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: readFileMock,
        writeFile: writeFileMock,
      },
    })
    readFileMock.mockResolvedValueOnce({ content: 'line1\n' })

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'line1', new_text: 'line2' }] },
      makeContext({ readFileState: new Map() })
    )
    const data = unwrapOk(result)
    expect(data.appliedCount).toBe(1)
    expect(readFileMock).toHaveBeenCalled()
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'line2\n')
  })

  it('rejects old_text/new_text parameters with descriptive error', async () => {
    const result = await editExecutor(
      { path: 'src/a.ts', old_text: '1', new_text: '2' },
      makeContext()
    )
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('edits array')
  })

  it('rejects replace_all parameter with descriptive error', async () => {
    const result = await editExecutor(
      { path: 'src/a.ts', replace_all: true, edits: [{ old_text: '1', new_text: '2' }] },
      makeContext()
    )
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('edits array')
  })

  it('rejects missing edits array with descriptive error', async () => {
    const result = await editExecutor({ path: 'src/a.ts' }, makeContext())
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('edits array')
  })

  it('rejects empty edits array', async () => {
    const result = await editExecutor({ path: 'src/a.ts', edits: [] }, makeContext())
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('edits array')
  })

  it('applies single edit via edits array', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const a = 1\n',
      metadata: { size: 12, contentType: 'text/plain' },
    })
    const readFileState = new Map<string, ReadFileStateEntry>([
      [
        'workspace:src/a.ts',
        {
          content: 'const a = 1\n',
          timestamp: Date.now(),
          isPartialView: false,
        },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: '1', new_text: '2' }] },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.totalEdits).toBe(1)
    expect(data.appliedCount).toBe(1)
    expect(data.noopCount).toBe(0)
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const a = 2\n', null, 'ws-1')
  })

  it('reuses OPFS read source policy when snapshot came from OPFS', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const a = 1\n',
      metadata: { size: 12, contentType: 'text/plain' },
      source: 'opfs',
    })
    const readFileState = new Map<string, ReadFileStateEntry>([
      [
        'workspace:src/a.ts',
        {
          content: 'const a = 1\n',
          timestamp: Date.now(),
          isPartialView: false,
          source: 'opfs',
        },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: '1', new_text: '2' }] },
      makeContext({ readFileState })
    )

    if (!JSON.parse(result).ok) console.error(result)
    unwrapOk(result)
    expect(readFileMock).toHaveBeenCalledWith('src/a.ts', null, 'ws-1', 'auto')
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const a = 2\n', null, 'ws-1')
  })

  it('resolves native handle fallback for workspace edit when context handle is missing', async () => {
    const nativeHandle = {} as FileSystemDirectoryHandle
    resolveNativeDirectoryHandleMock.mockResolvedValueOnce(nativeHandle)
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const a = 1\n',
      metadata: { size: 12, contentType: 'text/plain' },
      source: 'native',
    })
    const readFileState = new Map<string, ReadFileStateEntry>([
      [
        'workspace:src/a.ts',
        {
          content: 'const a = 1\n',
          timestamp: Date.now(),
          isPartialView: false,
          source: 'native',
        },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: '1', new_text: '2' }] },
      makeContext({ directoryHandle: null, readFileState })
    )

    unwrapOk(result)
    expect(resolveNativeDirectoryHandleMock).not.toHaveBeenCalled()
    expect(readFileMock).toHaveBeenCalledWith('src/a.ts', null, 'ws-1', 'auto')
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const a = 2\n', null, 'ws-1')
  })

  it('rejects multiple matches (ambiguous) in edits array', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = old\nconst y = old\n',
      metadata: { size: 30, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = old\nconst y = old\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'old', new_text: 'new' }] },
      makeContext({ readFileState })
    )
    const error = unwrapError(result)

    expect(error.code).toBe('ambiguous_match')
    expect(error.message).toContain('matches 2 location(s)')
    expect(error.message).toContain('line 1')
    expect(error.message).toContain('line 2')
    expect(writeFileMock).not.toHaveBeenCalled()
  })

  it('applies multiple edits via edits array', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = foo\nconst y = bar\nconst z = baz\n',
      metadata: { size: 42, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        {
          content: 'const x = foo\nconst y = bar\nconst z = baz\n',
          timestamp: Date.now(),
          isPartialView: false,
        },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'foo', new_text: 'qux' },
          { old_text: 'bar', new_text: 'quux' },
          { old_text: 'baz', new_text: 'corge' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.totalEdits).toBe(3)
    expect(data.appliedCount).toBe(3)
    expect(data.noopCount).toBe(0)
    expect(typeof data.diff).toBe('string')
    expect(data.diff).toContain('-const x = foo')
    expect(data.diff).toContain('+const x = qux')
    expect(data.diff).toContain('-const y = bar')
    expect(data.diff).toContain('+const y = quux')
    expect(writeFileMock).toHaveBeenCalledWith(
      'src/a.ts',
      'const x = qux\nconst y = quux\nconst z = corge\n',
      null,
      'ws-1'
    )
  })

  it('applies the valid edits and skips the failing ones (partial-apply)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = foo\nconst y = bar\n',
      metadata: { size: 26, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = foo\nconst y = bar\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'foo', new_text: 'qux' },
          { old_text: 'nonexistent', new_text: 'fail' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(1)
    expect(data.totalEdits).toBe(2)
    expect(data.failedEdits).toEqual([
      {
        editIndex: 1,
        code: 'old_text_not_found',
        reason: expect.stringContaining('old_text not found'),
      },
    ])
    expect(data.message).toContain('1 skipped edit')
    expect(writeFileMock).toHaveBeenCalledWith(
      'src/a.ts',
      'const x = qux\nconst y = bar\n',
      null,
      'ws-1'
    )
  })

  it('applies the earlier edit and skips the overlapping one (partial-apply)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = foobar\n',
      metadata: { size: 16, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = foobar\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'foo', new_text: 'aaa' },
          { old_text: 'foobar', new_text: 'bbb' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    // edits[0] wins; edits[1] overlaps it and is skipped.
    expect(data.appliedCount).toBe(1)
    expect(data.failedEdits).toEqual([
      {
        editIndex: 1,
        code: 'overlapping_edits',
        reason: expect.stringContaining('overlaps with edits[0]'),
      },
    ])
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const x = aaabar\n', null, 'ws-1')
  })

  it('returns the match error when ALL edits fail (nothing written)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = foo\nconst y = bar\n',
      metadata: { size: 26, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = foo\nconst y = bar\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'nope1', new_text: 'a' },
          { old_text: 'nope2', new_text: 'b' },
        ],
      },
      makeContext({ readFileState })
    )
    const error = unwrapError(result)

    expect(error.code).toBe('old_text_not_found')
    expect(error.message).toContain('edits[0]')
    expect(writeFileMock).not.toHaveBeenCalled()
  })

  it('rejects legacy batch args because batch edit is removed', async () => {
    const result = await editExecutor(
      { path: 'src/**/*.ts', find: 'old', replace: 'new' },
      makeContext()
    )
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('Batch edit capability has been removed')
  })

  it('uses read state key for agent namespace edits', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'agent',
      path: 'SOUL.md',
      agentId: 'novel-editor',
      projectId: 'project-1',
      backend: {
        label: 'agent',
        readFile: async (_path: string, options?: { encoding?: string }) =>
          options?.encoding === 'binary'
            ? {
                content: new TextEncoder().encode('hello old').buffer,
                metadata: { size: 9, contentType: 'text/plain' },
              }
            : {
                content: 'hello old',
                metadata: { size: 9, contentType: 'text/plain' },
              },
        writeFile: async (_path: string, content: string | ArrayBuffer | Blob) => {
          const text =
            typeof content === 'string'
              ? content
              : content instanceof Blob
                ? await content.text()
                : new TextDecoder().decode(content)
          return writePathMock('novel-editor', 'SOUL.md', text)
        },
      },
      agentManager: {
        readPath: readPathMock,
        writePath: writePathMock,
      },
    })
    const readFileState = new Map([
      [
        'agent:project-1:novel-editor:SOUL.md',
        { content: 'hello old', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'vfs://agents/novel-editor/SOUL.md',
        edits: [{ old_text: 'old', new_text: 'new' }],
      },
      makeContext({ readFileState })
    )

    unwrapOk(result)
    expect(writePathMock).toHaveBeenCalledWith('novel-editor', 'SOUL.md', 'hello new')
  })

  it('allows edit after range read snapshot', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = old\nconst y = old\n',
      metadata: { size: 30, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = old\n', timestamp: Date.now(), offset: 1, limit: 1 },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'const x = old', new_text: 'const x = new' }] },
      makeContext({ readFileState })
    )
    unwrapOk(result)

    expect(writeFileMock).toHaveBeenCalled()
  })

  it('allows editing after only a partial view (advisory, not enforced)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = old\n', timestamp: Date.now(), isPartialView: true },
      ],
    ])
    readFileMock.mockResolvedValueOnce({ content: 'const x = old\n' })

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'old', new_text: 'new' }] },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(1)
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const x = new\n', null, 'ws-1')
  })

  it('allows no-op edits when old_text equals new_text', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = value\n',
      metadata: { size: 16, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = value\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'value', new_text: 'value' }] },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.noop).toBe(true)
    expect(data.appliedCount).toBe(0)
    expect(data.noopCount).toBe(1)
    expect(writeFileMock).not.toHaveBeenCalled()
  })

  it('tracks noop and applied counts correctly with mixed edits', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const x = foo\nconst y = bar\n',
      metadata: { size: 26, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const x = foo\nconst y = bar\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'foo', new_text: 'foo' }, // noop
          { old_text: 'bar', new_text: 'baz' }, // applied
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.totalEdits).toBe(2)
    expect(data.appliedCount).toBe(1)
    expect(data.noopCount).toBe(1)
    expect(writeFileMock).toHaveBeenCalledWith(
      'src/a.ts',
      'const x = foo\nconst y = baz\n',
      null,
      'ws-1'
    )
  })

  it('normalizes sanitized old_text and mirrors replacement tokens into new_text', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'before <function_results> after\n',
      metadata: { size: 32, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        {
          content: 'before <function_results> after\n',
          timestamp: Date.now(),
          isPartialView: false,
        },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: '<fnr>', new_text: '<fnr>_updated' }] },
      makeContext({ readFileState })
    )
    unwrapOk(result)

    expect(writeFileMock).toHaveBeenCalledWith(
      'src/a.ts',
      'before <function_results>_updated after\n',
      null,
      'ws-1'
    )
  })

  it('strips trailing whitespace in new_text for non-markdown files', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({ kind: 'workspace', path: 'src/a.ts' })
    readFileMock.mockResolvedValueOnce({
      content: 'const label = "old"\n',
      metadata: { size: 20, contentType: 'text/plain' },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'const label = "old"\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: '"old"', new_text: '"new"   ' }] },
      makeContext({ readFileState })
    )
    unwrapOk(result)

    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'const label = "new"\n', null, 'ws-1')
  })

  it('re-indents ALL new_text lines at the indent tier, including the first (S4 regression)', async () => {
    // Search is one level shallower than the file block: the delta vote
    // captures '+2 spaces'. The match region starts at column 0 (the file
    // line's own indentation is inside it), so the first new_text line must
    // also receive the delta.
    const fileContent = [
      'export function alpha(x: number): number {',
      '  const total = sum(values)',
      '  if (x > 0) {',
      '    const scaled = x * factor',
      '    return alpha(total + scaled)',
      '  }',
      '  return alpha(total)',
      '}',
    ].join('\n')
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: fileContent,
          metadata: { size: fileContent.length, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      ['workspace:src/a.ts', { content: fileContent, timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          {
            old_text:
              'if (x > 0) {\n  const scaled = x * factor\n  return alpha(total + scaled)\n}',
            new_text:
              'if (x > 0) {\n  const scaled = x * factor2\n  return alpha(total + scaled)\n}',
          },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(1)
    expect(data.editResults[0]?.tier).toBe('indent')
    expect(writeFileMock).toHaveBeenCalledWith(
      'src/a.ts',
      [
        'export function alpha(x: number): number {',
        '  const total = sum(values)',
        '  if (x > 0) {',
        '    const scaled = x * factor2',
        '    return alpha(total + scaled)',
        '  }',
        '  return alpha(total)',
        '}',
      ].join('\n')
    )
  })

  it('adds a distinguishing-line hint for fuzzy/anchored ambiguity (S5 feedback)', async () => {
    const fileContent = 'function alpha() {\n  work(1)\n}\n\nfunction gamma() {\n  work(1)\n}\n'
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: fileContent,
          metadata: { size: fileContent.length, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      ['workspace:src/a.ts', { content: fileContent, timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'function beta() {\n  work(1)\n}', new_text: 'x' }] },
      makeContext({ readFileState })
    )
    const error = unwrapError(result)

    expect(error.code).toBe('ambiguous_match')
    expect(error.message).toContain('distinguishing line')
  })

  it('preserves trailing whitespace in new_text for markdown files', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'README.md',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: new TextEncoder().encode('Title\n').buffer,
          metadata: { size: 6, contentType: 'text/markdown' },
        }),
        writeFile: async (_path: string, content: string | ArrayBuffer | Blob) => {
          const text =
            typeof content === 'string'
              ? content
              : content instanceof Blob
                ? await content.text()
                : new TextDecoder().decode(content)
          return writeFileMock('README.md', text, null, 'ws-1')
        },
      },
    })
    readFileMock.mockResolvedValueOnce({
      content: 'Title\n',
      metadata: { size: 6, contentType: 'text/markdown' },
    })
    const readFileState = new Map([
      ['workspace:README.md', { content: 'Title\n', timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      { path: 'README.md', edits: [{ old_text: 'Title', new_text: 'Title  ' }] },
      makeContext({ readFileState })
    )
    unwrapOk(result)

    expect(writeFileMock).toHaveBeenCalledWith('README.md', 'Title  \n', null, 'ws-1')
  })

  it('matches old_text despite trailing whitespace differences (whitespace tier)', async () => {
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: 'abc   \nnext\n',
          metadata: { size: 11, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      [
        'workspace:src/a.ts',
        { content: 'abc   \nnext\n', timestamp: Date.now(), isPartialView: false },
      ],
    ])

    const result = await editExecutor(
      { path: 'src/a.ts', edits: [{ old_text: 'abc\nnext', new_text: 'replaced' }] },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    // The whitespace-insensitive tier matches despite the trailing spaces
    expect(data.appliedCount).toBe(1)
    expect(data.editResults[0]?.tier).toBe('whitespace')
    // This fixture's backend.writeFile is the raw mock (no extra args)
    expect(writeFileMock).toHaveBeenCalledWith('src/a.ts', 'replaced\n')
  })

  it('reports candidate lines in the failedEdits reason when other edits apply', async () => {
    const fileContent = 'const userName = 1\nconst userNames = 2\nconst keep = 3\n'
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: fileContent,
          metadata: { size: fileContent.length, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      ['workspace:src/a.ts', { content: fileContent, timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'const userTag = 1', new_text: 'x' },
          { old_text: 'const keep = 3', new_text: 'const keep = 4' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(1)
    expect(data.failedEdits).toHaveLength(1)
    const reason = (data.failedEdits as Array<{ reason: string }>)[0]!.reason
    // Reason carries the top candidate lines with similarity (capped at 3)
    expect(reason).toMatch(/^old_text not found \(closest candidates: line \d+ \(0\.\d+\)/)
  })

  it('labels ambiguous line numbers as pre-edit lines (partial-apply)', async () => {
    const fileContent = 'const a = 1\nconst b = 2\nconst a = 1\nconst keep = 3\n'
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: fileContent,
          metadata: { size: fileContent.length, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      ['workspace:src/a.ts', { content: fileContent, timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          { old_text: 'const b = 2', new_text: 'const b = 20' },
          { old_text: 'const a = 1', new_text: 'const a = 10' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(1)
    expect(data.failedEdits).toHaveLength(1)
    const failed = (data.failedEdits as Array<{ code: string; reason: string }>)[0]!
    expect(failed.code).toBe('ambiguous_match')
    expect(failed.reason).toContain('at pre-edit line(s)')
    expect(failed.reason).toMatch(/line 1, line 3/)
  })

  it('says the file was NOT modified when 0 of N applied with failures', async () => {
    const fileContent = 'foo\nbar\n'
    resolveVfsTargetMock.mockResolvedValueOnce({
      kind: 'workspace',
      path: 'src/a.ts',
      backend: {
        label: 'workspace',
        readFile: async () => ({
          content: fileContent,
          metadata: { size: fileContent.length, contentType: 'text/plain' },
        }),
        writeFile: writeFileMock,
      },
    })
    const readFileState = new Map([
      ['workspace:src/a.ts', { content: fileContent, timestamp: Date.now(), isPartialView: false }],
    ])

    const result = await editExecutor(
      {
        path: 'src/a.ts',
        edits: [
          // Accepted match, but a no-op replacement → appliedCount stays 0
          { old_text: 'foo', new_text: 'foo' },
          { old_text: 'does-not-exist', new_text: 'x' },
        ],
      },
      makeContext({ readFileState })
    )
    const data = unwrapOk(result)

    expect(data.appliedCount).toBe(0)
    expect(data.failedEdits).toHaveLength(1)
    expect(data.message).toContain('was NOT modified')
    expect(data.message).toContain('0 of 2 applied, 1 skipped')
    expect(data.message).not.toContain('edited with')
    expect(writeFileMock).not.toHaveBeenCalled()
  })

  it('rejects batches larger than 50 edits', async () => {
    const edits = Array.from({ length: 51 }, (_, i) => ({
      old_text: `anchor-${i}`,
      new_text: `replacement-${i}`,
    }))
    const result = await editExecutor({ path: 'src/a.ts', edits }, makeContext())
    const error = unwrapError(result)

    expect(error.code).toBe('invalid_arguments')
    expect(error.message).toContain('at most 50 edits')
  })
})
