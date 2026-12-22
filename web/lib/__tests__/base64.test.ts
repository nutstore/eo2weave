import { describe, expect, it } from 'vitest'
import { bytesToBase64 } from '../base64'

function naiveBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

describe('bytesToBase64', () => {
  it('encodes an empty buffer', () => {
    expect(bytesToBase64(new Uint8Array())).toBe('')
  })

  it('encodes known bytes', () => {
    expect(bytesToBase64(new TextEncoder().encode('hello'))).toBe('aGVsbG8=')
    expect(bytesToBase64(new Uint8Array([0, 255, 128]))).toBe('AP+A')
  })

  it.each([0x7fff, 0x8000, 0x8001, 3 * 0x8000 + 17])(
    'matches a byte-by-byte encoding across chunk boundaries (%i bytes)',
    (length) => {
      const bytes = new Uint8Array(length)
      for (let i = 0; i < length; i++) bytes[i] = (i * 31 + 7) & 0xff
      expect(bytesToBase64(bytes)).toBe(naiveBase64(bytes))
    }
  )

  it('encodes a multi-megabyte buffer without a call-stack error', () => {
    const bytes = new Uint8Array(4 * 1024 * 1024).fill(0x41)
    const encoded = bytesToBase64(bytes)
    expect(encoded).toHaveLength(Math.ceil(bytes.length / 3) * 4)
    expect(encoded.startsWith('QUFB')).toBe(true)
  })
})
