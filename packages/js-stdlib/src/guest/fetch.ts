declare function jsFetch(args: unknown[], bytes?: BufferSource): Promise<Uint8Array>

export async function fetch(
  url: string | URL,
  options: {
    method?: string
    headers?: HeadersInit
    body?: string | BufferSource
  } = {}
) {
  const { method = 'GET', body } = options
  const headers = Object.fromEntries(new Headers(options.headers))
  const packet = await jsFetch(
    [String(url), method, headers, typeof body === 'string' ? body : null],
    typeof body === 'string' ? undefined : body
  )
  const end = 4 + new DataView(packet.buffer).getUint32(0)
  const decoder = new TextDecoder()
  const meta = JSON.parse(decoder.decode(packet.subarray(4, end)))
  const data = packet.subarray(end)
  return {
    ...meta,
    ok: meta.status >= 200 && meta.status < 300,
    headers: new Headers(meta.headers),
    arrayBuffer: async () => data.slice().buffer,
    text: async () => decoder.decode(data),
    json: async () => JSON.parse(decoder.decode(data)),
  }
}
