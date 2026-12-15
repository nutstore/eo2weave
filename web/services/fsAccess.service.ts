import { track } from '@/lib/analytics'

/**
 * Check if File System Access API is supported
 * @returns true if supported, false otherwise
 */
export function isSupported(): boolean {
  return 'showDirectoryPicker' in window
}

/**
 * Open the OS folder picker and report a successful grant.
 *
 * Every local-folder entry point in the app must go through here. The tracking
 * plan's `eo2weave_folder_auth_success` ("用户选择本地文件夹且授权成功后上报，
 * 每次成功授权上报一次；取消选择或授权失败不触发") is a plain count with no
 * properties, so its ONLY value is being complete: a path that skips this
 * helper silently shrinks the metric, and because the shortfall depends on
 * which entry users take, it cannot be corrected after the fact.
 *
 * Reporting lives at the picker rather than at each call site for exactly that
 * reason — a new entry point cannot forget it. A resolved handle IS the grant:
 * the OS prompt was accepted. Cancellation rejects (AbortError) and therefore
 * never reports, matching the plan.
 */
export async function pickDirectory(
  options: DirectoryPickerOptions = {},
): Promise<FileSystemDirectoryHandle> {
  const handle = await window.showDirectoryPicker(options)
  track('eo2weave_folder_auth_success')
  return handle
}

/**
 * Select a folder with readwrite permission for Agent file operations.
 * @returns FileSystemDirectoryHandle with write access
 */
export async function selectFolderReadWrite(): Promise<FileSystemDirectoryHandle | null> {
  if (!isSupported()) {
    throw new Error('File System Access API is not supported')
  }

  try {
    return await pickDirectory({ mode: 'readwrite' })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('User cancelled')
    }
    throw error
  }
}

/**
 * Resolve a file path to a FileSystemFileHandle from a root directory.
 * @param dirHandle Root directory handle
 * @param filePath Relative file path (e.g. "src/index.ts")
 */
export async function resolveFileHandle(
  dirHandle: FileSystemDirectoryHandle,
  filePath: string
): Promise<FileSystemFileHandle> {
  const parts = filePath.split('/').filter(Boolean)
  const fileName = parts.pop()
  if (!fileName) throw new Error(`Invalid file path: ${filePath}`)

  let current = dirHandle
  for (const part of parts) {
    current = await current.getDirectoryHandle(part)
  }
  return current.getFileHandle(fileName)
}

/**
 * Resolve a directory path to a FileSystemDirectoryHandle.
 * @param dirHandle Root directory handle
 * @param dirPath Relative directory path (e.g. "src/components")
 */
export async function resolveDirectoryHandle(
  dirHandle: FileSystemDirectoryHandle,
  dirPath: string
): Promise<FileSystemDirectoryHandle> {
  if (!dirPath || dirPath === '.' || dirPath === '/') return dirHandle
  const parts = dirPath.split('/').filter(Boolean)
  let current = dirHandle
  for (const part of parts) {
    current = await current.getDirectoryHandle(part)
  }
  return current
}

/**
 * Create a file and all necessary parent directories.
 * @param dirHandle Root directory handle
 * @param filePath Relative file path
 * @returns FileSystemFileHandle for the created file
 */
export async function createFileWithDirs(
  dirHandle: FileSystemDirectoryHandle,
  filePath: string
): Promise<FileSystemFileHandle> {
  const parts = filePath.split('/').filter(Boolean)
  const fileName = parts.pop()
  if (!fileName) throw new Error(`Invalid file path: ${filePath}`)

  let current = dirHandle
  for (const part of parts) {
    current = await current.getDirectoryHandle(part, { create: true })
  }
  return current.getFileHandle(fileName, { create: true })
}
