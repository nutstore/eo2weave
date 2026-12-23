/** Saved paths and their undo snapshot. The snapshot can also contain unsaved files. */
export interface SyncCommitResult {
  snapshotId: string
  syncedPaths: string[]
}

export function getSyncCommitResult(toolName: string, rawResult?: string): SyncCommitResult | null {
  if (toolName !== 'sync-to-disk' || !rawResult) return null
  try {
    const result = JSON.parse(rawResult)
    const data = result?.data
    const snapshotId = data?.snapshot_id
    const syncedPaths = Array.isArray(data?.synced)
      ? data.synced.filter((path: unknown): path is string => typeof path === 'string')
      : []
    return result?.ok === true &&
      syncedPaths.length > 0 &&
      typeof snapshotId === 'string' &&
      snapshotId
      ? { snapshotId, syncedPaths }
      : null
  } catch {
    return null
  }
}
