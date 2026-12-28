/**
 * Not-found error classification unit tests
 *
 * Locks the union of the shapes the call sites used to classify on their own,
 * so a future change cannot quietly stop treating one of them as absence.
 */

import { describe, it, expect } from 'vitest'
import { isNotFoundError } from '../not-found-error'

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
