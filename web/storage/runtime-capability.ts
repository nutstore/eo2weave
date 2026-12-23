export interface RuntimeCapability {
  canPickDirectory: boolean
  canUseOPFS: boolean
  /** Site isolation (crossOriginIsolated) — required by the SQLite OPFS VFS. */
  canUseSiteIsolation: boolean
  canRunApp: boolean
}

export function getRuntimeCapability(): RuntimeCapability {
  const canPickDirectory =
    typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function'
  const canUseOPFS =
    typeof navigator !== 'undefined' && typeof navigator.storage?.getDirectory === 'function'
  // The SQLite OPFS VFS needs SharedArrayBuffer/Atomics, which browsers only
  // expose to cross-origin-isolated pages (COOP + COEP response headers).
  // Some shell browsers (e.g. VivoBrowser) strip those headers, so OPFS
  // alone does not mean the storage stack can actually start (issue: Wang
  // Ying's VivoBrowser showed the raw OPFS_NOT_AVAILABLE worker error).
  const canUseSiteIsolation =
    typeof self !== 'undefined' && self.crossOriginIsolated === true

  return {
    canPickDirectory,
    canUseOPFS,
    canUseSiteIsolation,
    canRunApp: (canPickDirectory || canUseOPFS) && canUseSiteIsolation,
  }
}
