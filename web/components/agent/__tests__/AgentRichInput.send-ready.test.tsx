/**
 * Composer send-button ready state.
 *
 * The prototype's send button is a muted grey square until there is something
 * to send, then flips to the brand green. That two-state affordance is the
 * clearest "you can send now" signal in the composer, so it is pinned here as
 * a contract: `data-ready` drives the colour, and it must track
 * `isSendDisabled` exactly — including the case where only staged attachments
 * exist (empty text but sendable payload).
 */
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AgentRichInput } from '../AgentRichInput'

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

vi.mock('@/i18n/store', () => ({
  useI18nStore: (selector: (state: { locale: string }) => unknown) =>
    selector({ locale: 'en-US' }),
}))

vi.mock('@creatorweave/ui', () => ({
  TooltipProvider: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  Tooltip: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  TooltipTrigger: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
  TooltipContent: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}))

function renderComposer(isSendDisabled: boolean) {
  return render(
    <AgentRichInput
      placeholder="placeholder"
      agents={[]}
      activeAgentId="default"
      allAgents={[]}
      onSetActiveAgent={vi.fn(async () => undefined)}
      onCreateAgent={vi.fn(async () => null)}
      onDeleteAgent={vi.fn(async () => true)}
      onChange={vi.fn()}
      onSubmit={vi.fn()}
      sendState={{
        isProcessing: false,
        isSendDisabled,
        onSend: vi.fn(),
        onCancel: vi.fn(),
        sendTitle: 'conversation.buttons.send',
        cancelTitle: 'conversation.buttons.stop',
      }}
    />,
  )
}

describe('composer send button ready state', () => {
  it('is muted when there is nothing to send', () => {
    renderComposer(true)
    const send = screen.getByRole('button', { name: 'conversation.buttons.send' })

    expect(send.getAttribute('data-ready')).toBe('false')
    expect(send.hasAttribute('disabled')).toBe(true)
  })

  it('turns ready (brand colour) when a payload exists', () => {
    renderComposer(false)
    const send = screen.getByRole('button', { name: 'conversation.buttons.send' })

    expect(send.getAttribute('data-ready')).toBe('true')
    expect(send.hasAttribute('disabled')).toBe(false)
  })
})
