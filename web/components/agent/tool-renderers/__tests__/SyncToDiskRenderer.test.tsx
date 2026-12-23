import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

// The renderer asks the overlay repository whether the snapshot still exists
// before showing its id. Mock it so these tests stay synchronous and can also
// pin the pruned-snapshot case.
const { snapshotExistsMock } = vi.hoisted(() => ({ snapshotExistsMock: vi.fn() }))
vi.mock('@/sqlite/repositories/fs-overlay.repository', () => ({
  getFSOverlayRepository: () => ({ snapshotExists: snapshotExistsMock }),
}))

import '../SyncToDiskRenderer'
import { getRenderer } from '../registry'
import type { ToolRenderCtx } from '../types'

/**
 * The flush result is the only record of what reached the real disk, so the
 * card must classify every path the backend reports — including the ones that
 * did NOT go through. A card that silently drops conflicts or unauthorized
 * deletions would tell a user their work is saved when it is not.
 */

function makeCtx(overrides?: Partial<ToolRenderCtx>): ToolRenderCtx {
  return {
    toolName: 'sync-to-disk',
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

function okEnvelope(data: Record<string, unknown>) {
  return { ok: true, tool: 'sync-to-disk', version: 2, data }
}

describe('SyncToDiskRenderer', () => {
  const renderer = getRenderer('sync-to-disk')

  beforeEach(() => {
    snapshotExistsMock.mockReset()
    snapshotExistsMock.mockResolvedValue(true)
  })

  it('is registered, so the generic JSON fallback never renders this tool', () => {
    expect(renderer).toBeDefined()
  })

  it('lists the files that actually reached the disk', () => {
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({
            complete: true,
            synced: ['creatorweave/web/scripts/a.mjs'],
            synced_count: 1,
            snapshot_id: 'changeset_1',
          }),
        })}
      />
    )

    // Path is shortened from the left, so assert on the tail.
    expect(screen.getByText(/web\/scripts\/a\.mjs/)).toBeInTheDocument()
    expect(screen.getByText('written')).toBeInTheDocument()
  })

  it('surfaces conflicts and unauthorized deletions instead of hiding them', () => {
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({
            complete: false,
            synced: [],
            skipped_conflicts: ['src/conflict.ts'],
            excluded_deletions: ['src/gone.ts'],
            unsynced: ['src/pending.ts'],
            snapshot_id: 'changeset_2',
          }),
        })}
      />
    )

    expect(screen.getByText(/conflict\.ts/)).toBeInTheDocument()
    expect(screen.getByText('conflict')).toBeInTheDocument()

    expect(screen.getByText(/gone\.ts/)).toBeInTheDocument()
    expect(screen.getByText('not authorized')).toBeInTheDocument()

    expect(screen.getByText(/pending\.ts/)).toBeInTheDocument()
    expect(screen.getByText('pending')).toBeInTheDocument()
  })

  it('classifies an authorized deletion as written, not as a conflict', () => {
    const Detail = renderer!.Detail
    const { container } = render(
      <Detail
        {...makeCtx({
          result: okEnvelope({
            synced: ['src/removed.ts'],
            applied_deletions: ['src/removed.ts'],
            snapshot_id: 'changeset_3',
          }),
        })}
      />
    )

    // One row, one badge — a path must not appear twice with two statuses.
    const badges = container.querySelectorAll('li span:last-child')
    expect(badges).toHaveLength(1)
    expect(badges[0].textContent).toBe('written')
  })

  it('shows the snapshot id as a reversible handle only when the snapshot exists', async () => {
    const Detail = renderer!.Detail

    const written = render(
      <Detail
        {...makeCtx({
          result: okEnvelope({ synced: ['a.ts'], snapshot_id: 'changeset_written' }),
        })}
      />
    )
    // The id appears only after the existence check resolves.
    await waitFor(() => expect(screen.getByText('changeset_written')).toBeInTheDocument())
    // `snapshot_restore(snapshot_id, reverse: true)` undoes the flush from the
    // captured before-content, so the label is now a real promise.
    expect(screen.getByText('reversible')).toBeInTheDocument()
    written.unmount()

    // A conflict-only flush still gets a snapshot record; the id is shown as a
    // record there too.
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({
            synced: [],
            skipped_conflicts: ['a.ts'],
            snapshot_id: 'changeset_conflict',
          }),
        })}
      />
    )
    await waitFor(() => expect(screen.getByText('changeset_conflict')).toBeInTheDocument())
  })

  it('hides the snapshot id once pruning has removed the snapshot row', async () => {
    // `pruneProjectSnapshots` deletes old changesets; the envelope still carries
    // the id from flush time. Showing it would point at a record that is gone.
    snapshotExistsMock.mockResolvedValue(false)
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({ synced: ['a.ts'], snapshot_id: 'changeset_pruned' }),
        })}
      />
    )
    await waitFor(() => expect(snapshotExistsMock).toHaveBeenCalledWith('changeset_pruned'))
    expect(screen.queryByText('changeset_pruned')).toBeNull()
    // The file list is still the point of the card — only the id disappears.
    expect(screen.getByText(/a\.ts/)).toBeInTheDocument()
  })

  it('classifies failed paths as failed rather than pending', () => {
    // Failed writes stay pending in the backend, so they also show up in
    // `unsynced`. The card must report the true story, not "has not happened yet".
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({
            failed_count: 1,
            failed: ['broken.ts'],
            unsynced: ['broken.ts', 'never-tried.ts'],
            synced: [],
            snapshot_id: 'changeset_failed',
          }),
        })}
      />
    )
    expect(screen.getByText('failed')).toBeInTheDocument()
    expect(screen.getByText('pending')).toBeInTheDocument()
    // One row per path — the failed path must not appear twice.
    expect(screen.getAllByText(/broken\.ts/)).toHaveLength(1)
  })

  it('falls back to an explicit empty state when nothing was synced', () => {
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          result: okEnvelope({ complete: true, synced: [], snapshot_id: 'changeset_empty' }),
        })}
      />
    )
    expect(screen.getByText('No files were written to disk')).toBeInTheDocument()
  })

  it('renders the envelope error message rather than a raw JSON blob', () => {
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          isError: true,
          result: {
            ok: false,
            tool: 'sync-to-disk',
            version: 2,
            error: {
              code: 'no_workspace',
              message: 'No active workspace available for sync-to-disk.',
            },
          },
        })}
      />
    )
    expect(screen.getByText('No active workspace available for sync-to-disk.')).toBeInTheDocument()
  })

  it('summarises the flush in the collapsed header with its own note', () => {
    const Summary = renderer!.Summary
    render(
      <Summary
        {...makeCtx({
          args: { summary: 'fix homepage redirect' },
          result: okEnvelope({ synced: ['a.ts', 'b.ts'], snapshot_id: 'changeset_4' }),
        })}
      />
    )
    expect(screen.getByText('fix homepage redirect')).toBeInTheDocument()
    expect(screen.getByText('2 file(s)')).toBeInTheDocument()
  })

  it('does not repeat the agent note inside the expanded body', () => {
    // The collapsed row already shows the note; rendering it again in Detail
    // made the expanded state read as a duplicate paragraph.
    const Detail = renderer!.Detail
    render(
      <Detail
        {...makeCtx({
          args: { summary: 'fix homepage redirect' },
          result: okEnvelope({ synced: ['a.ts'], snapshot_id: 'changeset_4' }),
        })}
      />
    )
    expect(screen.queryByText('fix homepage redirect')).not.toBeInTheDocument()
    expect(screen.getByText(/a\.ts/)).toBeInTheDocument()
  })
})
