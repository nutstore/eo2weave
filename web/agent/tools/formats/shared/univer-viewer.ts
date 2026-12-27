/**
 * Shared bootstrap for the read-only Univer spreadsheet viewer used by the
 * CSV and XLSX file previews.
 */

/**
 * Create a read-only Univer viewer in `containerId`, load `univerData`, and
 * return the Univer API instance so the caller can keep and dispose it.
 */
export async function createReadOnlyUniverViewer(containerId: string, univerData: unknown) {
  const { createUniver, LocaleType, mergeLocales } = await import('@univerjs/presets')
  const { default: sheetsCoreZhCN } = await import('@univerjs/preset-sheets-core/locales/zh-CN')
  const { default: sheetsDrawingZhCN } =
    await import('@univerjs/preset-sheets-drawing/locales/zh-CN')
  const { UniverSheetsCorePreset } = await import('@univerjs/preset-sheets-core')
  const { UniverSheetsDrawingPreset } = await import('@univerjs/preset-sheets-drawing')

  const { univerAPI } = createUniver({
    locale: LocaleType.ZH_CN,
    locales: {
      [LocaleType.ZH_CN]: mergeLocales(sheetsCoreZhCN, sheetsDrawingZhCN),
    },
    presets: [
      UniverSheetsCorePreset({
        container: containerId,
        toolbar: false,
        contextMenu: false,
        formulaBar: false,
      }),
      UniverSheetsDrawingPreset(),
    ],
  })

  // Register the read-only handler BEFORE loading the workbook, so a
  // synchronously-emitted Rendered event cannot be missed.
  univerAPI.addEvent(univerAPI.Event.LifeCycleChanged, ({ stage }: any) => {
    if (stage === univerAPI.Enum.LifecycleStages.Rendered) {
      const fWorkbook = univerAPI.getActiveWorkbook()
      if (fWorkbook) {
        fWorkbook.disableSelection()
        const permission = fWorkbook.getWorkbookPermission?.()
        permission?.setReadOnly?.()
        permission?.setPermissionDialogVisible?.(false)
      }
    }
  })

  univerAPI.createWorkbook(univerData as any)

  return univerAPI
}
