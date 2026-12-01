import { describe, expect, it } from 'vitest'
import { isVisionImageMime } from '@/types/asset'

describe('isVisionImageMime', () => {
  it('accepts raster image types vision APIs support', () => {
    expect(isVisionImageMime('image/png')).toBe(true)
    expect(isVisionImageMime('image/jpeg')).toBe(true)
    expect(isVisionImageMime('image/webp')).toBe(true)
    expect(isVisionImageMime('image/gif')).toBe(true)
  })

  it('rejects SVG in every observed spelling', () => {
    expect(isVisionImageMime('image/svg+xml')).toBe(false)
    expect(isVisionImageMime('image/svg')).toBe(false)
    expect(isVisionImageMime('image/svg+xml;charset=utf-8')).toBe(false)
  })

  it('rejects non-image types', () => {
    expect(isVisionImageMime('application/pdf')).toBe(false)
    expect(isVisionImageMime('text/plain')).toBe(false)
    expect(isVisionImageMime('application/octet-stream')).toBe(false)
  })
})
