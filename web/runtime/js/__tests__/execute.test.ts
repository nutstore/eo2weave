import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_LIMITS } from '@creatorweave/quickjs-runtime'
import { WorkerVfsBridgeFs } from '@/agent/tools/bash-worker/worker-vfs-bridge'
import { executeJavaScript } from '@/runtime/js/execute'

vi.mock('@/runtime/quickjs/assets', () => ({
  loadStandardLibrary: async () => ({ setup: '', extensions: [] }),
}))

describe('JavaScript module preparation', () => {
  it.each(['cancel', 'timeout'])('honors %s while the VFS is still loading', async (action) => {
    const controller = new AbortController()
    const fs = new WorkerVfsBridgeFs(() => {
      if (action === 'cancel') controller.abort()
      return new Promise<never>(() => {})
    })
    const execute = vi.fn()
    const result = await executeJavaScript(
      {
        code: 'import "./helper.mjs"',
        filename: '/workspace/main.mjs',
        mode: 'module',
        setup: '',
        limits: { ...DEFAULT_LIMITS, timeoutMs: action === 'cancel' ? 1000 : 30 },
      },
      { cwd: '/workspace', fs },
      { globals: {}, functions: {} },
      controller.signal,
      execute
    )
    expect(result).toMatchObject({
      ok: false,
      error: { code: action === 'cancel' ? 'JS_CANCELED' : 'JS_TIMEOUT' },
    })
    expect(execute).not.toHaveBeenCalled()
  })
})
