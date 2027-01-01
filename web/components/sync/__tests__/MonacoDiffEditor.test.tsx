import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import MonacoDiffEditor from '../MonacoDiffEditor'

const diffEditorMock = vi.fn()
const loaderConfigMock = vi.fn()

vi.mock('@monaco-editor/react', () => ({
  DiffEditor: (props: { theme: string }) => {
    diffEditorMock(props)
    return <div data-testid="mock-diff-editor">{props.theme}</div>
  },
  loader: {
    config: (...args: unknown[]) => loaderConfigMock(...args),
  },
}))

vi.mock('monaco-editor', () => ({}))

describe('MonacoDiffEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    document.documentElement.classList.remove('dark')
  })

  it('updates theme when dark mode class changes', async () => {
    render(<MonacoDiffEditor original="a" modified="b" path="src/a.ts" />)

    expect(screen.getByTestId('mock-diff-editor').textContent).toBe('vs')

    document.documentElement.classList.add('dark')
    document.documentElement.setAttribute('data-theme-switch', '1')

    expect(await screen.findByText('vs-dark')).toBeDefined()
  })

  it('derives the editor language from the shared mapping for extensions beyond the old local subset', () => {
    render(<MonacoDiffEditor original="a" modified="b" path="app.rb" />)

    const calls = diffEditorMock.mock.calls as Array<[{ path: string; language: string }]>
    const last = calls[calls.length - 1][0]
    expect(last.language).toBe('ruby')
  })

  it('highlights conventional bare Dockerfile basenames', () => {
    render(<MonacoDiffEditor original="a" modified="b" path="docker/Dockerfile" />)

    const calls = diffEditorMock.mock.calls as Array<[{ path: string; language: string }]>
    const last = calls[calls.length - 1][0]
    expect(last.language).toBe('dockerfile')
  })
})
