/**
 * Python Executor API - Main interface for Python code execution
 *
 * Provides a high-level API for executing Python code using Pyodide worker:
 * - Manages worker lifecycle
 * - Provides promise-based execution interface
 * - Handles file I/O and image output
 * - Supports package loading
 *
 * @example
 * ```ts
 * const executor = new PythonExecutor()
 * const result = await executor.execute({
 *   code: 'print("Hello, World!")',
 *   packages: ['numpy']
 * })
 * ```
 */

//=============================================================================
// Type Definitions
//=============================================================================

import type { ExecuteRequest, ExecuteResult, WorkerResponse } from './worker-types'
import { DEFAULT_TIMEOUT } from './constants'
import { generateId, logger, formatTime, isExecutionSuccessful } from './utils'
import { pickDirectory } from '@/services/fsAccess.service'

//=============================================================================
// OPFS Error Detection
//=============================================================================

/**
 * Detect OPFS PROXYFS mount corruption errors from Pyodide worker.
 *
 * When the OPFS → PROXYFS mount state is corrupted, the browser throws a
 * DOMException NotFoundError with the message:
 *   "A requested file or directory could not be found at the time an operation was processed."
 *
 * Once this happens, the Pyodide worker is permanently broken — all subsequent
 * Python executions (even `print("hello")`) will fail with the same error.
 * The only fix is to terminate and recreate the worker.
 *
 * @param errorMessage - The error string from the worker
 * @returns true if this looks like an OPFS corruption error
 */
function isOPFSCorruptionError(errorMessage: string): boolean {
  if (!errorMessage) return false
  const lower = errorMessage.toLowerCase()
  return (
    lower.includes('notfounderror') ||
    lower.includes('could not be found at the time an operation was processed') ||
    // Also catch the common pattern when OPFS syncfs fails
    (lower.includes('requested file or directory') && lower.includes('could not be found'))
  )
}

/** Prevent runtime secrets from reaching browser diagnostics. */
function redactRuntimeSecrets(value: string, runtimeSecrets?: Record<string, string>): string {
  return Object.values(runtimeSecrets ?? {}).reduce(
    (safeValue, secret) => (secret ? safeValue.split(secret).join('[REDACTED]') : safeValue),
    value
  )
}

//=============================================================================
// Python Executor Class
//=============================================================================

export class PythonExecutor {
  private worker: Worker | null = null
  private pendingRequests = new Map<
    string,
    {
      resolve: (response: WorkerResponse) => void
      reject: (error: Error) => void
      timeout: number
    }
  >()

  //=============================================================================
  // Lifecycle Management
  //=============================================================================

  /**
   * Initialize the Pyodide worker
   * Lazily loads the worker on first use
   */
  private ensureWorker(): void {
    if (this.worker) return

    logger('Initializing Pyodide worker...')

    // Use a classic worker so it can load the browser-only Pyodide bundle via importScripts().
    this.worker = new Worker(new URL('./worker.ts', import.meta.url))

    // Set up message handler
    this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
      const { id } = e.data
      const pending = this.pendingRequests.get(id)

      if (!pending) {
        logger(`Received response for unknown request: ${id}`, 'warn')
        return
      }

      // Clear timeout
      clearTimeout(pending.timeout)

      // Resolve promise
      pending.resolve(e.data)

      // Remove from pending
      this.pendingRequests.delete(id)
    }

    // Set up error handler
    this.worker.onerror = (error) => {
      logger(`Worker error: ${error.message}`, 'error')

      // Reject all pending requests
      for (const [, pending] of this.pendingRequests) {
        clearTimeout(pending.timeout)
        pending.reject(new Error(`Worker error: ${error.message}`))
      }
      this.pendingRequests.clear()

      // Worker may be in a bad state after an unhandled runtime failure.
      // Force recreation on next execute() instead of keeping a poisoned worker instance.
      try {
        this.worker?.terminate()
      } catch {
        // ignore termination cleanup errors
      }
      this.worker = null
    }

    logger('Pyodide worker initialized')
  }

  /**
   * Warm up Pyodide by pre-initializing the runtime in the background.
   *
   * This eliminates the cold-start delay when the user first executes Python code.
   * Safe to call multiple times — no-op if Pyodide is already initialized.
   * Does NOT pre-load any packages or mount any directories.
   *
   * @returns Promise that resolves when warmup is complete (or fails silently)
   */
  async warmup(): Promise<void> {
    this.ensureWorker()

    const id = generateId()

    logger('Sending warmup request to worker...')

    const responsePromise = new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error('Warmup request timeout'))
      }, 60000) as unknown as number

      this.pendingRequests.set(id, {
        resolve: (res) => {
          clearTimeout(timeout)
          resolve(res.result.success)
        },
        reject,
        timeout,
      })
    })

    this.worker!.postMessage({ id, type: 'warmup' })

    try {
      await responsePromise
      logger('Pyodide warmup complete')
    } catch (error) {
      // Warmup failure is non-fatal — execute() will retry initPyodide()
      logger(`Warmup failed (non-fatal): ${error}`, 'warn')
    }
  }

  /**
   * Terminate the worker and clean up resources
   */
  terminate(): void {
    if (!this.worker) return

    logger('Terminating Pyodide worker...')

    // Reject all pending requests
    for (const [, pending] of this.pendingRequests) {
      clearTimeout(pending.timeout)
      pending.reject(new Error('Worker terminated'))
    }
    this.pendingRequests.clear()

    // Terminate worker
    this.worker.terminate()
    this.worker = null

    logger('Pyodide worker terminated')
  }

  //=============================================================================
  // Code Execution
  //=============================================================================

  /**
   * Execute Python code
   *
   * @param options - Execution options
   * @returns Promise resolving to execution result
   *
   * Note: Pyodide automatically loads packages from import statements in your code.
   * Packages like pandas, numpy, matplotlib, openpyxl, etc. will be loaded automatically.
   */
  async execute(options: {
    /** Python code to execute */
    code: string
    /** Execution timeout in milliseconds (default: 30000) */
    timeout?: number
    /** Optional directory handle to mount at /mnt (File System Access API) */
    mountDir?: FileSystemDirectoryHandle
    /** Optional directory handle to mount at /mnt_assets (File System Access API) */
    assetsDir?: FileSystemDirectoryHandle
    /** Optional directory handle to mount at /mnt_skills (global builtin skills) */
    skillsDir?: FileSystemDirectoryHandle
    /** Whether to sync changes back to native filesystem after execution */
    syncFs?: boolean
    /**
     * Browser-local secrets injected into this execution's Python environment.
     * Internal callers only: do not surface this through agent tool schemas.
     */
    runtimeSecrets?: Record<string, string>
  }): Promise<ExecuteResult> {
    // Ensure worker is initialized
    this.ensureWorker()

    // Generate unique request ID
    const id = generateId()

    // Create request
    const request: ExecuteRequest = {
      id,
      type: 'execute',
      code: options.code,
      timeout: options.timeout || DEFAULT_TIMEOUT,
      mountDir: options.mountDir,
      assetsDir: options.assetsDir,
      skillsDir: options.skillsDir,
      syncFs: options.syncFs,
      runtimeSecrets: options.runtimeSecrets,
    }

    logger(`Executing Python code (id: ${id})`)
    logger(`  Code length: ${options.code.length} bytes`)
    logger(`  Mount dir: ${options.mountDir?.name || 'none'}`)
    logger(`  Timeout: ${formatTime(options.timeout || DEFAULT_TIMEOUT)}`)

    // Create promise for response
    const effectiveTimeout = options.timeout || DEFAULT_TIMEOUT
    const responsePromise = new Promise<WorkerResponse>((resolve, reject) => {
      // Set timeout for worker response (add 5s buffer over the requested timeout).
      // On timeout, terminate the Worker to kill the running Python code.
      // Without terminate(), the WASM thread continues executing indefinitely
      // (Promise.race only abandons the wait, it cannot stop Pyodide).
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        logger(
          `Execution timeout after ${effectiveTimeout}ms — terminating worker (id: ${id})`,
          'warn'
        )
        // Kill the worker to stop the running Python code.
        // The worker will be lazily recreated on the next execute() call.
        try {
          this.worker?.terminate()
        } catch {
          /* ignore */
        }
        this.worker = null
        // Reject all other pending requests since the worker is dead
        for (const [, pending] of this.pendingRequests) {
          clearTimeout(pending.timeout)
          pending.reject(new Error('Worker terminated due to execution timeout'))
        }
        this.pendingRequests.clear()
        reject(new Error(`Worker response timeout after ${effectiveTimeout}ms`))
      }, effectiveTimeout + 5000) as unknown as number // NodeJS.Timeout is number-like

      // Store pending request
      this.pendingRequests.set(id, { resolve, reject, timeout })
    })

    // Send request to worker
    this.worker!.postMessage(request)

    // Wait for response
    const response = await responsePromise

    logger(`Execution completed (id: ${id})`)
    logger(`  Success: ${response.result.success}`)
    logger(`  Time: ${formatTime(response.result.executionTime)}`)

    if (response.result.error) {
      logger(
        `  Error: ${redactRuntimeSecrets(response.result.error, options.runtimeSecrets)}`,
        'error'
      )

      // Auto-recover from OPFS mount corruption.
      // When the OPFS PROXYFS mount state is corrupted (e.g. DOMException NotFoundError
      // "A requested file or directory could not be found at the time an operation was processed"),
      // the Pyodide worker becomes permanently unusable — even `print("hello")` fails.
      // The only reliable fix is to terminate the worker and recreate it on the next call.
      // This mirrors the effect of manually refreshing the page.
      if (isOPFSCorruptionError(response.result.error)) {
        logger('OPFS mount corruption detected — terminating worker for auto-recovery', 'warn')
        this.terminate()
      }
    }

    return response.result
  }

  //=============================================================================
  // Convenience Methods
  //=============================================================================

  /**
   * Execute Python code with automatic error handling
   * Returns formatted result string
   */
  async executeAndFormat(options: {
    code: string
    packages?: string[]
    timeout?: number
  }): Promise<string> {
    const result = await this.execute(options)

    if (!isExecutionSuccessful(result)) {
      throw new Error(result.error || 'Execution failed')
    }

    // Format result
    const parts: string[] = []

    if (result.stdout) {
      parts.push(result.stdout)
    }

    if (result.stderr) {
      parts.push(`STDERR:\n${result.stderr}`)
    }

    if (result.result !== undefined && result.result !== null) {
      parts.push(`Result: ${JSON.stringify(result.result)}`)
    }

    if (result.images && result.images.length > 0) {
      parts.push(`\nGenerated ${result.images.length} matplotlib image(s)`)
    }

    if (result.outputFiles && result.outputFiles.length > 0) {
      parts.push(`\nOutput ${result.outputFiles.length} file(s)`)
    }

    parts.push(`\nExecution time: ${formatTime(result.executionTime)}`)

    return parts.join('\n')
  }

  /**
   * Check if worker is ready
   */
  isReady(): boolean {
    return this.worker !== null
  }

  /**
   * Get pending request count
   */
  getPendingCount(): number {
    return this.pendingRequests.size
  }

  //=============================================================================
  // Native Directory Mounting (mountNativeFS)
  //=============================================================================

  /**
   * Mount OPFS root directory to /mnt using navigator.storage.getDirectory()
   * No user interaction required - uses origin private file system
   *
   * @returns Promise resolving to { handle: FileSystemDirectoryHandle }
   */
  async mountOPFS(): Promise<{ handle: FileSystemDirectoryHandle }> {
    // Check if Storage API is available
    if (typeof navigator.storage === 'undefined' || !navigator.storage.getDirectory) {
      throw new Error('Storage API is not supported in this browser')
    }

    const handle = await navigator.storage.getDirectory()
    await this.mountDir(handle)
    return { handle }
  }

  /**
   * Mount a directory to /mnt using mountNativeFS
   * Uses File System Access API (showDirectoryPicker)
   *
   * @returns Promise resolving to { handle: FileSystemDirectoryHandle } or undefined if cancelled
   */
  async selectAndMountDir(): Promise<{ handle: FileSystemDirectoryHandle } | undefined> {
    // Check if File System Access API is available
    if (typeof window.showDirectoryPicker !== 'function') {
      throw new Error('File System Access API is not supported in this browser')
    }

    try {
      const handle = await pickDirectory()
      await this.mountDir(handle)
      return { handle }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return undefined
      }
      throw error
    }
  }

  /**
   * Mount a directory handle to /mnt
   * @param dirHandle - FileSystemDirectoryHandle from showDirectoryPicker
   */
  async mountDir(dirHandle: FileSystemDirectoryHandle): Promise<void> {
    this.ensureWorker()

    const id = generateId()

    logger(`Mounting directory: ${dirHandle.name}`)

    const responsePromise = new Promise<{
      success: boolean
      result: { success: boolean; error?: string }
    }>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error('Mount request timeout'))
      }, 30000) as unknown as number

      this.pendingRequests.set(id, {
        resolve: (/** @type {any} */ res) => {
          clearTimeout(timeout)
          resolve(res)
        },
        reject,
        timeout,
      })
    })

    this.worker!.postMessage({
      id,
      type: 'mount',
      dirHandle,
    })

    const response = await responsePromise

    if (!response.result.success) {
      throw new Error(response.result.error || 'Mount failed')
    }

    logger(`Directory mounted: ${dirHandle.name}`)
  }

  /**
   * Sync changes back to the native filesystem
   */
  async sync(): Promise<void> {
    this.ensureWorker()

    const id = generateId()

    logger('Syncing filesystem...')

    const responsePromise = new Promise<{
      success: boolean
      result: { success: boolean; error?: string }
    }>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error('Sync request timeout'))
      }, 30000) as unknown as number

      this.pendingRequests.set(id, {
        resolve: (/** @type {any} */ res) => {
          clearTimeout(timeout)
          resolve(res)
        },
        reject,
        timeout,
      })
    })

    this.worker!.postMessage({
      id,
      type: 'sync',
    })

    const response = await responsePromise

    if (!response.result.success) {
      throw new Error(response.result.error || 'Sync failed')
    }

    logger('Filesystem synced')
  }

  /**
   * Unmount directory and remove /mnt
   * Called when user releases the folder
   */
  async unmount(): Promise<void> {
    this.ensureWorker()

    const id = generateId()

    logger('Unmounting filesystem and removing /mnt...')

    const responsePromise = new Promise<{
      success: boolean
      result: { success: boolean; error?: string }
    }>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id)
        reject(new Error('Unmount request timeout'))
      }, 30000) as unknown as number

      this.pendingRequests.set(id, {
        resolve: (/** @type {any} */ res) => {
          clearTimeout(timeout)
          resolve(res)
        },
        reject,
        timeout,
      })
    })

    this.worker!.postMessage({
      id,
      type: 'unmount',
    })

    const response = await responsePromise

    if (!response.result.success) {
      throw new Error(response.result.error || 'Unmount failed')
    }

    logger('Filesystem unmounted and /mnt removed')
  }

  /**
   * Check if there are pending changes to sync
   * @returns Promise resolving to true if there are unsaved changes
   */
  async hasPendingChanges(): Promise<boolean> {
    // This is a best-effort check - in a real implementation,
    // we could add a 'status' message type to query the worker
    return false // Placeholder until we implement status query
  }
}

//=============================================================================
// Worker State Enums
//=============================================================================

/**
 * Pyodide initialization states
 */
export enum PyodideState {
  /** Not initialized */
  Idle = 'idle',
  /** Currently initializing */
  Initializing = 'initializing',
  /** Ready for execution */
  Ready = 'ready',
  /** Error during initialization */
  Error = 'error',
}

//=============================================================================
// Re-exports
//=============================================================================

// Re-export types from worker.ts for convenience
export type {
  FileOutput,
  ImageOutput,
  ExecuteRequest,
  ExecuteResult,
  WorkerResponse,
  MountRequest,
  MountResult,
  SyncRequest,
  SyncResult,
  UnmountRequest,
  UnmountResult,
} from './worker-types'

// Re-export from other modules
export type { PyodideInstance } from './types'
export { DEFAULT_TIMEOUT } from './constants'
export type { PythonPackage } from './constants'
export * from './utils'

// Singleton instance
export const pythonExecutor = new PythonExecutor()
