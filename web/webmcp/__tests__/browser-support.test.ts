import { describe, expect, it } from 'vitest'
import { detectWebMCPBrowserSupport } from '../browser-support'
import { WEBMCP_MIN_CHROME_VERSION } from '../constants'

const chromeUa = (version: string) =>
  `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`

describe('detectWebMCPBrowserSupport', () => {
  it('supports Chrome at the minimum version and above', () => {
    const atMin = detectWebMCPBrowserSupport(chromeUa(WEBMCP_MIN_CHROME_VERSION))
    expect(atMin.kind).toBe('chrome')
    expect(atMin.isSupported).toBe(true)
    expect(atMin.reason).toBe('ok')

    const above = detectWebMCPBrowserSupport(chromeUa('147.0.7727.15'))
    expect(above.isSupported).toBe(true)
  })

  it('rejects Chrome below the minimum version', () => {
    const result = detectWebMCPBrowserSupport(chromeUa('145.0.7632.76'))
    expect(result.kind).toBe('chrome')
    expect(result.isSupported).toBe(false)
    expect(result.reason).toBe('version-too-low')
  })

  it('reports Edge as unsupported', () => {
    const ua =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36 Edg/147.0.0.0'
    const result = detectWebMCPBrowserSupport(ua)
    expect(result.kind).toBe('edge')
    expect(result.isSupported).toBe(false)
    expect(result.reason).toBe('unsupported-browser')
  })
})
