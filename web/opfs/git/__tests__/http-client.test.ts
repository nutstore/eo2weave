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
    const http = makeGitHttp({
      authorization: 'Bearer secret',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await http.request({
      url: 'https://proxy.example/repo.git/info/refs',
      method: 'GET',
      headers: {},
    })

    const init = fetchImpl.mock.calls[0][1] as FetchInit
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer secret')
  })

  it('keeps an Authorization header the caller already set (URL credentials win)', async () => {
    const fetchImpl = mockFetch(new Response('ok', { status: 200 }))
    const http = makeGitHttp({
      authorization: 'Bearer secret',
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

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

  it("aborts the request when the caller's signal aborts", async () => {
    const fetchImpl = mockFetch(new Response('ok', { status: 200 }))
    const controller = new AbortController()
    const http = makeGitHttp({
      signal: controller.signal,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })

    await http.request({ url: 'https://proxy.example/repo.git/info/refs', method: 'GET' })
    const init = fetchImpl.mock.calls[0][1] as FetchInit
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.signal!.aborted).toBe(false)

    controller.abort()

    // The signal handed to fetch follows the caller's — clone/pull have no
    // signal parameter of their own, so this is the only way to cancel them.
    expect(init.signal!.aborted).toBe(true)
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

    const response = await http.request({
      url: 'https://proxy.example/repo.git/git-upload-pack',
      method: 'POST',
    })

    expect(response.statusCode).toBe(200)
    expect(response.statusMessage).toBe('OK')
    expect(response.headers?.['content-type']).toBe('application/x-git-upload-pack-result')

    const parts: string[] = []
    for await (const chunk of response.body!) parts.push(new TextDecoder().decode(chunk))
    expect(parts.join('')).toBe('packfile-bytes')
  })

  it('drains error response bodies immediately and replays them as text', async () => {
    const original = new Response('unauthorized', { status: 401, statusText: 'Unauthorized' })
    const http = makeGitHttp({ fetchImpl: mockFetch(original) as unknown as typeof fetch })

    const response = await http.request({
      url: 'https://proxy.example/repo.git/info/refs',
      method: 'GET',
    })

    expect(response.statusCode).toBe(401)
    // The network body is already consumed — a fresh reader hits EOF right away,
    // so retrying without reading the failed response (isomorphic-git's 401
    // loop) cannot hang the connection. (asserted via the stream rather than
    // response.bodyUsed: under the vitest environment bodyUsed stays false even
    // when the stream was drained.)
    const reader = original.body!.getReader()
    const { done } = await reader.read()
    reader.releaseLock()
    expect(done).toBe(true)

    // isomorphic-git still gets the error text for its HttpError message.
    const parts: string[] = []
    for await (const chunk of response.body!) parts.push(new TextDecoder().decode(chunk))
    expect(parts.join('')).toBe('unauthorized')
  })

  it('caps a huge error body instead of buffering it whole', async () => {
    const huge = 'x'.repeat(200_000)
    const http = makeGitHttp({
      fetchImpl: mockFetch(new Response(huge, { status: 500 })) as unknown as typeof fetch,
    })

    const response = await http.request({
      url: 'https://proxy.example/repo.git/info/refs',
      method: 'GET',
    })

    let length = 0
    for await (const chunk of response.body!) length += chunk.byteLength
    expect(length).toBe(64 * 1024)
  })

  it('cancels the upload stream when fetch rejects', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('offline')
    })
    const http = makeGitHttp({ fetchImpl: fetchImpl as unknown as typeof fetch })
    let closed = false
    async function* upload() {
      try {
        yield new Uint8Array([1])
        yield new Uint8Array([2])
      } finally {
        closed = true
      }
    }

    await expect(
      http.request({
        url: 'https://proxy.example/repo.git/git-receive-pack',
        method: 'POST',
        body: upload(),
      })
    ).rejects.toThrow('offline')

    expect(closed).toBe(true)
  })

  it('cancels the response stream when the consumer stops reading early', async () => {
    let canceled = false
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'))
      },
      cancel() {
        canceled = true
      },
    })
    const http = makeGitHttp({
      fetchImpl: mockFetch(new Response(stream, { status: 200 })) as unknown as typeof fetch,
    })

    const response = await http.request({
      url: 'https://proxy.example/repo.git/git-upload-pack',
      method: 'POST',
    })
    for await (const chunk of response.body!) {
      expect(new TextDecoder().decode(chunk)).toBe('chunk')
      break
    }

    expect(canceled).toBe(true)
  })
})
