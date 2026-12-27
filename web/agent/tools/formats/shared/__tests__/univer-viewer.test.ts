import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const permission = {
    setReadOnly: vi.fn(),
    setPermissionDialogVisible: vi.fn(),
  }
  const workbook = {
    disableSelection: vi.fn(),
    getWorkbookPermission: vi.fn(() => permission),
  }
  const univerAPI = {
    Event: { LifeCycleChanged: 'lifecycle-changed' },
    Enum: { LifecycleStages: { Rendered: 'rendered' } },
    createWorkbook: vi.fn(),
    addEvent: vi.fn(),
    getActiveWorkbook: vi.fn((): typeof workbook | null => workbook),
  }
  return {
    permission,
    workbook,
    univerAPI,
    createUniver: vi.fn(() => ({ univerAPI })),
    mergeLocales: vi.fn((...locales: object[]) => Object.assign({}, ...locales)),
    UniverSheetsCorePreset: vi.fn((options: object) => ({ preset: 'sheets-core', options })),
    UniverSheetsDrawingPreset: vi.fn(() => ({ preset: 'sheets-drawing' })),
  }
})

vi.mock('@univerjs/presets', () => ({
  createUniver: mocks.createUniver,
  LocaleType: { ZH_CN: 'zh-CN' },
  mergeLocales: mocks.mergeLocales,
}))
vi.mock('@univerjs/preset-sheets-core/locales/zh-CN', () => ({ default: { core: true } }))
vi.mock('@univerjs/preset-sheets-drawing/locales/zh-CN', () => ({ default: { drawing: true } }))
vi.mock('@univerjs/preset-sheets-core', () => ({
  UniverSheetsCorePreset: mocks.UniverSheetsCorePreset,
}))
vi.mock('@univerjs/preset-sheets-drawing', () => ({
  UniverSheetsDrawingPreset: mocks.UniverSheetsDrawingPreset,
}))

import { createReadOnlyUniverViewer } from '../univer-viewer'

describe('createReadOnlyUniverViewer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('creates a read-only Univer viewer and loads the workbook data', async () => {
    const workbookData = { id: 'book-1' }
    const api = await createReadOnlyUniverViewer('csv-preview', workbookData)

    expect(api).toBe(mocks.univerAPI)
    expect(mocks.UniverSheetsCorePreset).toHaveBeenCalledWith({
      container: 'csv-preview',
      toolbar: false,
      contextMenu: false,
      formulaBar: false,
    })
    expect(mocks.UniverSheetsDrawingPreset).toHaveBeenCalledTimes(1)
    expect(mocks.createUniver).toHaveBeenCalledWith({
      locale: 'zh-CN',
      locales: { 'zh-CN': { core: true, drawing: true } },
      presets: [
        {
          preset: 'sheets-core',
          options: {
            container: 'csv-preview',
            toolbar: false,
            contextMenu: false,
            formulaBar: false,
          },
        },
        { preset: 'sheets-drawing' },
      ],
    })
    expect(mocks.univerAPI.createWorkbook).toHaveBeenCalledWith(workbookData)
  })

  it('disables selection and editing once the viewer has rendered', async () => {
    await createReadOnlyUniverViewer('xlsx-preview', { id: 'book-2' })
    expect(mocks.univerAPI.addEvent).toHaveBeenCalledWith('lifecycle-changed', expect.any(Function))
    const onLifecycle = mocks.univerAPI.addEvent.mock.calls[0]![1] as (event: {
      stage: string
    }) => void

    onLifecycle({ stage: 'starting' })
    expect(mocks.workbook.disableSelection).not.toHaveBeenCalled()

    onLifecycle({ stage: 'rendered' })
    expect(mocks.workbook.disableSelection).toHaveBeenCalledTimes(1)
    expect(mocks.permission.setReadOnly).toHaveBeenCalledTimes(1)
    expect(mocks.permission.setPermissionDialogVisible).toHaveBeenCalledWith(false)
  })

  it('skips read-only setup when no workbook is active yet', async () => {
    mocks.univerAPI.getActiveWorkbook.mockReturnValueOnce(null)
    await createReadOnlyUniverViewer('xlsx-preview', { id: 'book-3' })
    const onLifecycle = mocks.univerAPI.addEvent.mock.calls[0]![1] as (event: {
      stage: string
    }) => void
    onLifecycle({ stage: 'rendered' })
    expect(mocks.workbook.disableSelection).not.toHaveBeenCalled()
  })

  it('applies read-only mode when the workbook renders while loading', async () => {
    mocks.univerAPI.createWorkbook.mockImplementationOnce(() => {
      const onLifecycle = mocks.univerAPI.addEvent.mock.calls[0]?.[1] as
        | ((event: { stage: string }) => void)
        | undefined
      onLifecycle?.({ stage: 'rendered' })
    })

    await createReadOnlyUniverViewer('xlsx-preview', { id: 'book-sync' })

    expect(mocks.workbook.disableSelection).toHaveBeenCalledTimes(1)
    expect(mocks.permission.setReadOnly).toHaveBeenCalledTimes(1)
    expect(mocks.permission.setPermissionDialogVisible).toHaveBeenCalledWith(false)
  })
})
