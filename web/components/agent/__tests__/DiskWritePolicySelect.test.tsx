import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DiskWritePolicySelect } from '../DiskWritePolicySelect'

vi.mock('@/i18n', () => ({
  useT: () => (key: string, values?: { policy?: string }) => {
    const labels: Record<string, string> = {
      'agent.diskWritePolicy.confirm': 'Confirm each time',
      'agent.diskWritePolicy.direct': 'Write directly',
      'agent.diskWritePolicy.confirmDescription': 'Approve every change before it reaches disk.',
      'agent.diskWritePolicy.directDescription':
        'The agent commits changes without per-call approval.',
      'agent.diskWritePolicy.menuLabel': 'Disk write policy',
      'agent.diskWritePolicy.menuHint': 'Decides when changes reach your disk.',
    }
    return key === 'agent.diskWritePolicy.currentAriaLabel'
      ? `Disk write policy: ${values?.policy}. Click to change.`
      : (labels[key] ?? key)
  },
}))

describe('DiskWritePolicySelect', () => {
  it('uses menu radio semantics and reports the selected policy', () => {
    render(<DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} />)

    fireEvent.click(
      screen.getByRole('button', { name: 'Disk write policy: Confirm each time. Click to change.' })
    )

    expect(screen.getByRole('menu', { name: 'Disk write policy' })).toBeInTheDocument()
    // The popover states what it governs, so the options are not read as a
    // generic mode switch (they only control writes to the real disk).
    expect(screen.getByText('Disk write policy')).toBeVisible()
    expect(screen.getByText('Decides when changes reach your disk.')).toBeVisible()
    expect(screen.getByRole('menuitemradio', { name: /Confirm each time/i })).toHaveAttribute(
      'aria-checked',
      'true'
    )
    expect(screen.getByRole('menuitemradio', { name: /Write directly/i })).toHaveAttribute(
      'aria-checked',
      'false'
    )
  })

  it('changes policy and returns focus to the trigger', () => {
    const onDiskWritePolicyChange = vi.fn()
    render(
      <DiskWritePolicySelect
        diskWritePolicy="confirm"
        onDiskWritePolicyChange={onDiskWritePolicyChange}
      />
    )

    const trigger = screen.getByRole('button', {
      name: 'Disk write policy: Confirm each time. Click to change.',
    })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Write directly/i }))

    expect(onDiskWritePolicyChange).toHaveBeenCalledWith('direct')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('opens ArrowDown at the first item and ArrowUp at the last item', () => {
    render(<DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} />)
    const trigger = screen.getByRole('button', {
      name: 'Disk write policy: Confirm each time. Click to change.',
    })

    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitemradio', { name: /Confirm each time/i })).toHaveFocus()

    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: /Confirm each time/i }), {
      key: 'Escape',
    })
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(screen.getByRole('menuitemradio', { name: /Write directly/i })).toHaveFocus()
  })

  it('closes when Tab leaves the menu without returning focus to the trigger', () => {
    render(<DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} />)
    const trigger = screen.getByRole('button', {
      name: 'Disk write policy: Confirm each time. Click to change.',
    })

    fireEvent.click(trigger)
    const selectedOption = screen.getByRole('menuitemradio', { name: /Confirm each time/i })
    fireEvent.keyDown(selectedOption, { key: 'Tab' })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).not.toHaveFocus()
  })

  it('closes and clears expanded ARIA state when it becomes disabled', () => {
    const { rerender } = render(
      <DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} />
    )
    const trigger = screen.getByRole('button', {
      name: 'Disk write policy: Confirm each time. Click to change.',
    })

    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')

    rerender(
      <DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} disabled />
    )
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).not.toHaveAttribute('aria-controls')

    fireEvent.click(trigger)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('closes on Escape and does not open when initially disabled', () => {
    const { rerender } = render(
      <DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} />
    )
    const trigger = screen.getByRole('button', {
      name: 'Disk write policy: Confirm each time. Click to change.',
    })

    fireEvent.click(trigger)
    fireEvent.keyDown(screen.getByRole('menuitemradio', { name: /Confirm each time/i }), {
      key: 'Escape',
    })

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()

    rerender(
      <DiskWritePolicySelect diskWritePolicy="confirm" onDiskWritePolicyChange={vi.fn()} disabled />
    )
    fireEvent.click(trigger)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})
