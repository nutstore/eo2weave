import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 豆瓣 suggested-question starters.
 *
 * The event name and the `question_number` property are spelled out rather
 * than imported: a rename is a silent data break in DataFinder, so the test
 * should fail loudly if someone changes them.
 *
 * The gating contract is the part most likely to regress silently: the block
 * must render for 豆瓣 ONLY, and the buttons must be inert while the credit
 * gate is on. A regression there either leaks the movie copy onto every site
 * or lets a zero-credit user into a request that will fail.
 */

const mocks = vi.hoisted(() => ({
  track: vi.fn(),
  mode: true,
  hostname: 'movie.douban.com' as string | null,
}))

vi.mock('@/lib/analytics', () => ({ track: mocks.track }))
vi.mock('@/agent/workspace-assistant-context', () => ({
  isSidePanelMode: () => mocks.mode,
  getSidePanelHostname: () => mocks.hostname,
}))
// Passthrough translator: assert on keys, so the test does not depend on the
// copy in any particular locale.
vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

const { DoubanPromptStarters } = await import('../DoubanPromptStarters')
const { isDoubanSidePanel } = await import('../douban-side-panel')

const QUESTIONS = [
  'conversation.empty.doubanStarters.q1',
  'conversation.empty.doubanStarters.q2',
  'conversation.empty.doubanStarters.q3',
]

beforeEach(() => {
  mocks.track.mockClear()
  mocks.mode = true
  mocks.hostname = 'movie.douban.com'
})

afterEach(() => {
  cleanup()
})

describe('isDoubanSidePanel', () => {
  it('matches the movie subdomain', () => {
    mocks.hostname = 'movie.douban.com'
    expect(isDoubanSidePanel()).toBe(true)
  })

  it('matches the bare apex and other subdomains', () => {
    mocks.hostname = 'douban.com'
    expect(isDoubanSidePanel()).toBe(true)
    mocks.hostname = 'www.douban.com'
    expect(isDoubanSidePanel()).toBe(true)
  })

  it('does not match a lookalike domain', () => {
    mocks.hostname = 'notdouban.com'
    expect(isDoubanSidePanel()).toBe(false)
    mocks.hostname = 'douban.com.evil.test'
    expect(isDoubanSidePanel()).toBe(false)
  })

  it('is false outside side-panel mode even on a douban hostname', () => {
    mocks.mode = false
    mocks.hostname = 'movie.douban.com'
    expect(isDoubanSidePanel()).toBe(false)
  })

  it('is false when the binding has no hostname', () => {
    mocks.hostname = null
    expect(isDoubanSidePanel()).toBe(false)
  })
})

describe('DoubanPromptStarters', () => {
  it('renders nothing outside the side panel', () => {
    mocks.mode = false
    const { container } = render(<DoubanPromptStarters gated={false} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders nothing on a non-douban site', () => {
    mocks.hostname = 'www.xiaohongshu.com'
    const { container } = render(<DoubanPromptStarters gated={false} />)
    expect(container).toBeEmptyDOMElement()
  })

  it('renders the label and all three questions on douban', () => {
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
    expect(mocks.track).toHaveBeenCalledWith('eo2weave_suggested_question_btn', { question_number: 2 })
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
