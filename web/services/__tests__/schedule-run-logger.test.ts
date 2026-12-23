import { describe, it, expect } from 'vitest'
import { buildRunLogText, truncateForLog } from '../schedule-run-logger'
import type { RunLog, ToolCallEntry, LLMCallEntry } from '../schedule-run-logger'
import type { Schedule } from '@/services/schedule-storage'

function makeSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 'sched-1',
    name: 'Nightly Report',
    ...(overrides as object),
  } as Schedule
}

function makeLog(overrides: Partial<RunLog> = {}): RunLog {
  // local-time constructor so formatDate's local-time output is TZ-independent
  const startedAt = new Date(2026, 11, 14, 3, 0, 0).getTime()
  return {
    schedule: makeSchedule(),
    startedAt,
    endedAt: startedAt + 61_000,
    status: 'SUCCESS',
    toolCalls: [],
    llmCalls: [],
    ...overrides,
  }
}

function toolCall(overrides: Partial<ToolCallEntry> = {}): ToolCallEntry {
  return {
    index: 1,
    tool: 'web_search',
    args: { query: 'hello' },
    duration: 320,
    response: 'ok',
    ...overrides,
  }
}

function llmCall(overrides: Partial<LLMCallEntry> = {}): LLMCallEntry {
  return {
    index: 1,
    duration: 1500,
    response: 'answer',
    ...overrides,
  }
}

describe('buildRunLogText', () => {
  it('includes header lines: schedule id/name, status, formatted dates and duration', () => {
    const text = buildRunLogText(makeLog())
    expect(text).toContain('=== Schedule Run Log ===')
    expect(text).toContain('Schedule: sched-1 (Nightly Report)')
    expect(text).toContain('Status:   SUCCESS')
    expect(text).toContain('Started:  2026-12-14 03:00:00')
    expect(text).toContain('Ended:    2026-12-14 03:01:01')
    expect(text).toContain('Duration: 1m 1s')
    expect(text.trimEnd().endsWith('=== END ===')).toBe(true)
  })

  it('formats sub-second durations in ms', () => {
    const log = makeLog({ startedAt: 0, endedAt: 750 })
    expect(buildRunLogText(log)).toContain('Duration: 750ms')
  })

  it('formats durations under a minute in seconds with one decimal', () => {
    const log = makeLog({ startedAt: 0, endedAt: 12_340 })
    expect(buildRunLogText(log)).toContain('Duration: 12.3s')
  })

  it('omits the Error line when log.error is absent', () => {
    const text = buildRunLogText(makeLog({ status: 'SUCCESS' }))
    expect(text).not.toMatch(/^Error:/m)
  })

  it('renders the Error line when log.error is set', () => {
    const text = buildRunLogText(makeLog({ status: 'FAILED', error: 'boom' }))
    expect(text).toContain('Error:    boom')
  })

  it('renders tool call sections with indented multi-line JSON args and responses', () => {
    const log = makeLog({
      toolCalls: [
        toolCall({
          index: 2,
          tool: 'write_file',
          args: { path: 'a.md', content: 'l1\nl2' },
          duration: 45,
          response: 'line1\nline2',
        }),
      ],
    })
    const text = buildRunLogText(log)
    expect(text).toContain('--- tool_call #2 ---')
    expect(text).toContain('tool:     write_file')
    expect(text).toContain('duration: 45ms')
    // multi-line JSON args are indented
    expect(text).toContain('  "path": "a.md"')
    // JSON.stringify escapes the newline inside the string value
    expect(text).toContain('  "content": "l1\\nl2"')
    // multi-line responses are indented line-by-line
    expect(text).toContain('  line1')
    expect(text).toContain('  line2')
    expect(text).not.toContain('error:    ')
  })

  it('renders tool call error line when tc.error is set', () => {
    const log = makeLog({ toolCalls: [toolCall({ error: 'timeout' })] })
    const text = buildRunLogText(log)
    expect(text).toContain('error:    timeout')
  })

  it('renders llm call sections', () => {
    const log = makeLog({
      llmCalls: [llmCall({ index: 3, duration: 4200, response: 'deep\nanswer' })],
    })
    const text = buildRunLogText(log)
    expect(text).toContain('--- llm_call #3 ---')
    expect(text).toContain('duration: 4200ms')
    expect(text).toContain('  deep')
    expect(text).toContain('  answer')
  })

  it('renders llm call error line and omits response-free sections for empty lists', () => {
    const log = makeLog({ llmCalls: [llmCall({ error: 'rate limited' })] })
    const text = buildRunLogText(log)
    expect(text).toContain('error:    rate limited')
  })

  it('produces no tool/llm sections when both lists are empty', () => {
    const text = buildRunLogText(makeLog())
    expect(text).not.toContain('--- tool_call')
    expect(text).not.toContain('--- llm_call')
  })
})

describe('truncateForLog', () => {
  it('returns the text unchanged when within maxLen', () => {
    const text = 'a'.repeat(4000)
    expect(truncateForLog(text)).toBe(text)
  })

  it('returns short text unchanged', () => {
    expect(truncateForLog('short', 10)).toBe('short')
  })

  it('truncates over-threshold text to first+last halves with an omission marker', () => {
    const text = 'x'.repeat(1000) + 'MIDDLE' + 'y'.repeat(1000)
    const out = truncateForLog(text, 100)
    expect(out.length).toBeLessThan(text.length)
    expect(out).toContain('x'.repeat(40))
    expect(out).toContain('y'.repeat(40))
    expect(out).toMatch(/\.\.\. \[truncated, \d+ chars omitted\] \.\.\./)
    expect(out).not.toContain('MIDDLE')
  })

  it('uses the default maxLen of 4000', () => {
    const text = 'z'.repeat(4001)
    const out = truncateForLog(text)
    expect(out).not.toBe(text)
    const half = Math.floor((4000 - 20) / 2) // 1990
    expect(out.startsWith('z'.repeat(half))).toBe(true)
    expect(out.endsWith('z'.repeat(half))).toBe(true)
  })

  it('preserves head and tail content of the original text', () => {
    const text = 'HEAD-' + 'a'.repeat(5000) + '-TAIL'
    const out = truncateForLog(text, 200)
    expect(out.startsWith('HEAD-')).toBe(true)
    expect(out.endsWith('-TAIL')).toBe(true)
  })
})
