import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  xlsx: {
    read: vi.fn(),
    utils: {
      decode_range: vi.fn(),
    },
  },
  LuckyExcel: {
    transformExcelToUniver: vi.fn((_file: File, onSuccess: (data: unknown) => void) =>
      onSuccess({ id: 'xlsx-book' })
    ),
  },
  createReadOnlyUniverViewer: vi.fn(),
}))

vi.mock('xlsx', () => ({ default: mocks.xlsx }))
vi.mock('@mertdeveci55/univer-import-export', () => ({ default: mocks.LuckyExcel }))
vi.mock('../../shared/univer-viewer', () => ({
  createReadOnlyUniverViewer: mocks.createReadOnlyUniverViewer,
}))

import { XlsxPreview } from '../Preview'

const blob = () => new Blob([new Uint8Array([1, 2, 3])])

describe('XlsxPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.xlsx.read.mockReturnValue({
      SheetNames: ['Sheet1'],
      Sheets: { Sheet1: { '!ref': 'A1:B2' } },
    })
    mocks.xlsx.utils.decode_range.mockReturnValue({
      s: { r: 0, c: 0 },
      e: { r: 1, c: 1 },
    })
  })

  it('creates a read-only viewer through the shared helper', async () => {
    const dispose = vi.fn()
    mocks.createReadOnlyUniverViewer.mockResolvedValue({ dispose })
    const { container, unmount } = render(
      <XlsxPreview blob={blob()} fileName="sheet.xlsx" fileSize={2048} />
    )

    await waitFor(() => expect(mocks.createReadOnlyUniverViewer).toHaveBeenCalledTimes(1))
    const [containerId, data] = mocks.createReadOnlyUniverViewer.mock.calls[0] as [
      string,
      { id: string },
    ]
    expect(containerId).toMatch(/^xlsx-univer-/)
    expect(data).toEqual({ id: 'xlsx-book' })
    expect(container.querySelector(`[id="${containerId}"]`)).not.toBeNull()

    unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps the degraded state above the render row limit', async () => {
    mocks.xlsx.utils.decode_range.mockReturnValue({
      s: { r: 0, c: 0 },
      e: { r: 30001, c: 0 },
    })
    render(<XlsxPreview blob={blob()} fileName="sheet.xlsx" fileSize={2048} />)

    expect(await screen.findByText(/数据量过大/)).toBeTruthy()
    expect(mocks.createReadOnlyUniverViewer).not.toHaveBeenCalled()
  })
})
