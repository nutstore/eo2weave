/** JSON-only messages shared by the page proxy and extension. */
export const ADAPTER_PAGE_MARKER = '__cwAdapterPage'
export const ADAPTER_TIMEOUT_MS = 55_000
export const ADAPTER_TRANSFER_BYTES = 8 * 1024 * 1024

export interface AdapterDescriptor {
  routeId: string
  name: string
  description: string
  urlRegex: string
  inputSchema: Record<string, unknown>
  /** Workflow-declared output contract; absent when the workflow declares none. */
  outputSchema?: Record<string, unknown>
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseDescriptors(value: unknown): AdapterDescriptor[] {
  if (!Array.isArray(value) || value.length > 10_000) throw new Error('Invalid adapter catalog')
  const names = new Set<string>()
  return value.map(item => {
    if (!isRecord(item) || !['routeId', 'name', 'description', 'urlRegex'].every(key => typeof item[key] === 'string') || !isRecord(item.inputSchema))
      throw new Error('Invalid adapter descriptor')
    if (names.has(item.name as string)) throw new Error('Duplicate adapter tool name')
    names.add(item.name as string)
    return {
      routeId: item.routeId,
      name: item.name,
      description: item.description,
      urlRegex: item.urlRegex,
      inputSchema: item.inputSchema,
      // Declared-only: absent stays absent; adapter descriptors are built by
      // the SW from a validated workflow contract, so a present value is
      // already an object schema — pass it through untouched.
      ...(item.outputSchema !== undefined && item.outputSchema !== null
        ? { outputSchema: item.outputSchema as Record<string, unknown> }
        : {}),
    } as AdapterDescriptor
  })
}
