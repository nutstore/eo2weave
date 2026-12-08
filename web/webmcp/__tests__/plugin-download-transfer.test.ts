import { describe, expect, it, vi } from 'vitest'
import {
  assertPublicHttpsDownloadUrl,
  assertValidMcpEndpointUrl,
  isForbiddenIpLiteral,
  streamPluginDownload,
} from '../../../browser-extension/entrypoints/webmcp/plugin-download-transfer'

/**
 * The privileged download path refuses URLs that could aim the background
 * fetch at loopback / private-network endpoints. There is deliberately NO host
 * allowlist: `plugin_download` is a general protocol whose legitimate hosts are
 * owned by the calling page tool (workspace attachments, file-discussion
 * exports, registry packages, …), so any public HTTPS host must pass. The
 * GitHub raw host is used below only because the mirror-fallback cases need a
 * URL shape the mirror derivation understands.
 */
const RAW_BASE = 'https://raw.githubusercontent.com/nutstore/eo2weave/main/registry/packages'
const rawAsset = (name: string) => `${RAW_BASE}/${name}`

/** Hostname exactly as the validator derives it (lowercased, no brackets). */
const hostOf = (url: string) =>
  new URL(url).hostname.toLowerCase().replace(/^\[/, '').replace(/\]$/, '').replace(/\.$/, '')

// The plugin-download plan's URL comes from an untrusted page tool result and
// is fetched by the extension with background privileges. The contract: only
// public HTTPS hosts are fetched; anything that could aim the privileged
// fetch at loopback / private-network endpoints is refused BEFORE the fetch
// (#139 review round 6: untrusted URLs reach privileged fetch).
describe('plugin download URL validation', () => {
  it('refuses private / loopback / non-https download hosts', () => {
    for (const url of [
      'http://cdn.example.com/a.pdf',
      'file:///etc/passwd',
      'https://localhost/a.pdf',
      'https://printer.local/a.pdf',
      'https://vault.internal/a.pdf',
      'https://nas.home.arpa/a.pdf',
      'https://127.0.0.1/a.pdf',
      'https://10.0.0.5/a.pdf',
      'https://172.16.4.4/a.pdf',
      'https://192.168.1.1/a.pdf',
      'https://169.254.169.254/a.pdf',
      'https://[::1]/a.pdf',
      'https://[fe80::1]/a.pdf',
      'https://user:pass@cdn.example.com/a.pdf',
    ]) {
      expect(() => assertPublicHttpsDownloadUrl(url)).toThrow()
    }
    // A public host is allowed regardless of which page tool produced it: the
    // address-space guard is the control, not a fixed host list (38c7ba1e).
    expect(() => assertPublicHttpsDownloadUrl('https://cdn.example.com/a.pdf')).not.toThrow()
    expect(() => assertPublicHttpsDownloadUrl('https://workspace.example.com/task/api/file/download/1?sign=x')).not.toThrow()
    // The canonical GitHub raw host and its CN mirror keep working.
    expect(() => assertPublicHttpsDownloadUrl(rawAsset('asset.zip'))).not.toThrow()
    expect(() => assertPublicHttpsDownloadUrl('https://cdn.jsdelivr.net/gh/nutstore/eo2weave@main/asset.zip')).not.toThrow()
  })

  // Driven through the predicate directly: it shares the family rules with the
  // URL-level guard, and asserting it separately keeps a per-family regression
  // from being masked by the hostname checks.
  it('rejects the full IPv6 private/reserved families and IPv4 oddities (#148 round 7: some link-local addresses pass validation)', () => {
    const blocked = [
      // IPv6 loopback / unspecified, expanded and mapped forms.
      'https://[::1]/a.pdf',
      'https://[0:0:0:0:0:0:0:1]/a.pdf',
      'https://[::]/a.pdf',
      // IPv4-mapped IPv6 carrying private IPv4 addresses. NOTE: the URL
      // parser canonicalizes the dotted form to hex groups, so the runtime
      // sees ::ffff:7f00:1 — both spellings are asserted via the hex form.
      'https://[::ffff:7f00:1]/a.pdf',       // → 127.0.0.1
      'https://[::ffff:a00:1]/a.pdf',        // → 10.0.0.1
      'https://[::ffff:c0a8:109]/a.pdf',     // → 192.168.1.9
      'https://[::ffff:a9fe:a9fe]/a.pdf',    // → 169.254.169.254
      'https://[::ffff:6464:1]/a.pdf',       // → 100.64.0.1 (CGNAT)
      'https://[::ffff:0.1.2.3]/a.pdf',      // → 0.1.2.3 (0/8; dotted survives parsing)
      // Link-local fe80::/10 (not just textual fe80 prefix).
      'https://[fe80::]/a.pdf',
      'https://[febf::1]/a.pdf',
      // Unique-local fc00::/7 (fd00::/8 included).
      'https://[fc00::1]/a.pdf',
      'https://[fd12:3456:789a::1]/a.pdf',
      // Deprecated IPv6 site-local fec0::/10 — still routed locally by some
      // stacks, so it must be refused like unique-local (#148 round 8).
      'https://[fec0::1]/a.pdf',
      'https://[feef:1234::1]/a.pdf',
      // NAT64 well-known prefix embedding a loopback IPv4.
      'https://[64:ff9b::127.0.0.1]/a.pdf',
      // NAT64 RFC 8215 LOCAL-USE prefix embedding private/loopback IPv4s —
      // routes through a local NAT64 gateway (#148 round 8).
      'https://[64:ff9b:1::127.0.0.1]/a.pdf',
      'https://[64:ff9b:1::10.0.0.1]/a.pdf',
      'https://[64:ff9b:1::7f00:1]/a.pdf',
      // IPv4 reserved families.
      'https://0.1.2.3/a.pdf',            // 0.0.0.0/8
      'https://100.64.0.1/a.pdf',         // CGNAT 100.64/10
      'https://100.127.255.255/a.pdf',    // CGNAT upper bound
      'https://192.0.0.1/a.pdf',          // 192.0.0/24
      'https://192.0.2.9/a.pdf',          // TEST-NET-1
      'https://198.18.0.1/a.pdf',         // benchmarking 198.18/15
      'https://198.19.255.255/a.pdf',     // benchmarking upper bound
      'https://198.51.100.7/a.pdf',       // TEST-NET-2
      'https://203.0.113.9/a.pdf',        // TEST-NET-3
      'https://224.0.0.1/a.pdf',          // multicast 224/4
      'https://240.0.0.1/a.pdf',          // reserved 240/4
      'https://255.255.255.255/a.pdf',    // broadcast
      // Bare-hostname and malformed-literal refusals are URL-shape checks and
      // stay in the validator test above; this loop is only about IP families.
    ]
    for (const url of blocked) {
      expect(isForbiddenIpLiteral(hostOf(url)), url).toBe(true)
    }
    // Public addresses still pass.
    for (const ok of [
      'https://[2606:4700::6810:85e5]/a.pdf', // public IPv6 (Cloudflare)
      'https://8.8.8.8/a.pdf',
      'https://100.200.1.1/a.pdf',            // above CGNAT range
      'https://198.20.0.1/a.pdf',             // outside 198.18/15
      // NAT64 prefixes embedding a PUBLIC IPv4 must still pass (#148 round 8).
      'https://[64:ff9b::8.8.8.8]/a.pdf',
      'https://[64:ff9b:1::8.8.8.8]/a.pdf',
    ]) {
      expect(isForbiddenIpLiteral(hostOf(ok)), ok).toBe(false)
    }
  })

  it('refuses a response whose final URL cannot be read', async () => {
    // With redirect: 'follow' the browser resolves the chain itself, so an
    // opaque response (url: '', no readable target) is the one case that
    // cannot be validated at all — it must be refused rather than trusted.
    const fetchSpy = vi.fn(async (_url: string | URL, _init?: RequestInit) => ({
      type: 'opaqueredirect',
      ok: false,
      status: 0,
      url: '',
      headers: new Headers(), // empty: the browser filtered the headers away
      arrayBuffer: async () => new ArrayBuffer(0),
    }))
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    try {
      const frames: Array<{ type?: string; message?: string }> = []
      await streamPluginDownload(
        {
          transferId: 't1',
          downloadUrl: rawAsset('a.pdf'),
          savePath: '/',
          fileName: 'a.pdf',
        } as never,
        (frame) => { frames.push(frame as { type?: string; message?: string }) },
      )
      // Refused on the canonical host, then retried once on the jsDelivr
      // mirror — exactly one request per candidate, each asking the browser
      // to follow so the landing URL becomes readable.
      const targets = fetchSpy.mock.calls.map(call => String(call[0]))
      expect(targets).toHaveLength(2)
      expect(targets.every(target => target.startsWith('https://raw.githubusercontent.com/') || target.startsWith('https://cdn.jsdelivr.net/'))).toBe(true)
      for (const call of fetchSpy.mock.calls) {
        expect((call[1] as RequestInit).redirect).toBe('follow')
      }
      expect(frames[0]!.type).toBe('error')
      expect(frames[0]!.message).toContain('no readable final URL')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('refuses a chain that lands on a private endpoint (#148 round 7: redirects reach private endpoints)', async () => {
    // The browser follows the 302 internally; the FINAL landing URL is what
    // the guard validates. A chain onto the metadata endpoint must be refused
    // so its body never reaches the caller.
    const fetchSpy = vi.fn(async () => ({
      ok: true,
      status: 200,
      url: 'https://169.254.169.254/latest/meta-data/',
      headers: new Headers({ 'content-type': 'text/plain' }),
      arrayBuffer: async () => new TextEncoder().encode('secret').buffer as ArrayBuffer,
    }))
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    try {
      const frames: Array<{ type?: string; errorCode?: string; message?: string }> = []
      await streamPluginDownload(
        {
          transferId: 't1',
          downloadUrl: rawAsset('asset.pdf'),
          savePath: '/',
          fileName: 'asset.pdf',
        } as never,
        (frame) => { frames.push(frame as { type?: string; errorCode?: string; message?: string }) },
      )
      expect(frames[0]!.type).toBe('error')
      expect(frames[0]!.message).toContain('not allowed')
      expect(frames[0]!.errorCode).toBe('WEBMCP_PLUGIN_DOWNLOAD_STREAM_FAILED')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('completes a download whose chain lands on a public CDN host', async () => {
    // The reported case: a workspace attachment URL answers 302 to its CDN.
    // Both ends are public, so the transfer must succeed.
    const fetched: string[] = []
    const fetchSpy = vi.fn(async (url: string | URL) => {
      fetched.push(String(url))
      return {
        ok: true,
        status: 200,
        url: 'https://www.example-cdn.net/c/dl-file/2026-05/28/a.pdf',
        headers: new Headers({ 'content-type': 'application/pdf' }),
        arrayBuffer: async () => new TextEncoder().encode('payload').buffer as ArrayBuffer,
      }
    })
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    try {
      const frames: Array<{ type?: string }> = []
      await streamPluginDownload(
        {
          transferId: 't1',
          downloadUrl: rawAsset('a.pdf'),
          savePath: '/',
          fileName: 'a.pdf',
        } as never,
        (frame) => { frames.push(frame as { type?: string }) },
      )
      // One request: the browser resolved the chain, we validated the landing.
      expect(fetched).toEqual([rawAsset('a.pdf')])
      expect(frames.map((f) => f.type)).toEqual(['start', 'chunk', 'end'])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('never fetches a blocked download URL (#139 review round 6: untrusted URLs reach privileged fetch)', async () => {
    const fetchSpy = vi.fn()
    const originalFetch = globalThis.fetch
    globalThis.fetch = fetchSpy as unknown as typeof fetch
    try {
      const frames: Array<{ type?: string; message?: string }> = []
      await streamPluginDownload(
        {
          transferId: 't1',
          downloadUrl: 'https://127.0.0.1/internal',
          savePath: '/',
          fileName: 'payload.bin',
        } as never,
        (frame) => { frames.push(frame as { type?: string; message?: string }) },
      )
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(frames[0]!.type).toBe('error')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

// The mcp_proxy_fetch / mcp_proxy_fetch_stream handlers fetch arbitrary
// caller-supplied URLs with background privileges (#148, same family as the
// plugin-download SSRF). MCP semantics differ from downloads: servers
// legitimately run on the user's machine (localhost dev presets exist), so
// http + loopback is allowed, but intranet / adjacent-host targets stay
// refused. The background handlers themselves need heavy chrome.* mocks to
// unit-test; this file pins the validator contract they now enforce.
describe('MCP endpoint URL validation (mcp_proxy_fetch / _stream)', () => {
  it('allows http+loopback MCP dev servers but refuses intranet targets', () => {
    // Legitimate: localhost dev MCP servers (documented presets).
    expect(() => assertValidMcpEndpointUrl('http://localhost:3001/mcp-database')).not.toThrow()
    expect(() => assertValidMcpEndpointUrl('http://127.0.0.1:3011/mcp')).not.toThrow()
    expect(() => assertValidMcpEndpointUrl('https://mcp.figma.com/mcp')).not.toThrow()
    expect(() => assertValidMcpEndpointUrl('https://mail-mcp.jianguoyun.net.cn/mcp')).not.toThrow()

    // Refused: non-http(s) schemes and embedded credentials.
    for (const url of [
      'file:///etc/passwd',
      'ftp://mcp.example.com/mcp',
      'https://user:pass@mcp.example.com/mcp',
      // Refused: private / link-local / CGNAT / reserved IP literals.
      'http://10.0.0.5/mcp',
      'http://172.16.4.4/mcp',
      'http://192.168.1.1/mcp',
      'http://169.254.169.254/mcp',
      'http://100.64.0.1/mcp',
      // Loopback is exempted, but 127.x forms disguised via IPv4-embedded
      // IPv6 are NOT plain loopback and stay refused.
      'http://[::ffff:127.0.0.1]/mcp',
      // 127/8 IS exempted as loopback; refused here instead: an intranet
      // .local host that a hostname-style allowlist would miss.
      'http://nas.local:8443/mcp',
      'https://printer.local/mcp',
      'https://vault.internal/mcp',
      // RFC 4193 home-network suffix — resolves only inside the LAN.
      'https://nas.home.arpa:8443/mcp',
      'https://[fe80::1]/mcp',
      'https://[::ffff:10.0.0.5]/mcp',
      'https://[64:ff9b::10.0.0.5]/mcp',
    ]) {
      expect(() => assertValidMcpEndpointUrl(url)).toThrow()
    }
  })

  it('exempts only plain loopback forms, not loopback embedded in mapped/NAT64 IPv6', () => {
    expect(() => assertValidMcpEndpointUrl('http://[::1]:3011/mcp')).not.toThrow()
    expect(() => assertValidMcpEndpointUrl('http://[0:0:0:0:0:0:0:1]:3011/mcp')).not.toThrow()
    // ::ffff:127.0.0.1 routes as an IPv4-mapped loopback — still allowed,
    // but the mapped PRIVATE form below must stay refused.
    expect(() => assertValidMcpEndpointUrl('http://[::ffff:192.168.1.1]/mcp')).toThrow()
  })

  it('refuses the unspecified address :: (routes to this host like loopback, but is not loopback)', () => {
    expect(() => assertValidMcpEndpointUrl('http://[::]/mcp')).toThrow()
    expect(() => assertValidMcpEndpointUrl('http://[0:0:0:0:0:0:0:0]/mcp')).toThrow()
    // Invariant sanity: the true loopback ::1 must remain allowed.
    expect(() => assertValidMcpEndpointUrl('http://[::1]/mcp')).not.toThrow()
  })
})
