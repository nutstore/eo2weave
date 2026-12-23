import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ComposerAddMenu } from '../ComposerAddMenu'

/**
 * ComposerAddMenu — the composer's single "+" entry point.
 *
 * What matters here is the *wiring*, not the styling: each menu item must call
 * exactly one injected action, and the menu must close after a selection so the
 * popover never lingers over the editor. The actions themselves live in
 * AgentRichInput (it owns the editor refs), so this component is tested purely
 * against its callbacks.
 */

vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
}))

function setup(overrides: Partial<Parameters<typeof ComposerAddMenu>[0]> = {}) {
  const onAttach = vi.fn()
  const onMentionAgent = vi.fn()
  const onMentionFile = vi.fn()
  const onSlashCommand = vi.fn()
  const utils = render(
    <ComposerAddMenu
      onAttach={onAttach}
      onMentionAgent={onMentionAgent}
      onMentionFile={onMentionFile}
      onSlashCommand={onSlashCommand}
      {...overrides}
    />
  )
  return { ...utils, onAttach, onMentionAgent, onMentionFile, onSlashCommand }
}

const openMenu = () => {
  fireEvent.click(screen.getByRole('button', { name: 'conversation.input.addMenu.trigger' }))
}

describe('ComposerAddMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('keeps the menu closed until the trigger is clicked', () => {
    setup()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('opens a menu with all four actions when file search is wired up', () => {
    setup()
    openMenu()

    expect(screen.getByRole('menu')).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'conversation.input.addMenu.attach' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'conversation.input.addMenu.agent' })).toBeTruthy()
    expect(screen.getByRole('menuitem', { name: 'conversation.input.addMenu.file' })).toBeTruthy()
    expect(
      screen.getByRole('menuitem', { name: 'conversation.input.addMenu.command' })
    ).toBeTruthy()
  })

  it('hides the file item when no file search is wired up', () => {
    // The composer passes onMentionFile only when a FileMention extension
    // exists; showing the item otherwise would be a dead entry.
    setup({ onMentionFile: undefined })
    openMenu()

    expect(screen.getByRole('menuitem', { name: 'conversation.input.addMenu.attach' })).toBeTruthy()
    expect(screen.queryByRole('menuitem', { name: 'conversation.input.addMenu.file' })).toBeNull()
  })

  it.each([
    ['conversation.input.addMenu.attach', 'onAttach'],
    ['conversation.input.addMenu.agent', 'onMentionAgent'],
    ['conversation.input.addMenu.file', 'onMentionFile'],
    ['conversation.input.addMenu.command', 'onSlashCommand'],
  ] as const)('fires only %s when that item is selected', (label, action) => {
    const handlers = setup()
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: label }))

    expect(handlers[action]).toHaveBeenCalledTimes(1)
    // Exactly one action per selection — a shared handler wired to two items
    // would silently double-fire (e.g. attaching a file AND inserting '@').
    const others = ['onAttach', 'onMentionAgent', 'onMentionFile', 'onSlashCommand'] as const
    for (const other of others) {
      if (other !== action) expect(handlers[other]).not.toHaveBeenCalled()
    }
  })

  it('closes after a selection so the popover does not linger', () => {
    setup()
    openMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'conversation.input.addMenu.agent' }))

    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes on Escape', () => {
    setup()
    openMenu()
    expect(screen.getByRole('menu')).toBeTruthy()

    fireEvent.keyDown(document, { key: 'Escape' })

    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('does not open while disabled', () => {
    setup({ disabled: true })
    const trigger = screen.getByRole('button', { name: 'conversation.input.addMenu.trigger' })

    expect(trigger.hasAttribute('disabled')).toBe(true)
    fireEvent.click(trigger)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('reports its expanded state on the trigger', () => {
    setup()
    const trigger = screen.getByRole('button', { name: 'conversation.input.addMenu.trigger' })
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    openMenu()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
  })
})
