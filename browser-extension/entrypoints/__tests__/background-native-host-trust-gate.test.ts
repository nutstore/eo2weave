import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'

// Native-host trust gate (#589 review): since the per-action allowlist was
// removed, the trusted-sender check at the top of the `native_host_call`
// branch is the ONLY thing standing between a web page and the host's full
// dispatch table (disk writes, exec, execpolicy rewriting). These tests run
// the ACTUAL branch source (same transpile-slice approach as the other
// background tests) and pin both sides of the gate:
//   - an untrusted sender is rejected with UNAUTHORIZED_SENDER before the
//     action is even looked at
//   - a trusted sender still reaches the dispatch (the sendNativeMessage call
//     goes out with the requested action intact)
const background = readFileSync(new URL('../background.ts', import.meta.url), 'utf8')

const branchStart = background.indexOf("if (message.type === 'native_host_call')")
const branchEnd = background.indexOf("sendResponse({ ok: false, error: `Unknown message type:", branchStart)
if (branchStart < 0 || branchEnd < 0) {
  throw new Error('native_host_call branch markers not found in background.ts')
}
const branch = background.slice(branchStart, branchEnd)

const source = ts.transpileModule(`
  const isTrustedCreatorWeaveSenderUrl = (senderUrl) => {
    if (!senderUrl) return false
    try {
      const url = new URL(senderUrl)
      const trusted = new Set([
        'https://weave.eo2suite.cn',
        'https://weave.eo2suite.com',
        'https://creatorweave.eo2suite.cn',
        'http://localhost:5173',
      ])
      const { hostname, port, protocol } = url
      const isLoopback = protocol === 'http:' && port !== '' && ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
      return trusted.has(url.origin) || isLoopback
    } catch {
      return false
    }
  };
  (async ({ message, _sender, sendResponse, chrome }) => {
    ${branch}
  });
`, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText

interface Sender {
  url?: string
  id?: string
}

interface HarnessCall {
  payload: Record<string, unknown>
}

function setup(sender: Sender) {
  let response: unknown
  const sendResponse = (r: unknown) => { response = r }
  const calls: HarnessCall[] = []
  const chrome = {
    runtime: {
      id: 'ext-id-123',
      lastError: undefined,
      sendNativeMessage: (
        _host: string,
        payload: Record<string, unknown>,
        cb: (response: unknown) => void,
      ) => {
        calls.push({ payload })
        // The host never answers in this harness: resolve the NM callback
        // asynchronously so the branch's await/sendResponse chain completes.
        queueMicrotask(() => cb(undefined))
      },
    },
  }
  const handle = runInContext(
    source,
    createContext({ chrome, setTimeout, clearTimeout, URL }),
  ) as
    (args: { message: Record<string, unknown>; _sender: Sender; sendResponse: (r: unknown) => void; chrome: unknown }) => Promise<void>
  const run = (message: Record<string, unknown>) =>
    handle({ message, _sender: sender, sendResponse, chrome })
  return { run, getResponse: () => response, calls }
}

const EXTENSION_PAGE_SENDER = { url: 'chrome-extension://ext-id-123/popup.html', id: 'ext-id-123' }
const TRUSTED_WEBAPP_SENDER = { url: 'https://weave.eo2suite.com/app/projects', id: 'ext-id-123' }
const UNTRUSTED_SENDER = { url: 'https://evil.example.com/exploit', id: 'ext-id-123' }

describe('native_host_call trusted-sender gate', () => {
  it('rejects an untrusted sender before reaching the host dispatch', async () => {
    const t = setup(UNTRUSTED_SENDER)
    await t.run({ type: 'native_host_call', action: 'write_file' })
    const res = t.getResponse() as { ok?: boolean; errorCode?: string; error?: string }
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('UNAUTHORIZED_SENDER')
    expect(res.error).toContain('native_host_call from untrusted sender')
    // Nothing was forwarded to the host: the gate is the enforcement point.
    expect(t.calls).toHaveLength(0)
  })

  it('rejects an empty sender URL (no url = untrusted)', async () => {
    const t = setup({ id: 'ext-id-123' })
    await t.run({ type: 'native_host_call', action: 'list_scopes' })
    const res = t.getResponse() as { ok?: boolean; errorCode?: string }
    expect(res.ok).toBe(false)
    expect(res.errorCode).toBe('UNAUTHORIZED_SENDER')
    expect(t.calls).toHaveLength(0)
  })

  it('still dispatches for the extension\u2019s own pages', async () => {
    const t = setup(EXTENSION_PAGE_SENDER)
    await t.run({ type: 'native_host_call', action: 'list_scopes' })
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].payload.action).toBe('list_scopes')
    // No allowlist re-check at this layer: the trusted-sender gate passed and
    // the host's own dispatch is authoritative for which actions exist.
    expect(t.getResponse()).toEqual({ ok: false, error: 'Empty response from native host' })
  })

  it('still dispatches for trusted CreatorWeave web app origins', async () => {
    const t = setup(TRUSTED_WEBAPP_SENDER)
    await t.run({ type: 'native_host_call', action: 'list_scopes' })
    expect(t.calls).toHaveLength(1)
    expect(t.calls[0].payload.action).toBe('list_scopes')
    expect(t.getResponse()).toEqual({ ok: false, error: 'Empty response from native host' })
  })
})
