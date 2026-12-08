import { describe, expect, it } from 'vitest'

import { decodeBase64ToString } from '../base64'

describe('decodeBase64ToString', () => {
  it('decodes ASCII text', () => {
    expect(decodeBase64ToString(btoa('hello world'))).toBe('hello world')
  })

  it('decodes multi-byte UTF-8 text', () => {
    // base64 of UTF-8 "进程日志 ✓" (btoa cannot encode non-Latin1 directly)
    expect(decodeBase64ToString('6L+b56iL5pel5b+XIOKckw==')).toBe('进程日志 ✓')
  })

  it('decodes 4-byte UTF-8 (emoji) without corruption', () => {
    // base64 of UTF-8 "log 🚀 done"
    expect(decodeBase64ToString('bG9nIPCfmoAgZG9uZQ==')).toBe('log 🚀 done')
  })

  it('returns empty string on invalid base64', () => {
    expect(decodeBase64ToString('!!not-base64!!')).toBe('')
  })

  it('returns empty string for empty input', () => {
    expect(decodeBase64ToString('')).toBe('')
  })
})
