import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import '../FileEditRenderer'
import { getRenderer } from '../registry'
import type { ToolRenderCtx } from '../types'

function makeCtx(overrides?: Partial<ToolRenderCtx>): ToolRenderCtx {
  return {
    toolName: 'edit',
    args: {},
    rawArgs: '{}',
    rawResult: undefined,
    result: undefined,
    isExecuting: false,
    isStreaming: false,
    isError: false,
    ...overrides,
  } as unknown as ToolRenderCtx
}

const multiEditArgs = {
  path: 'src/a.ts',
  edits: [
    { old_text: 'const a = 1', new_text: 'const a = 2' },
    { old_text: 'const b = 1', new_text: 'const b = 2' },
  ],
}

const partialApplyResult = {
  ok: true,
  data: {
    noop: false,
    path: 'src/a.ts',
    action: 'modify',
    totalEdits: 2,
    appliedCount: 1,
    noopCount: 0,
    failedEdits: [
      { editIndex: 1, code: 'old_text_not_found', reason: 'old_text not found' },
    ],
    status: 'pending',
  },
}

describe('FileEditRenderer (partial apply)', () => {
  it('renders a skipped badge for failed edit indices and dimmed diff', () => {
    const renderer = getRenderer('edit')
    expect(renderer).toBeDefined()
    const Detail = renderer!.Detail

    const { container } = render(
      <Detail {...makeCtx({ args: multiEditArgs, result: partialApplyResult })} />
    )

    // Skipped badge appears for the failed entry (and its banner label)
    expect(screen.getAllByText(/skipped/i).length).toBeGreaterThan(0)
    expect(screen.getByText('Edit 2 skipped')).toBeInTheDocument()

    // Skipped entry's diff container is dimmed
    const dimmed = container.querySelectorAll('[class*="opacity-60"]')
    expect(dimmed.length).toBe(1)

    // The applied entry keeps its +N/-N counts (not replaced by a badge)
    expect(screen.getByText('Edit 1 of 2')).toBeInTheDocument()
    expect(container.textContent).toContain('+1')
  })

  it('renders no badge and no dimming when nothing failed', () => {
    const renderer = getRenderer('edit')
    const Detail = renderer!.Detail

    const { container } = render(
      <Detail
        {...makeCtx({
          args: multiEditArgs,
          result: { ok: true, data: { appliedCount: 2, totalEdits: 2, status: 'pending' } },
        })}
      />
    )

    expect(screen.queryByText(/skipped/i)).not.toBeInTheDocument()
    expect(container.querySelectorAll('[class*="opacity-60"]').length).toBe(0)
  })
})
