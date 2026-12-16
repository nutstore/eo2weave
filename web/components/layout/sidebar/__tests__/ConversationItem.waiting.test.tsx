import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

vi.mock('next/link', () => ({
  default: ({ children, ...rest }: { children: React.ReactNode }) => <a {...rest}>{children}</a>,
}))

import { ConversationItem } from '../ConversationItem'

const noop = () => {}

function renderRow(overrides: Partial<Parameters<typeof ConversationItem>[0]> = {}) {
  return render(
    <ConversationItem
      id="conv-a"
      title="智能体模式自切换"
      href="/workspace/conv-a"
      isRunning={false}
      isWaitingForAnswer={false}
      isActive={false}
      pendingReviewCount={0}
      isEditing={false}
      isArchived={false}
      isPinned={false}
      hasSchedule={false}
      onSelect={noop}
      onStartRename={noop}
      onDeleteClick={noop}
      onTogglePin={noop}
      onExport={noop}
      onCopyId={noop}
      onArchive={noop}
      onDelete={noop}
      onGenerateTitle={noop}
      editingTitle=""
      onEditingTitleChange={noop}
      onConfirmRename={noop}
      onCancelRename={noop}
      onRenameBlur={noop}
      composing={false}
      onComposingChange={noop}
      renameInputRef={{ current: null }}
      workspaceLabel="Chat: 智能体模式自切换"
      t={(key: string) => key}
      {...overrides}
    />
  )
}

/**
 * The waiting marker REPLACES the running dot. Both flags can be true at once in
 * the data (a pending question is asked while the tool is still in flight), and
 * a pulsing dot next to it would claim progress that is not happening.
 */
describe('ConversationItem — waiting for answer', () => {
  it('keeps the rename input outside the navigation link', () => {
    const onSelect = vi.fn()
    renderRow({ isEditing: true, editingTitle: 'New title', onSelect })

    const input = screen.getByRole('textbox')
    const link = screen.getByRole('link', { hidden: true })
    expect(link.contains(input)).toBe(false)
    fireEvent.click(input)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('shows the waiting marker instead of the running dot', () => {
    renderRow({ isRunning: true, isWaitingForAnswer: true })

    expect(screen.getByRole('status', { name: 'sidebar.waitingForAnswer' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'sidebar.running' })).toBeNull()
  })

  it('shows the running dot when nothing is waiting', () => {
    renderRow({ isRunning: true })

    expect(screen.getByRole('status', { name: 'sidebar.running' })).toBeInTheDocument()
    expect(screen.queryByRole('status', { name: 'sidebar.waitingForAnswer' })).toBeNull()
  })

  it('shows neither when the conversation is idle', () => {
    renderRow()

    expect(screen.queryByRole('status', { name: 'sidebar.running' })).toBeNull()
    expect(screen.queryByRole('status', { name: 'sidebar.waitingForAnswer' })).toBeNull()
  })

  it('re-renders when only the waiting flag flips', () => {
    // The memo comparator is a hand-written allowlist: a prop missing from it
    // updates silently never. Rendering twice with the same element identity is
    // what the sidebar does (same key, new props).
    const { rerender } = renderRow({ isRunning: true, isWaitingForAnswer: false })
    expect(screen.getByRole('status', { name: 'sidebar.running' })).toBeInTheDocument()

    rerender(
      <ConversationItem
        id="conv-a"
        title="智能体模式自切换"
        href="/workspace/conv-a"
        isRunning={true}
        isWaitingForAnswer={true}
        isActive={false}
        pendingReviewCount={0}
        isEditing={false}
        isArchived={false}
        isPinned={false}
        hasSchedule={false}
        onSelect={noop}
        onStartRename={noop}
        onDeleteClick={noop}
        onTogglePin={noop}
        onExport={noop}
        onCopyId={noop}
        onArchive={noop}
        onDelete={noop}
        onGenerateTitle={noop}
        editingTitle=""
        onEditingTitleChange={noop}
        onConfirmRename={noop}
        onCancelRename={noop}
        onRenameBlur={noop}
        composing={false}
        onComposingChange={noop}
        renameInputRef={{ current: null }}
        workspaceLabel="Chat: 智能体模式自切换"
        t={(key: string) => key}
      />
    )

    expect(screen.getByRole('status', { name: 'sidebar.waitingForAnswer' })).toBeInTheDocument()
  })
})
