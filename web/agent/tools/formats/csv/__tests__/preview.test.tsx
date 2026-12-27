import { render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  xlsx: {
    read: vi.fn(),
    utils: {
      sheet_to_json: vi.fn(),
      decode_range: vi.fn(),
    },
  },
  createReadOnlyUniverViewer: vi.fn(),
}))

vi.mock('xlsx', () => ({ default: mocks.xlsx }))
vi.mock('../../shared/univer-viewer', () => ({
  createReadOnlyUniverViewer: mocks.createReadOnlyUniverViewer,
}))

import { CsvPreview } from '../Preview'

const blob = () => new Blob(['name,age\nAda,36\n'], { type: 'text/csv' })

describe('CsvPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.xlsx.read.mockReturnValue({
      SheetNames: ['Sheet1'],
      Sheets: { Sheet1: { '!ref': 'A1:B2' } },
    })
    mocks.xlsx.utils.sheet_to_json.mockReturnValue([
      ['name', 'age'],
      ['Ada', '36'],
    ])
    mocks.xlsx.utils.decode_range.mockReturnValue({
      s: { r: 0, c: 0 },
      e: { r: 1, c: 1 },
    })
  })

  it('creates a read-only viewer through the shared helper', async () => {
    const dispose = vi.fn()
    mocks.createReadOnlyUniverViewer.mockResolvedValue({ dispose })
    const { container, unmount } = render(
      <CsvPreview blob={blob()} fileName="people.csv" fileSize={1234} />
    )

    await waitFor(() => expect(mocks.createReadOnlyUniverViewer).toHaveBeenCalledTimes(1))
    const [containerId, data] = mocks.createReadOnlyUniverViewer.mock.calls[0] as [
      string,
      { sheets: Record<string, { name: string }> },
    ]
    expect(containerId).toMatch(/^csv-univer-/)
    expect(data.sheets['csv-sheet'].name).toBe('people')
    expect(container.querySelector(`[id="${containerId}"]`)).not.toBeNull()

    unmount()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('keeps the HTML table fallback when SheetJS parsing fails', async () => {
    mocks.xlsx.read.mockImplementation(() => {
      throw new Error('bad csv')
    })
    render(<CsvPreview blob={blob()} fileName="people.csv" fileSize={1234} />)

    expect(await screen.findByText('Ada')).toBeTruthy()
    expect(screen.getByText('name')).toBeTruthy()
    expect(screen.getByText('(simplified view)')).toBeTruthy()
    expect(mocks.createReadOnlyUniverViewer).not.toHaveBeenCalled()
  })

  it('keeps the degraded state above the render row limit', async () => {
    mocks.xlsx.utils.decode_range.mockReturnValue({
      s: { r: 0, c: 0 },
      e: { r: 30001, c: 0 },
    })
    render(<CsvPreview blob={blob()} fileName="people.csv" fileSize={1234} />)

    expect(await screen.findByText(/数据量过大/)).toBeTruthy()
    expect(mocks.createReadOnlyUniverViewer).not.toHaveBeenCalled()
  })
})
