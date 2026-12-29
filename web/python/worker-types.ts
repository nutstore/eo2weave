/**
 * Type definitions for Pyodide Worker
 *
 * The worker.ts is a classic worker (not a module) to support importScripts(),
 * so types are defined here for TypeScript imports.
 */

export interface FileOutput {
  name: string
  content: ArrayBuffer
}

export interface ImageOutput {
  filename: string
  data: string // base64
}

export type WorkerMessage =
  | ExecuteRequest
  | MountRequest
  | MountSkillsRequest
  | SyncRequest
  | WarmupRequest

export interface ExecuteRequest {
  id: string
  type: 'execute'
  code: string
  /** @deprecated Packages are auto-loaded from imports. This field is kept for backward compatibility. */
  packages?: string[]
  timeout?: number
  /** Directory handle to mount at /mnt (File System Access API) */
  mountDir?: FileSystemDirectoryHandle
  /** Directory handle to mount at /mnt_assets (File System Access API) */
  assetsDir?: FileSystemDirectoryHandle
  /** Directory handle to mount at /mnt_skills (global builtin skills) */
  skillsDir?: FileSystemDirectoryHandle
  /** Whether to sync changes back to native filesystem after execution */
  syncFs?: boolean
  /**
   * Browser-local secrets for this execution, mapped to Python environment
   * variable names. This is internal runtime plumbing: never persist, log, or
   * expose it as an agent tool parameter.
   */
  runtimeSecrets?: Record<string, string>
}

export interface ExecuteResult {
  success: boolean
  result?: unknown
  stdout?: string
  stderr?: string
  images?: ImageOutput[]
  outputFiles?: FileOutput[]
  executionTime: number
  error?: string
}

export interface WorkerResponse {
  id: string
  success: boolean
  result: ExecuteResult
}

/**
 * Mount request type - for mounting a directory to /mnt
 */
export interface MountRequest {
  id: string
  type: 'mount'
  dirHandle: FileSystemDirectoryHandle
}

/**
 * Mount skills request type - for mounting the global .skills directory to /mnt_skills
 */
export interface MountSkillsRequest {
  id: string
  type: 'mountSkills'
  dirHandle: FileSystemDirectoryHandle
}

/**
 * Mount result type
 */
export interface MountResult {
  success: boolean
  error?: string
}

/**
 * Sync request type - for syncing changes back to the native filesystem
 */
export interface SyncRequest {
  id: string
  type: 'sync'
}

/**
 * Sync result type
 */
export interface SyncResult {
  success: boolean
  error?: string
  synced?: number
}

/**
 * Unmount request type - for cleanup
 */
export interface UnmountRequest {
  id: string
  type: 'unmount'
}

/**
 * Unmount result type
 */
export interface UnmountResult {
  success: boolean
  error?: string
}

/**
 * Warmup request type - pre-initialize Pyodide without executing code
 */
export interface WarmupRequest {
  id: string
  type: 'warmup'
}
