/**
 * Sync-to-OPFS Tool - Copy files from native filesystem to OPFS (only if absent).
 *
 * When Pyodide needs to access files that only exist on the native filesystem,
 * this tool copies them into the OPFS files/ directory (mounted at /mnt/ in Pyodide).
 *
 * IMPORTANT: Files already present in OPFS are NEVER overwritten, because the OPFS
 * version may contain agent edits (pending changes) that should not be clobbered
 * by the on-disk version. Only files that do NOT exist in OPFS are synced.
 */

import type { ToolDefinition, ToolExecutor, ToolPromptDoc } from './tool-types'
import type { WorkspaceRuntime } from '@/opfs/workspace/workspace-runtime'
import { toolErrorJson, toolOkJson } from './tool-envelope'

const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10MB per file
const MAX_TOTAL_SIZE = 50 * 1024 * 1024 // 50MB total per call
const MAX_FILES = 50

export const syncToOPFSDefinition: ToolDefinition = {
  type: 'function',
  function: {
    name: 'sync-to-opfs',
    description:
      'Copy files from disk to OPFS (mounted at /mnt/ in Python), but ONLY if they do NOT already exist in OPFS. ' +
      'Files already in OPFS (which may contain agent edits) are skipped to avoid overwriting pending changes. ' +
      'Use this before `run_python` when the script needs workspace files not yet available in OPFS. ' +
      'Accepts glob patterns (e.g., "data/**/*.csv") or explicit file paths. ' +
      'Files are copied silently without loading content into the conversation.',
    parameters: {
      type: 'object',
      properties: {
        paths: {
          type: 'array',
          description:
            'File paths or glob patterns to sync. Examples: ["data/report.csv"], ["src/**/*.py"], ["./config.json"]. ' +
            'Glob patterns are resolved against the workspace root.',
          items: { type: 'string' },
        },
      },
      required: ['paths'],
    },
  },
}

export const syncToOPFSExecutor: ToolExecutor = async (args, context) => {
  const { paths } = args
  if (!Array.isArray(paths) || paths.length === 0) {
    return toolErrorJson(
      'sync-to-opfs',
      'invalid_args',
      'paths must be a non-empty array of file paths or glob patterns'
    )
  }
  const vfsPaths = paths
    .map((p) => String(p ?? '').trim())
    .filter((p) => p.toLowerCase().startsWith('vfs://'))
  if (vfsPaths.length > 0) {
    return toolErrorJson(
      'sync-to-opfs',
      'invalid_args',
      'sync only accepts workspace-relative native filesystem paths; vfs:// paths are already in OPFS and must not be synced',
      {
        hint: 'Use vfs:// paths directly with read/ls, and use /mnt_assets/... in run_python for assets.',
        details: { rejected_paths: vfsPaths },
      }
    )
  }

  const projectId = context.projectId ?? null

  // Resolve workspace runtime and files/ dir
  const runtime = await getWorkspaceRuntime(context.workspaceId)
  if (!runtime) {
    return toolErrorJson('sync-to-opfs', 'no_opfs', 'No active workspace OPFS available')
  }
  const filesDir = await runtime.getFilesDir()

  // Native Host roots have no FileSystemDirectoryHandle. Handle an
  // all-Native-Host request through WorkspaceRuntime's executor-backed APIs
  // before entering the legacy handle-based implementation below.
  const nativeHostResult = await syncNativeHostFilesToOPFS(
    runtime,
    filesDir,
    paths as string[],
    projectId
  )
  if (nativeHostResult) return nativeHostResult

  // Collect all native handles: multi-root aware
  let nativeHandleMap: Map<string, FileSystemDirectoryHandle>

  // Always try to get all handles from runtime (multi-root)
  nativeHandleMap = await runtime.getAllNativeDirectoryHandles(projectId)
  if (nativeHandleMap.size === 0) {
    // Do not fall back to OPFS files/: that directory is the destination cache,
    // not a disk source. Only an explicitly supplied or FS Access handle is valid.
    const fallbackHandle = context.directoryHandle ?? (await runtime.getNativeDirectoryHandle())
    if (!fallbackHandle) {
      return toolErrorJson(
        'sync-to-opfs',
        'no_native_fs',
        'No File System Access root is available. Native Host roots are handled through the executor-backed sync path.'
      )
    }
    nativeHandleMap = new Map([['', fallbackHandle]])
  }

  if (nativeHandleMap.size === 0) {
    return toolErrorJson('sync-to-opfs', 'no_native_fs', 'No native filesystem access available')
  }

  // Build a rootName → rootHandle map and resolve paths per root
  // For multi-root, paths may have root prefix (e.g. "creatorweave/src/App.tsx")
  // We need to strip the root prefix before globbing within the root's handle
  const resolvedByRoot = new Map<
    string,
    { handle: FileSystemDirectoryHandle; patterns: string[] }
  >()

  for (const rawPath of paths as string[]) {
    const normalized = rawPath.replace(/^(\.\/)+/, '')
    // Try to resolve root prefix using runtime.resolvePath
    try {
      const resolved = await runtime.resolvePath(normalized, projectId)
      const rootName = resolved.rootName
      const relativePattern = resolved.relativePath || '**'
      if (!resolvedByRoot.has(rootName)) {
        const handle = nativeHandleMap.get(rootName) ?? null
        if (!handle) continue // root handle not available, skip
        resolvedByRoot.set(rootName, { handle, patterns: [] })
      }
      resolvedByRoot.get(rootName)!.patterns.push(relativePattern)
    } catch {
      // resolvePath failed — try against all roots with the original pattern
      for (const [rootName, handle] of nativeHandleMap) {
        if (!resolvedByRoot.has(rootName)) {
          resolvedByRoot.set(rootName, { handle, patterns: [] })
        }
        resolvedByRoot.get(rootName)!.patterns.push(normalized)
      }
    }
  }

  // Expand globs per root with resolved patterns
  const allResolvedPaths = new Map<string, string[]>() // rootName → filePaths
  let totalResolved = 0

  for (const [rootName, { handle, patterns }] of resolvedByRoot) {
    const resolvedPaths = await resolvePaths(handle, patterns)
    allResolvedPaths.set(rootName, resolvedPaths)
    totalResolved += resolvedPaths.length
  }

  if (totalResolved === 0) {
    // Check whether paths already exist in OPFS
    const alreadyInOPFS = await resolvePaths(filesDir, paths as string[])
    if (alreadyInOPFS.length > 0) {
      return toolOkJson('sync-to-opfs', {
        synced: 0,
        skipped: alreadyInOPFS.length,
        skippedReason: 'Files already exist in OPFS (sync not required)',
      })
    }
    return toolErrorJson(
      'sync-to-opfs',
      'no_files',
      'No files found on native filesystem matching the given paths',
      {
        hint: 'Paths are resolved relative to workspace root.',
        details: { requested_paths: paths },
      }
    )
  }

  // Sync files from each root
  let synced = 0
  let skipped = 0
  let totalBytes = 0
  const errors: string[] = []

  for (const [rootName, nativeHandle] of nativeHandleMap) {
    const resolvedPaths = allResolvedPaths.get(rootName) ?? []

    // For multi-root, prepend rootName to OPFS path so resolvePath() can route correctly
    const opfsPathPrefix = rootName ? `${rootName}/` : ''

    for (const filePath of resolvedPaths) {
      if (synced >= MAX_FILES) {
        errors.push(`Reached max file limit (${MAX_FILES}), stopping`)
        break
      }
      if (totalBytes >= MAX_TOTAL_SIZE) {
        errors.push(`Reached total size limit (${MAX_TOTAL_SIZE / 1024 / 1024}MB), stopping`)
        break
      }

      try {
        // Source: native handle (root's directory)
        // Destination: OPFS files/ with root prefix for correct routing
        const opfsPath = `${opfsPathPrefix}${filePath}`
        const size = await syncSingleFile(nativeHandle, filesDir, filePath, opfsPath)
        if (size >= 0) {
          synced++
          totalBytes += size
        } else {
          skipped++
        }
      } catch (e) {
        errors.push(`${filePath}: ${e instanceof Error ? e.message : String(e)}`)
      }
    }

    if (synced >= MAX_FILES || totalBytes >= MAX_TOTAL_SIZE) break
  }

  // Rebuild filesIndex so workspace-runtime sees the newly synced files
  if (synced > 0) {
    try {
      await runtime.rebuildFilesIndex()
    } catch {
      // Non-critical: the files are on disk but index may be stale until next init
    }
  }

  return toolOkJson('sync-to-opfs', {
    synced,
    skipped,
    skippedReason:
      skipped > 0
        ? 'File already exists in OPFS (preserved to avoid overwriting agent edits)'
        : undefined,
    totalBytes,
    errors: errors.length > 0 ? errors : undefined,
  })
}

/**
 * Sync disk files from a Native Host root into OPFS without overwriting an
 * existing OPFS file. Returns null when the request is not exclusively for
 * Native Host roots, allowing the legacy FS Access path to handle it.
 */
async function syncNativeHostFilesToOPFS(
  runtime: WorkspaceRuntime,
  filesDir: FileSystemDirectoryHandle,
  paths: string[],
  projectId: string | null
) {
  const requests: Array<{ rootName: string; pattern: string }> = []

  for (const rawPath of paths) {
    try {
      const normalized = rawPath.replace(/^(\.\/)+/, '')
      const resolved = await runtime.resolvePath(normalized, projectId)
      if (resolved.backend !== 'native-host' || !resolved.rootId) return null
      requests.push({ rootName: resolved.rootName, pattern: resolved.relativePath || '**' })
    } catch {
      return null
    }
  }

  if (requests.length === 0) return null

  const byRoot = new Map<string, string[]>()
  for (const request of requests) {
    const patterns = byRoot.get(request.rootName) ?? []
    patterns.push(request.pattern)
    byRoot.set(request.rootName, patterns)
  }

  let synced = 0
  let skipped = 0
  let totalBytes = 0
  const errors: string[] = []

  for (const [rootName, patterns] of byRoot) {
    const tree = await runtime.scanDiskTree(rootName, 50, projectId, {
      includeSizes: true,
      maxEntries: 5_000,
      deadlineMs: 25_000,
    })
    if (!tree) {
      errors.push(`${rootName}: Native Host disk root is unavailable`)
      continue
    }

    const files = tree.filter(
      (entry) =>
        entry.type === 'file' && patterns.some((pattern) => matchesSyncPattern(entry.path, pattern))
    )

    for (const entry of files) {
      if (synced >= MAX_FILES) {
        errors.push(`Reached max file limit (${MAX_FILES}), stopping`)
        break
      }
      if (totalBytes >= MAX_TOTAL_SIZE) {
        errors.push(`Reached total size limit (${MAX_TOTAL_SIZE / 1024 / 1024}MB), stopping`)
        break
      }
      if (entry.size > MAX_FILE_SIZE) {
        errors.push(
          `${entry.path}: File too large (${(entry.size / 1024 / 1024).toFixed(1)}MB, max ${MAX_FILE_SIZE / 1024 / 1024}MB)`
        )
        continue
      }

      const workspacePath = rootName ? `${rootName}/${entry.path}` : entry.path
      if (await opfsFileExists(filesDir, workspacePath)) {
        skipped++
        continue
      }

      try {
        // prepareFiles routes native-host reads through DiskExecutor.read().
        // Its public contract expects a workspace path under /mnt/.
        await runtime.prepareFiles([`/mnt/${workspacePath}`])
        synced++
        totalBytes += entry.size
      } catch (error) {
        errors.push(`${workspacePath}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    if (synced >= MAX_FILES || totalBytes >= MAX_TOTAL_SIZE) break
  }

  if (synced > 0) await runtime.rebuildFilesIndex()

  if (synced === 0 && skipped === 0 && errors.length === 0) {
    return toolErrorJson(
      'sync-to-opfs',
      'no_files',
      'No files found on Native Host disk matching the given paths',
      {
        hint: 'Paths are resolved relative to the authorized project root.',
        details: { requested_paths: paths },
      }
    )
  }

  return toolOkJson('sync-to-opfs', {
    synced,
    skipped,
    skippedReason:
      skipped > 0
        ? 'File already exists in OPFS (preserved to avoid overwriting agent edits)'
        : undefined,
    totalBytes,
    errors: errors.length > 0 ? errors : undefined,
  })
}

function matchesSyncPattern(path: string, rawPattern: string): boolean {
  const pattern = rawPattern.replace(/^(\.\/)+/, '').replace(/\/+$/, '')
  if (!pattern || pattern === '**') return true
  if (!pattern.includes('*') && !pattern.includes('?')) {
    return path === pattern || path.startsWith(`${pattern}/`)
  }

  // `**/` must also match zero directories, so `**/*.csv` includes a.csv
  // at the root as well as nested/a.csv.
  const regexSource = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '(?:.*/)?')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
  return new RegExp(`^${regexSource}$`, 'i').test(path)
}

async function opfsFileExists(filesDir: FileSystemDirectoryHandle, path: string): Promise<boolean> {
  try {
    const parts = path.split('/').filter(Boolean)
    let current = filesDir
    for (let i = 0; i < parts.length - 1; i++) {
      current = await current.getDirectoryHandle(parts[i])
    }
    await current.getFileHandle(parts[parts.length - 1])
    return true
  } catch {
    return false
  }
}

/**
 * Resolve glob patterns and explicit paths to actual file paths.
 */
async function resolvePaths(
  rootHandle: FileSystemDirectoryHandle,
  patterns: string[]
): Promise<string[]> {
  const result: string[] = []
  const seen = new Set<string>()

  for (const pattern of patterns) {
    const raw = String(pattern ?? '').trim()
    if (!raw) continue
    // Normalize: remove leading ./
    const normalized = raw.replace(/^(\.\/)+/, '')

    if (normalized.includes('*') || normalized.includes('?')) {
      // Glob pattern - expand
      const matches = await expandGlob(rootHandle, normalized)
      for (const match of matches) {
        if (!seen.has(match)) {
          seen.add(match)
          result.push(match)
        }
      }
    } else {
      // Explicit path - check if it's a file or directory
      if (!seen.has(normalized)) {
        seen.add(normalized)
        const expanded = await expandDirectory(rootHandle, normalized)
        result.push(...expanded)
      }
    }
  }

  return result
}

/**
 * Expand a glob pattern against the native filesystem.
 * Supports * (any segment) and ** (recursive).
 */
async function expandGlob(
  rootHandle: FileSystemDirectoryHandle,
  pattern: string
): Promise<string[]> {
  const results: string[] = []
  const parts = pattern.split('/')

  async function collectAllFiles(
    dirHandle: FileSystemDirectoryHandle,
    currentPath: string
  ): Promise<void> {
    for await (const [name, entry] of dirHandle.entries()) {
      const entryPath = currentPath ? `${currentPath}/${name}` : name
      if (entry.kind === 'file') {
        results.push(entryPath)
      } else if (entry.kind === 'directory') {
        const subDir = await dirHandle.getDirectoryHandle(name)
        await collectAllFiles(subDir, entryPath)
      }
    }
  }

  async function match(
    dirHandle: FileSystemDirectoryHandle,
    partIndex: number,
    currentPath: string
  ): Promise<void> {
    if (partIndex >= parts.length) return

    const part = parts[partIndex]
    const isLast = partIndex === parts.length - 1

    if (part === '**') {
      if (isLast) {
        // Pattern ending with /** should include all descendant files.
        await collectAllFiles(dirHandle, currentPath)
        return
      }
      // Recursive match - match zero or more directories
      // Try matching rest of pattern in current dir
      await match(dirHandle, partIndex + 1, currentPath)
      // Also recurse into subdirectories
      for await (const [name, entry] of dirHandle.entries()) {
        if (entry.kind === 'directory') {
          const subDir = await dirHandle.getDirectoryHandle(name)
          const subPath = currentPath ? `${currentPath}/${name}` : name
          await match(subDir, partIndex, subPath)
        }
      }
    } else if (part.includes('*') || part.includes('?')) {
      // Wildcard segment
      const regex = globToRegex(part)
      for await (const [name, entry] of dirHandle.entries()) {
        if (!regex.test(name)) continue

        const entryPath = currentPath ? `${currentPath}/${name}` : name
        if (isLast) {
          if (entry.kind === 'file') {
            results.push(entryPath)
          }
        } else if (entry.kind === 'directory') {
          const subDir = await dirHandle.getDirectoryHandle(name)
          await match(subDir, partIndex + 1, entryPath)
        }
      }
    } else {
      // Literal segment
      try {
        if (isLast) {
          await dirHandle.getFileHandle(part)
          const entryPath = currentPath ? `${currentPath}/${part}` : part
          results.push(entryPath)
        } else {
          const subDir = await dirHandle.getDirectoryHandle(part)
          const subPath = currentPath ? `${currentPath}/${part}` : part
          await match(subDir, partIndex + 1, subPath)
        }
      } catch {
        // Path doesn't exist, skip
      }
    }
  }

  await match(rootHandle, 0, '')
  return results
}

/**
 * If path is a directory, expand to all files recursively.
 * If path is a file, return it as-is.
 */
async function expandDirectory(
  rootHandle: FileSystemDirectoryHandle,
  path: string
): Promise<string[]> {
  const results: string[] = []
  const ignoredDirs = new Set(['.git', 'node_modules', '__pycache__', '.venv', 'venv'])

  async function walk(dirHandle: FileSystemDirectoryHandle, currentPath: string): Promise<void> {
    for await (const [name, entry] of dirHandle.entries()) {
      const entryPath = currentPath ? `${currentPath}/${name}` : name
      if (entry.kind === 'file') {
        results.push(entryPath)
      } else if (entry.kind === 'directory' && !ignoredDirs.has(name)) {
        const subDir = await dirHandle.getDirectoryHandle(name)
        await walk(subDir, entryPath)
      }
    }
  }

  try {
    // Try as file first
    const parts = path.split('/')
    let dirHandle = rootHandle
    for (let i = 0; i < parts.length - 1; i++) {
      dirHandle = await dirHandle.getDirectoryHandle(parts[i])
    }
    await dirHandle.getFileHandle(parts[parts.length - 1])
    // It's a file
    results.push(path)
  } catch {
    // Not a file, try as directory
    try {
      let dirHandle = rootHandle
      for (const part of path.split('/')) {
        dirHandle = await dirHandle.getDirectoryHandle(part)
      }
      await walk(dirHandle, path)
    } catch {
      // Neither file nor directory
    }
  }

  return results
}

/**
 * Convert a glob pattern segment to a RegExp.
 */
function globToRegex(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
  return new RegExp(`^${escaped}$`, 'i')
}

/**
 * Sync a single file from native FS to OPFS files/ directory.
 * Returns the file size, or -1 if skipped (file already exists in OPFS).
 */
async function syncSingleFile(
  nativeHandle: FileSystemDirectoryHandle,
  opfsFilesDir: FileSystemDirectoryHandle,
  filePath: string,
  opfsDestPath?: string
): Promise<number> {
  // opfsDestPath: optional destination path in OPFS (for multi-root prefix routing)
  // If not provided, uses filePath (legacy single-root behavior)
  const destPath = opfsDestPath ?? filePath
  const destParts = destPath.split('/')
  const sourceParts = filePath.split('/')

  // Check if file already exists in OPFS — never overwrite existing files
  // because OPFS version may contain agent edits (pending changes).
  try {
    let checkDir = opfsFilesDir
    for (let i = 0; i < destParts.length - 1; i++) {
      checkDir = await checkDir.getDirectoryHandle(destParts[i])
    }
    await checkDir.getFileHandle(destParts[destParts.length - 1])
    // File exists in OPFS — skip to avoid clobbering agent edits
    return -1
  } catch {
    // File not in OPFS, proceed with sync
  }

  // Read from native FS (using source path relative to root's handle)
  let dirHandle = nativeHandle
  for (let i = 0; i < sourceParts.length - 1; i++) {
    dirHandle = await dirHandle.getDirectoryHandle(sourceParts[i])
  }
  const fileHandle = await dirHandle.getFileHandle(sourceParts[sourceParts.length - 1])
  const file = await fileHandle.getFile()

  if (file.size > MAX_FILE_SIZE) {
    throw new Error(
      `File too large (${(file.size / 1024 / 1024).toFixed(1)}MB, max ${MAX_FILE_SIZE / 1024 / 1024}MB)`
    )
  }

  // Write to OPFS files/ dir (using destination path)
  let opfsDir = opfsFilesDir
  for (let i = 0; i < destParts.length - 1; i++) {
    opfsDir = await opfsDir.getDirectoryHandle(destParts[i], { create: true })
  }

  const opfsFileHandle = await opfsDir.getFileHandle(destParts[destParts.length - 1], {
    create: true,
  })
  const writable = await opfsFileHandle.createWritable()
  await writable.write(file)
  await writable.close()

  return file.size
}

/**
 * Get the WorkspaceRuntime for the given workspace.
 * workspaceId is always provided by the agent loop. If missing, returns null.
 */
async function getWorkspaceRuntime(workspaceId?: string | null): Promise<WorkspaceRuntime | null> {
  try {
    if (!workspaceId) return null
    const { getWorkspaceManager } = await import('@/opfs')
    const manager = await getWorkspaceManager()
    const workspace = await manager.getWorkspace(workspaceId)
    return workspace ?? null
  } catch {
    return null
  }
}

export const syncPromptDoc: ToolPromptDoc = {
  category: 'file-ops',
  section: '### File Sync (disk → OPFS)',
  lines: [
    '- `sync-to-opfs(paths)` - Copy files from disk to OPFS (mounted at /mnt/ in Python), but ONLY if they do NOT already exist in OPFS. OPFS files (which may contain agent edits) are never overwritten. Use before `run_python` when the script needs workspace files not yet available in OPFS. Example: `sync-to-opfs(paths=["data/*.csv", "config.json"])`. In multi-root: `sync-to-opfs(paths=["rootName/data/*.csv"])`.',
  ],
}
