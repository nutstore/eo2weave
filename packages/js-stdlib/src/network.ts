import type { BinaryFunction } from '@creatorweave/quickjs-runtime'

/** The caller authorizes the destination and method on every request, controls
 * redirects and response size, and attaches any credentials outside the VM. */
export type AuthorizedFetch = (
  url: string,
  options: {
    method: string
    headers: Record<string, string>
    body?: string | Uint8Array
    signal: AbortSignal
  }
) => Promise<{
  url: string
  status: number
  statusText: string
  headers: Record<string, string>
  body: Uint8Array
}>

export function bindFetch(request: AuthorizedFetch, limit: number): BinaryFunction {
  return async ([url, method, headers, text], bytes, signal) => {
    signal.throwIfAborted()
    if (
      typeof url !== 'string' ||
      typeof method !== 'string' ||
      !headers ||
      typeof headers !== 'object' ||
      Array.isArray(headers) ||
      Object.values(headers).some((value) => typeof value !== 'string')
    )
      throw new TypeError('Invalid fetch request')
    const target = new URL(url)
    if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password)
      throw new TypeError('Expected an HTTP(S) URL without credentials')
    const response = await request(target.href, {
      method: method.toUpperCase(),
      headers: headers as Record<string, string>,
      body: bytes ?? (typeof text === 'string' ? text : undefined),
      signal,
    })
    const { status, statusText, body } = response
    const metadata = new TextEncoder().encode(
      JSON.stringify({
        url: response.url,
        status,
        statusText,
        headers: response.headers,
      })
    )
    // A single byte transfer keeps arbitrary response bodies out of JSON.
    const size = 4 + metadata.byteLength + body.byteLength
    if (size > limit) throw new Error('Fetch response exceeds transfer limit')
    const packet = new Uint8Array(size)
    new DataView(packet.buffer).setUint32(0, metadata.byteLength)
    packet.set(metadata, 4)
    packet.set(body, 4 + metadata.byteLength)
    return packet
  }
}
