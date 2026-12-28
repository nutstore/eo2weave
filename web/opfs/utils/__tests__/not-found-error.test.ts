/**
 * Not-found error classification unit tests
 *
 * Locks the union of the shapes the call sites used to classify on their own,
 * so a future change cannot quietly stop treating one of them as absence.
 * The strict name-only variant gets its own block: it must keep ignoring
 * message text, which is what keeps fail-closed callers (recursive deletes,
 * import recovery) from misreading an unrelated failure as absence.
 */

import { describe, it, expect } from 'vitest'
import { isNotFoundError, isNotFoundErrorByName } from '../not-found-error'

describe('isNotFoundError', () => {
  it('treats a DOMException named NotFoundError as absence', () => {
    expect(isNotFoundError(new DOMException('missing', 'NotFoundError'))).toBe(true)
  })

  it('treats a DOMException named NotFound as absence', () => {
    expect(isNotFoundError(new DOMException('missing', 'NotFound'))).toBe(true)
  })

  it('treats a plain Error named NotFoundError as absence', () => {
    const error = new Error('missing')
    error.name = 'NotFoundError'
    expect(isNotFoundError(error)).toBe(true)
  })

  it('treats a message that names NotFoundError as absence', () => {
    expect(isNotFoundError(new Error('Failed: NotFoundError'))).toBe(true)
  })

  it('treats a message that says the path was not found as absence', () => {
    expect(isNotFoundError(new Error('Directory could not be found'))).toBe(true)
    expect(isNotFoundError(new Error('file not found'))).toBe(true)
  })

  it('does not treat an unrelated DOMException as absence', () => {
    expect(isNotFoundError(new DOMException('busy', 'InvalidStateError'))).toBe(false)
  })

  it('does not treat an unrelated error as absence', () => {
    expect(isNotFoundError(new Error('QuotaExceededError: no space left'))).toBe(false)
    expect(isNotFoundError(undefined)).toBe(false)
    expect(isNotFoundError(null)).toBe(false)
  })
})

describe('isNotFoundErrorByName', () => {
  it('treats a DOMException named NotFoundError as absence', () => {
    expect(isNotFoundErrorByName(new DOMException('missing', 'NotFoundError'))).toBe(true)
  })

  it('treats a DOMException named NotFound as absence', () => {
    expect(isNotFoundErrorByName(new DOMException('missing', 'NotFound'))).toBe(true)
  })

  it('treats a plain Error named NotFoundError as absence', () => {
    const error = new Error('missing')
    error.name = 'NotFoundError'
    expect(isNotFoundErrorByName(error)).toBe(true)
  })

  it('ignores message-only matches, including the NotFoundError token', () => {
    expect(isNotFoundErrorByName(new Error('Failed: NotFoundError'))).toBe(false)
    expect(isNotFoundErrorByName(new Error('Directory could not be found'))).toBe(false)
    expect(isNotFoundErrorByName(new Error('file not found'))).toBe(false)
  })

  it('does not treat an unrelated DOMException as absence', () => {
    expect(isNotFoundErrorByName(new DOMException('busy', 'InvalidStateError'))).toBe(false)
  })

  it('does not treat non-error values as absence', () => {
    expect(isNotFoundErrorByName(undefined)).toBe(false)
    expect(isNotFoundErrorByName(null)).toBe(false)
    expect(isNotFoundErrorByName('NotFoundError')).toBe(false)
  })
})
