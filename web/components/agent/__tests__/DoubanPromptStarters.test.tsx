import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 豆瓣 prompt starters.
 *
 * Two separate contracts, tested separately:
 *   - `isDoubanUrl` decides WHICH page counts as 豆瓣. It judges the page the
 *     panel is currently following, so the URL is the input — not a hostname
 *     captured at launch.
 *   - The component is presentational: it renders whatever the caller decided,
 *     and reports clicks. The event name and `question_number` are spelled out
 *     rather than imported, because a rename is a silent data break in
 *     DataFinder.
 */

const mocks = vi.hoisted(() => ({ track: vi.fn() }))

vi.mock('@/lib/analytics', () => ({ track: mocks.track }))
// Passthrough translator: assert on keys, so the test does not depend on the
// copy in any particular locale.
vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

const { DoubanPromptStarters } = await import('../DoubanPromptStarters')
const { isDoubanUrl } = await import('../douban-url')

const QUESTIONS = [
  'conversation.empty.doubanStarters.q1',
  'conversation.empty.doubanStarters.q2',
  'conversation.empty.doubanStarters.q3',
]

beforeEach(() => {
  mocks.track.mockClear()
})

afterEach(() => {
  cleanup()
})

describe('isDoubanUrl', () => {
  it('matches the movie subdomain', () => {
    expect(isDoubanUrl('https://movie.douban.com/')).toBe(true)
    expect(isDoubanUrl('https://movie.douban.com/subject/123/?from=showing')).toBe(true)
  })

  it('matches the bare apex and other subdomains', () => {
    expect(isDoubanUrl('https://douban.com/')).toBe(true)
    expect(isDoubanUrl('https://www.douban.com/group/')).toBe(true)
  })

  it('does not match a lookalike domain', () => {
    expect(isDoubanUrl('https://notdouban.com/')).toBe(false)
    expect(isDoubanUrl('https://douban.com.evil.test/')).toBe(false)
    expect(isDoubanUrl('https://douban.company/')).toBe(false)
  })

  it('does not match other sites', () => {
    expect(isDoubanUrl('https://www.xiaohongshu.com/explore')).toBe(false)
    expect(isDoubanUrl('https://workspace.jianguoyun.com/')).toBe(false)
  })

  it('is false for empty or unparseable input', () => {
    expect(isDoubanUrl(null)).toBe(false)
    expect(isDoubanUrl(undefined)).toBe(false)
    expect(isDoubanUrl('')).toBe(false)
    expect(isDoubanUrl('not a url')).toBe(false)
  })
})

describe('DoubanPromptStarters', () => {
  it('renders the label and all three questions', () => {
    render(<DoubanPromptStarters gated={false} />)
    expect(screen.getByText('conversation.empty.doubanStarters.label')).toBeInTheDocument()
    for (const key of QUESTIONS) {
      expect(screen.getByRole('button', { name: key })).toBeEnabled()
    }
  })

  it('disables every question while the credit gate is on', () => {
    render(<DoubanPromptStarters gated />)
    for (const key of QUESTIONS) {
      expect(screen.getByRole('button', { name: key })).toBeDisabled()
    }
  })

  it('reports the 1-based question number and hands the question to onPick', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(<DoubanPromptStarters gated={false} onPick={onPick} />)

    await user.click(screen.getByRole('button', { name: QUESTIONS[1] }))

    expect(mocks.track).toHaveBeenCalledTimes(1)
    expect(mocks.track).toHaveBeenCalledWith('eo2weave_suggested_question_btn', {
      question_number: 2,
    })
    expect(onPick).toHaveBeenCalledWith(QUESTIONS[1])
  })

  it('reports nothing when gated', async () => {
    const user = userEvent.setup()
    const onPick = vi.fn()
    render(<DoubanPromptStarters gated onPick={onPick} />)

    await user.click(screen.getByRole('button', { name: QUESTIONS[0] }))

    expect(mocks.track).not.toHaveBeenCalled()
    expect(onPick).not.toHaveBeenCalled()
  })
})
