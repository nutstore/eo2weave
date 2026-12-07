/**
 * The icon facade must render OUTLINED glyphs by default.
 *
 * Regression: `Icon` passed `fill={filled ? 'currentColor' : undefined}` to
 * `HugeiconsIcon`, which merges props as `{...defaultAttributes, ...rest}`.
 * `defaultAttributes` carries `fill: 'none'`, and an explicit `fill: undefined`
 * in `rest` overwrites it — React then omits the attribute and the SVG falls
 * back to the SVG default fill, which is BLACK. Every icon in the composer
 * rendered as a solid black block (the `@` agent pill, the YOLO warning
 * triangle, the disk-policy glyph).
 *
 * These tests pin the attribute at the SVG level, which is where the bug lived.
 * Asserting on `data-icon` alone would not have caught it.
 */
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Icon } from '@/components/icons/hgi'

function svgFor(props: Parameters<typeof Icon>[0]): SVGSVGElement {
  const { container } = render(<Icon {...props} />)
  const svg = container.querySelector('svg')
  if (!svg) throw new Error('no svg rendered')
  return svg
}

describe('Icon facade fill handling', () => {
  it('renders outlined by default (fill="none")', () => {
    const svg = svgFor({ name: 'at' })
    // The bug: this attribute was absent, so the browser used fill=black.
    expect(svg.getAttribute('fill')).toBe('none')
  })

  it('keeps fill="none" for every glyph the composer toolbar uses', () => {
    // The three that visibly broke, plus the send/stop pair.
    const names = ['at', 'warning', 'circleCheck', 'pencilEdit', 'add', 'send'] as const
    for (const name of names) {
      const svg = svgFor({ name })
      expect(svg.getAttribute('fill'), `${name} must be outlined`).toBe('none')
    }
  })

  it('fills with currentColor only when `filled` is requested', () => {
    const outlined = svgFor({ name: 'stop' })
    expect(outlined.getAttribute('fill')).toBe('none')

    const solid = svgFor({ name: 'stop', filled: true })
    expect(solid.getAttribute('fill')).toBe('currentColor')
  })

  it('still strokes with currentColor regardless of fill', () => {
    // `fill` and `stroke` are independent: an outlined icon must keep its
    // stroke, otherwise "fixing" the fill would leave nothing visible.
    const svg = svgFor({ name: 'at' })
    expect(svg.getAttribute('stroke')).toBe('currentColor')
  })
})
