/**
 * isomorphic-git `http` plugin backed by `fetch`.
 *
 * The git smart-HTTP protocol needs two things from the transport that a plain
 * `fetch(url).then(r => r.text())` does not give:
 *
 *  - the request body is an async iterable of chunks (a packfile on push), so
 *    it has to be streamed rather than buffered into a string;
 *  - the response body is also a stream — `git-upload-pack` returns a packfile
 *    that can be several megabytes, and buffering it would double memory.
 *
 * `duplex: 'half'` is required by the Fetch spec whenever the request body is a
 * stream. Without it the browser rejects the request before it is sent.
 */

import type { HttpClient, GitHttpRequest, GitHttpResponse } from 'isomorphic-git'

export interface GitHttpOptions {
  /**
   * Value for the `Authorization` header, e.g. `Bearer <token>`.
   *
   * An Authorization header already produced by isomorphic-git (from
   * credentials embedded in the remote URL) wins over this — that is the
   * caller being explicit about one specific request.
   */
  authorization?: string
  /** Injectable for tests. */
  fetchImpl?: typeof fetch
}

function toReadableStream(body: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = body[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next()
      if (done) {
        controller.close()
        return
      }
      if (value) controller.enqueue(value)
    },
    async cancel() {
      await iterator.return?.()
    },
  })
}

async function* toAsyncIterable(stream: ReadableStream<Uint8Array>): AsyncIterableIterator<Uint8Array> {
  const reader = stream.getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) return
      if (value) yield value
    }
  } finally {
    reader.releaseLock()
  }
}

function lowerCaseHeaders(headers: Headers): Record<string, string> {
  const result: Record<string, string> = {}
  headers.forEach((value, key) => {
    result[key.toLowerCase()] = value
  })
  return result
}

export function makeGitHttp(options: GitHttpOptions = {}): HttpClient {
  const doFetch = options.fetchImpl ?? fetch

  return {
    async request({ url, method = 'GET', headers, body, signal }: GitHttpRequest): Promise<GitHttpResponse> {
      const requestHeaders: Record<string, string> = { ...(headers ?? {}) }
      const hasAuthorization = Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'authorization')
      if (!hasAuthorization && options.authorization) {
        requestHeaders.Authorization = options.authorization
      }

      const init: RequestInit & { duplex?: 'half' } = {
        method,
        headers: requestHeaders,
        signal,
      }
      if (body) {
        init.body = toReadableStream(body)
        // Required by the Fetch spec for streaming request bodies.
        init.duplex = 'half'
      }

      const response = await doFetch(url, init)

      const result: GitHttpResponse = {
        url: response.url || url,
        method,
        statusCode: response.status,
        statusMessage: response.statusText,
        headers: lowerCaseHeaders(response.headers),
      }
      if (response.body) {
        result.body = toAsyncIterable(response.body)
      }
      return result
    },
  }
}
