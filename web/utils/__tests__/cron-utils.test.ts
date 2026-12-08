import { describe, expect, it } from 'vitest'
import { getNextRunTime, parseCron } from '@/utils/cron-utils'

describe('cron expression validation', () => {
  it.each(['*/5/2 * * * * *', '*/5/2 * * * *', '1-10/2/3 * * * *'])('rejects malformed steps in %s', (expression) => {
    expect(parseCron(expression).ok).toBe(false)
    expect(getNextRunTime(expression, new Date(2026, 0, 1).getTime())).toBeNull()
  })

  it('keeps valid lists and stepped ranges working', () => {
    expect(parseCron('1,3,5 * * * *').ok).toBe(true)
    expect(parseCron('1-10/2 * * * *').ok).toBe(true)
    expect(getNextRunTime('*/15 * * * *', new Date(2026, 0, 1).getTime()))
      .toBe(new Date(2026, 0, 1, 0, 15).getTime())
  })

  it('validates seconds in six-field expressions while keeping minute precision', () => {
    expect(parseCron('0 * * * * *')).toMatchObject({
      ok: true,
      expression: '* * * * *',
    })
    expect(parseCron('60 * * * * *')).toMatchObject({
      ok: false,
      error: expect.stringContaining('second'),
    })
    expect(parseCron('*/5 * * * * *').ok).toBe(true)
  })

  it('only recognizes own special-expression names', () => {
    expect(parseCron('constructor').ok).toBe(false)
    expect(parseCron('toString').ok).toBe(false)
    expect(parseCron('@daily').ok).toBe(true)
    expect(parseCron('@hourly').ok).toBe(true)
  })
})
