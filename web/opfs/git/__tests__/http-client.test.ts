import { describe, it, expect, vi } from 'vitest'
import { makeGitHttp } from '../http-client'

type FetchInit = RequestInit & { duplex?: string }

async function* chunks(...parts: string[]): AsyncIterableIterator<Uint8Array> {
  for (const part of parts) yield new TextEncoder().encode(part)
}

function mockFetch(response: Response) {
  return vi.fn(async (_url: string, _init?: FetchInit) => response)
}

describe('makeGitHttp', () => {
  it('adds the Authorization header when the request has none', async () => {
    const fetchImpl = mockFetch(new Response('ok', { status: 200 }))
    const http = makeGitHttp({ authorization: 'Bearer secret', fetchImpl: fetchImpl as unknown as typeof fetch })

    await http.request({ url: 'https://proxy.example/repo.git/info/refs', method: 'GET', headers: {} })

    const init = fetchImpl.mock.calls[0][1] as FetchInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret')
  })

  it('keeps an Authorization header the caller already set (URL credentials win)', async () => {
    const fetchImpl = mockFetch(new Response('ok', { status: 200 }))
    const http = makeGitHttp({ authorization: 'Bearer secret', fetchImpl: fetchImpl as unknown as typeof fetch })

    await http.request({
      url: 'https://proxy.example/repo.git/info/refs',
      method: 'GET',
      headers: { authorization: 'Basic abc' },
    })

    const init = fetchImpl.mock.calls[0][1] as FetchInit
    const headers = init.headers as Record<string, string>
    expect(headers.authorization).toBe('Basic abc')
    expect(headers.Authorization).toBeUndefined()
  })

  it('streams the request body with duplex half', async () => {
    const fetchImpl = mockFetch(new Response('ok', { status: 200 }))
    const http = makeGitHttp({ fetchImpl: fetchImpl as unknown as typeof fetch })

    await http.request({
      url: 'https://proxy.example/repo.git/git-receive-pack',
      method: 'POST',
      headers: {},
      body: chunks('pack', 'file'),
    })

    const init = fetchImpl.mock.calls[0][1] as FetchInit
    expect(init.duplex).toBe('half')
    expect(init.body).toBeInstanceOf(ReadableStream)

    // The stream the adapter handed to fetch must yield the original chunks.
    const reader = (init.body as ReadableStream<Uint8Array>).getReader()
    const seen: string[] = []
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) seen.push(new TextDecoder().decode(value))
    }
    expect(seen).toEqual(['pack', 'file'])
  })

  it('returns response headers lower-cased and a streamed body', async () => {
    const fetchImpl = mockFetch(
      new Response('packfile-bytes', {
        status: 200,
        statusText: 'OK',
        headers: { 'Content-Type': 'application/x-git-upload-pack-result' },
      })
    )
    const http = makeGitHttp({ fetchImpl: fetchImpl as unknown as typeof fetch })

    const response = await http.request({ url: 'https://proxy.example/repo.git/git-upload-pack', method: 'POST' })

    expect(response.statusCode).toBe(200)
    expect(response.statusMessage).toBe('OK')
    expect(response.headers?.['content-type']).toBe('application/x-git-upload-pack-result')

    const parts: string[] = []
    for await (const chunk of response.body!) parts.push(new TextDecoder().decode(chunk))
    expect(parts.join('')).toBe('packfile-bytes')
  })
})
