/**
 * Not-found error classification
 *
 * OPFS and File System Access API calls report "this path does not exist" in
 * more than one shape: a real `DOMException` named `NotFoundError`, the same
 * name carried by a plain `Error` from a test double or Node shim, or a message
 * that only mentions the condition. Callers need one answer to "is this
 * absence, or a failure?" — so the classification lives here once instead of
 * in a private copy per module that can drift.
 */

/** True when the error is an OPFS "not found" (absence — not a failure). */
export function isNotFoundError(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === 'NotFoundError' || error.name === 'NotFound'
  }
  if (error instanceof Error) {
    if (error.name === 'NotFoundError' || error.name === 'NotFound') return true
    // Test doubles and polyfills may not produce real DOMExceptions.
    if (error.message.includes('NotFoundError')) return true
  }
  const message = (error instanceof Error ? error.message : String(error)).toLowerCase()
  return message.includes('not found') || message.includes('could not be found')
}
