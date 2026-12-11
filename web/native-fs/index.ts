/**
 * Native File System Access Module
 *
 * Provides directory handle management for native filesystem sync.
 * Supports multi-root projects with per-root handle management.
 *
 * @module native-fs
 */

import type {
  DirectoryPickerOptions,
  StoredHandle,
} from './directory-handle-manager'
import {
  DirectoryHandleManager,
  getDirectoryHandleManager,
  requestDirectoryAccess,
  getStoredDirectoryHandle,
  releaseDirectoryHandle,
  bindRuntimeDirectoryHandle,
  getRuntimeDirectoryHandle,
  getRuntimeHandlesForProject,
  unbindRuntimeDirectoryHandle,
  buildHandleKey,
  parseHandleKey,
} from './directory-handle-manager'

// Re-export types and functions
export type { DirectoryPickerOptions, StoredHandle }
export {
  DirectoryHandleManager,
  getDirectoryHandleManager,
  requestDirectoryAccess,
  getStoredDirectoryHandle,
  releaseDirectoryHandle,
  bindRuntimeDirectoryHandle,
  getRuntimeDirectoryHandle,
  getRuntimeHandlesForProject,
  unbindRuntimeDirectoryHandle,
  buildHandleKey,
  parseHandleKey,
}
