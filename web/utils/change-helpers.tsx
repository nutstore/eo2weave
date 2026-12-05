/* eslint-disable react-refresh/only-export-components */
/**
 * Change Helpers - Common utility functions for pending file changes
 *
 * Shared between PendingSyncPanel and PendingFileList components
 */

import type { ChangeType } from '@/opfs/types/opfs-types'
import { formatBytes } from '@/lib/utils'

/**
 * Change type information
 */
export interface ChangeTypeInfo {
  color: string
  bg: string
  label: string
}

/**
 * Get color and label for change type
 * Uses A/M/D labels consistently, matching FileTreePanel
 */
export function getChangeTypeInfo(type: ChangeType): ChangeTypeInfo {
  switch (type) {
    case 'add':
      return { color: 'text-success', bg: 'bg-success/10', label: 'A' }
    case 'modify':
      return { color: 'text-warning', bg: 'bg-warning/10', label: 'M' }
    case 'delete':
      return { color: 'text-danger', bg: 'bg-danger/10', label: 'D' }
  }
}

export { formatBytes } from '@/lib/utils'

/**
 * Format file size, preserving the legacy '-' fallback for missing
 * values that the canonical formatter does not provide.
 */
export function formatFileSize(bytes?: number): string {
  if (!bytes) return '-'
  return formatBytes(bytes)
}
