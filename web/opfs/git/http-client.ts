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
  /**
   * Aborts every request this client makes. Caller cancellation (the user
   * stopping the turn) reaches the fetch through this — isomorphic-git's clone
   * and pull have no signal parameter of their own.
   */
  signal?: AbortSignal
  /** Injectable for tests. */
  fetchImpl?: typeof fetch
}

/** Combine a call-wide signal with the one isomorphic-git hands to a request. */
function linkSignals(outer?: AbortSignal, inner?: AbortSignal): AbortSignal | undefined {
  if (!outer) return inner
  if (!inner) return outer
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([outer, inner])
  // Fallback for engines without AbortSignal.any: an explicit controller that
  // follows either signal.
  const controller = new AbortController()
  const abort = (source: AbortSignal) => controller.abort(source.reason)
  if (outer.aborted) abort(outer)
  else if (inner.aborted) abort(inner)
  else {
    outer.addEventListener('abort', () => abort(outer), { once: true })
    inner.addEventListener('abort', () => abort(inner), { once: true })
  }
  return controller.signal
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

/**
 * Cap on how much of an error response body is kept. Error bodies are only
 * used as text in the HttpError message (HTML from a proxy, a git server's
 * plain-text reason), so a bounded read is plenty.
 */
const MAX_ERROR_BODY_BYTES = 64 * 1024

/**
 * Read at most `limit` bytes from `stream` and release it. Used for non-2xx
 * responses, whose body isomorphic-git may never read (its 401 retry loop in
 * `discover` issues the next request without draining the failed one), which
 * would leave the connection hanging until GC.
 */
async function drainBounded(
  stream: ReadableStream<Uint8Array>,
  limit: number
): Promise<Uint8Array> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (total < limit) {
      const { value, done } = await reader.read()
      if (done) break
      if (!value || value.byteLength === 0) continue
      const room = limit - total
      const slice = value.byteLength > room ? value.subarray(0, room) : value
      chunks.push(slice)
      total += slice.byteLength
    }
  } catch {
    // Broken / aborted error body — whatever was read is enough for the message.
  } finally {
    // Releases the connection whether we hit the cap or the stream ended.
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

/** Replay already-buffered bytes as a one-chunk body. */
async function* bufferedBody(bytes: Uint8Array): AsyncIterableIterator<Uint8Array> {
  yield bytes
}

async function* toAsyncIterable(
  stream: ReadableStream<Uint8Array>
): AsyncIterableIterator<Uint8Array> {
  const reader = stream.getReader()
  let drained = false
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) {
        drained = true
        return
      }
      if (value) yield value
    }
  } finally {
    // The consumer stopped early (parse error, abort, a thrown caller) — cancel
    // the reader so the browser lets go of the connection.
    if (!drained) await reader.cancel().catch(() => undefined)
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
    async request({
      url,
      method = 'GET',
      headers,
      body,
      signal,
    }: GitHttpRequest): Promise<GitHttpResponse> {
      const requestHeaders: Record<string, string> = { ...(headers ?? {}) }
      const hasAuthorization = Object.keys(requestHeaders).some(
        (key) => key.toLowerCase() === 'authorization'
      )
      if (!hasAuthorization && options.authorization) {
        requestHeaders.Authorization = options.authorization
      }

      const init: RequestInit & { duplex?: 'half' } = {
        method,
        headers: requestHeaders,
        signal: linkSignals(options.signal, signal),
      }
      if (body) {
        const upload = toReadableStream(body)
        init.body = upload
        // Required by the Fetch spec for streaming request bodies.
        init.duplex = 'half'
      }

      let response: Response
      try {
        response = await doFetch(url, init)
      } catch (error) {
        // fetch rejects (offline, abort) without reading the upload stream —
        // close our end of it so its source is not left open.
        if (init.body)
          await (init.body as ReadableStream<Uint8Array>).cancel().catch(() => undefined)
        throw error
      }

      const result: GitHttpResponse = {
        url: response.url || url,
        method,
        statusCode: response.status,
        statusMessage: response.statusText,
        headers: lowerCaseHeaders(response.headers),
      }
      if (response.status >= 400) {
        // Buffer the (bounded) error text now and release the connection right
        // away. isomorphic-git still reads it for the HttpError message, but a
        // retry loop that throws the response away cannot leak it.
        if (response.body) {
          result.body = bufferedBody(await drainBounded(response.body, MAX_ERROR_BODY_BYTES))
        }
        return result
      }
      if (response.body) {
        result.body = toAsyncIterable(response.body)
      }
      return result
    },
  }
}
