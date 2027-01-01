/**
 * Canonical unique-ID generator shared across layers (agent messages, OPFS
 * resources, Python executions) so ID shapes cannot silently drift apart.
 *
 * Format: `<prefix>-<timestamp>-<random>`, or `<timestamp>-<random>` when no
 * prefix is given (the legacy agent message-id shape). Callers that must keep
 * a legacy persisted format wrap this helper locally instead of
 * re-implementing it.
 */
export function generateId(prefix?: string): string {
  const core = `${Date.now()}-${Math.random().toString(36).substring(2, 9)}`
  return prefix ? `${prefix}-${core}` : core
}
