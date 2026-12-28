/**
 * Not-found error classification
 *
 * OPFS and File System Access API calls report "this path does not exist" in
 * more than one shape: a real `DOMException` named `NotFoundError`, the same
 * name carried by a plain `Error` from a test double or Node shim, or a message
 * that only mentions the condition. Callers need one answer to "is this
 * absence, or a failure?" — so the classification lives here once instead of
 * in a private copy per module that can drift.
 *
 * Two strictness levels exist on purpose:
 * - `isNotFoundError` (union: name or message) for read/classification paths
 *   where message-based matching is load-bearing (worker-side sqlite errors do
 *   not carry DOMException names).
 * - `isNotFoundErrorByName` (name-only) for paths whose failure handling is
 *   destructive or fail-closed — a recursive delete must not treat "a probe
 *   failed and its message mentions not found" as proof of absence.
 */

/** True when the error is an OPFS "not found" (absence — not a failure). */
export function isNotFoundError(error: unknown): boolean {
  if (isNotFoundErrorByName(error)) return true
  const message = error instanceof Error ? error.message : String(error)
  // Test doubles and polyfills may not produce real DOMExceptions.
  if (message.includes('NotFoundError')) return true
  const lower = message.toLowerCase()
  return lower.includes('not found') || lower.includes('could not be found')
}

/**
 * Strict absence check: only a `not found` NAME counts (the `NotFound` alias
 * covers older browser spellings). Message text is ignored, so an unrelated
 * failure whose message merely mentions "not found" is treated as a failure,
 * never as absence.
 */
export function isNotFoundErrorByName(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === 'NotFoundError' || error.name === 'NotFound'
  }
  return error instanceof Error && (error.name === 'NotFoundError' || error.name === 'NotFound')
}
