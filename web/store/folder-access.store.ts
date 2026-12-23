/**
 * Folder Access Store - Single source of truth
 *
 * Unified folder permission state management, solving:
 * 1. Scattered state
 * 2. Permission records not deleted after release()
 * 3. Re-add not showing picker after release
 *
 * Multi-root support:
 * - Each project can have multiple roots (folder handles)
 * - One root per project is marked as `isDefault`
 * - Roots stored in SQLite via ProjectRootRepository
 * - Handles stored in IndexedDB via DirectoryHandleManager
 */

import { create } from 'zustand'
import { immer } from 'zustand/middleware/immer'
import { toast } from 'sonner'
import {
  describeHandle,
  isSameEntryWithDeadline,
  PERMISSION_QUERY_DEADLINE_MS,
  PERMISSION_REQUEST_DEADLINE_MS,
  queryPermissionWithDeadline,
  requestPermissionWithDeadline,
} from '@/lib/handle-permission'
import type {
  FolderAccessRecord,
  FolderAccessStatus,
  FolderAccessStore,
  FolderHydrationOptions,
  NativeHostPickedRoot,
  RootInfo,
} from '@/types/folder-access'
import { folderAccessRepo } from '@/services/folder-access.repository'
import { selectFolderReadWrite } from '@/services/fsAccess.service'
import { isSidePanelMode } from '@/agent/workspace-assistant-context'
import { getRuntimeCapability } from '@/storage/runtime-capability'
import {
  bindRuntimeDirectoryHandle,
  unbindRuntimeDirectoryHandle,
  getRuntimeHandlesForProject,
} from '@/native-fs'
import type { ProjectRoot } from '@/sqlite/repositories/project-root.repository'
import { getProjectRootRepository } from '@/sqlite'
import { isNativeHostAvailable } from '@/opfs/native-disk/executor'
import { NativeHostExecutor } from '@/opfs/native-disk/executor-native-host'
import { t as translateStatic } from '@creatorweave/i18n'
import { useI18nStore } from '@/i18n/store'

function i18nText(key: string, fallback: string, params?: Record<string, string | number>): string {
  const translated = translateStatic(useI18nStore.getState().locale, key, params)
  return translated === key ? fallback : translated
}

const DEV = process.env.NODE_ENV !== 'production'
/**
 * Map a folder-pick failure to a user-facing message (i18n).
 * Never surfaces raw error.message — it may contain paths or browser internals.
 * User cancellation (AbortError / 'User cancelled') is silent by contract with the caller.
 */
function pickDirectoryErrorText(error: unknown): string {
  if (error instanceof DOMException && error.name === 'SecurityError') {
    return i18nText(
      'projectRoots.clickButtonAgain',
      'Please click the button again to restore permission'
    )
  }
  if (error instanceof DOMException && error.name === 'NotAllowedError') {
    return i18nText('projectRoots.permissionDenied', 'Permission denied')
  }
  return i18nText('projectRoots.pickFailedGeneric', 'Failed to select folder')
}

/**
 * Create an empty record
 * @param projectId Project ID
 * @param rootName Root name (defaults to projectId for backward compat)
 */
function createEmptyRecord(projectId: string, rootName?: string): FolderAccessRecord {
  return {
    projectId,
    rootName: rootName ?? projectId,
    folderName: null,
    handle: null,
    persistedHandle: null,
    status: 'idle',
    error: undefined,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
}

/**
 * Handles whose permission probe already timed out, keyed by project + root.
 *
 * Activation probes the same handle twice — hydrateProject, then loadRoots per
 * root — so without this one unanswerable handle costs the deadline twice. The
 * key is dropped as soon as a probe answers, so a recovered handle is never
 * remembered as stuck.
 */
const permissionProbeTimeouts = new Set<string>()

function probeKey(projectId: string, rootName: string): string {
  return `${projectId}:${rootName}`
}

async function notifyWorkspaceNativeDirectoryGranted(
  handle: FileSystemDirectoryHandle
): Promise<void> {
  try {
    const { useWorkspaceStore } = await import('./workspace.store')
    await useWorkspaceStore.getState().onNativeDirectoryGranted(handle)
  } catch (error) {
    console.warn('[FolderAccessStore] Failed to notify workspace native handle grant:', error)
  }
}

async function reconcileProjectRoots(projectId: string): Promise<void> {
  try {
    const rootRepo = getProjectRootRepository()
    const dbRoots = await rootRepo.findByProject(projectId)
    const dbRootNames = new Set(dbRoots.map((r) => r.name))

    // Collect root names from ALL persistence sources
    const rootNamesToEnsure = new Set<string>()

    // Source 1: runtime handle map (bound via bindRuntimeDirectoryHandle)
    const runtimeHandles = getRuntimeHandlesForProject(projectId)
    for (const name of runtimeHandles.keys()) {
      rootNamesToEnsure.add(name)
    }

    // Source 2: IndexedDB folderAccessRepo (persisted across refreshes)
    const persistedRecords = await folderAccessRepo.loadAllForProject(projectId)
    for (const rec of persistedRecords) {
      const name = rec.rootName ?? rec.folderName
      if (name) rootNamesToEnsure.add(name)
    }

    let created = 0
    for (const name of rootNamesToEnsure) {
      if (!dbRootNames.has(name)) {
        await rootRepo.createRoot({ projectId, name })
        created++
        console.warn(
          `[FolderAccessStore] reconcileProjectRoots: created missing project_roots row "${name}" for project ${projectId} (data drift between IndexedDB and SQLite detected, self-healed)`
        )
      }
    }

    // Invalidate workspace-runtime root map cache so the next resolvePath()
    // picks up the repaired table instead of a stale cached map.
    if (created > 0) {
      try {
        const { getWorkspaceManager } = await import('@/opfs')
        ;(await getWorkspaceManager()).invalidateRootMapCache(projectId)
      } catch {
        /* manager not ready yet — resolvePath will lazily rebuild */
      }
    }
  } catch (error) {
    console.warn('[FolderAccessStore] reconcileProjectRoots failed:', error)
  }
}

/**
 * Module-level dedup: prevents concurrent ensureFilePaths for the same project
 */
const _filePathPromises: Map<string, Promise<string[]>> = new Map()

/**
 * LRU eviction for allFilePaths cache.
 * Keeps at most MAX_CACHED_PROJECTS entries. Evicts the least-recently-written
 * project when the limit is exceeded.
 */
const MAX_CACHED_PROJECTS = 10
/** Insertion-order of project IDs (most recent at the end) */
const _cacheOrder: string[] = []

function evictLRU(state: { allFilePaths: Record<string, string[]> }, justWrittenId: string): void {
  // Move just-written ID to the end (most recently used)
  const idx = _cacheOrder.indexOf(justWrittenId)
  if (idx >= 0) _cacheOrder.splice(idx, 1)
  _cacheOrder.push(justWrittenId)

  // Evict oldest entries that exceed the limit
  while (_cacheOrder.length > MAX_CACHED_PROJECTS) {
    const oldest = _cacheOrder.shift()!
    // Don't evict the project we just wrote — break instead of infinite loop
    if (oldest === justWrittenId) {
      _cacheOrder.push(oldest)
      break
    }
    if (state.allFilePaths[oldest]) {
      delete state.allFilePaths[oldest]
    }
  }
}

export const useFolderAccessStore = create<FolderAccessStore>()(
  immer((set, get) => ({
    activeProjectId: null,
    records: {},
    allFilePaths: {},
    // Defaulted to false so WelcomeScreen and other consumers don't render
    // the "no folder mounted" step until loadRoots() has actually resolved
    // for the current active project. Mirrors `hasApiKeyLoaded` in
    // `useSettingsStore` — see types/folder-access.ts for details.
    rootsHydrated: false,

    // ========================================================================
    // Actions
    // ========================================================================

    /**
     * Set active project and hydrate.
     * For same-project switches, avoid full hydrate but still reload roots to
     * keep runtime handle/roots view consistent.
     */
    setActiveProject: async (projectId: string | null, options?: FolderHydrationOptions) => {
      const prevId = get().activeProjectId
      set((state) => {
        state.activeProjectId = projectId
        // Reset hydration flag on project switch so WelcomeScreen shows its
        // loading state until loadRoots() completes for the new project.
        // Same-project re-entry (prevId === projectId) leaves the flag alone:
        // the existing roots list is still authoritative and loadRoots() will
        // set rootsHydrated=true again at the end.
        if (prevId !== projectId) {
          state.roots = []
          state.rootsHydrated = false
        }
      })

      if (!projectId) return

      // Sub-step timing for issue #316: project activation stalls inside this
      // call. Each await below gets its own line so the next repro names the
      // exact operation (IndexedDB open/tx, permission query, native-host
      // hydrate) instead of only "somewhere in folder-access".
      const startedAt = performance.now()
      const at = () => Math.round(performance.now() - startedAt)
      if (DEV) {
        console.log('[FolderAccessActivation] start', { projectId, prevId })
      }

      // Same-project fast path:
      // Skip full hydrate, but still reload roots so UI/runtime bindings stay fresh.
      if (prevId === projectId) {
        const record = get().records[projectId]
        if (record && (record.status === 'ready' || record.status === 'needs_user_activation')) {
          if (options?.awaitHydration === false) {
            void runHydrationInBackground(projectId, at, 'same-project')
            return
          }
          await get().loadRoots()
          if (DEV) {
            console.log('[FolderAccessActivation] same-project fast path done', {
              projectId,
              atMs: at(),
            })
          }
          return
        }
      }

      // Create empty record if none exists yet
      if (!get().records[projectId]) {
        set((state) => {
          state.records[projectId] = createEmptyRecord(projectId)
        })
      }

      if (options?.awaitHydration === false) {
        // Entering a project must not wait for a folder handle: the record is
        // 'checking' now, the UI opens, and hydration converges in the
        // background (bounded by the permission-probe deadline).
        void runHydrationInBackground(projectId, at, 'activation')
        return
      }

      await get().hydrateProject(projectId)
      if (DEV) {
        console.log('[FolderAccessActivation] hydrateProject done', { projectId, atMs: at() })
      }

      // Load multi-root state
      await get().loadRoots()
      if (DEV) {
        console.log('[FolderAccessActivation] loadRoots done', { projectId, atMs: at() })
      }
    },

    /**
     * Hydrate project data (restore from IndexedDB)
     */
    hydrateProject: async (projectId: string) => {
      set((state) => {
        const record = state.records[projectId]
        if (record) {
          record.status = 'checking'
        }
      })

      try {
        // Load record from IndexedDB
        const loadStartedAt = performance.now()
        const existing = await folderAccessRepo.load(projectId)
        if (DEV) {
          console.log('[FolderAccessActivation] hydrateProject: IndexedDB record loaded', {
            projectId,
            found: Boolean(existing),
            elapsedMs: Math.round(performance.now() - loadStartedAt),
          })
        }

        if (!existing || !existing.persistedHandle) {
          // No record -> idle
          set((state) => {
            state.records[projectId] = createEmptyRecord(projectId)
          })
          return
        }

        // Has persisted handle -> check permission status
        const handle = existing.persistedHandle

        try {
          const permissionQueryStartedAt = performance.now()
          const permission = await queryPermissionWithDeadline(handle)
          if (DEV) {
            console.log('[FolderAccessActivation] hydrateProject: permission queried', {
              projectId,
              permission,
              elapsedMs: Math.round(performance.now() - permissionQueryStartedAt),
            })
          }

          if (permission === 'timeout') {
            // The probe never answered. Do not delete the record and do not keep
            // waiting: fall back to the re-authorization state, whose banner
            // re-requests the permission under a real user gesture. Remember the
            // verdict so loadRoots does not pay the same deadline again.
            permissionProbeTimeouts.add(
              probeKey(projectId, handle.name ?? existing.rootName ?? projectId)
            )
            console.warn(
              `[FolderAccessStore] Permission query did not answer within ${PERMISSION_QUERY_DEADLINE_MS}ms; falling back to re-authorization for "${handle.name}"`
            )
            console.warn('[FolderAccessStore] Handle diagnosis', await describeHandle(handle), {
              visibilityState: typeof document === 'undefined' ? 'n/a' : document.visibilityState,
              hadFocus: typeof document === 'undefined' ? 'n/a' : document.hasFocus(),
            })
            set((state) => {
              state.records[projectId] = {
                ...existing,
                handle: null,
                status: 'needs_user_activation',
                updatedAt: Date.now(),
              }
            })
            return
          }

          if (permission === 'granted') {
            // Permission already granted -> ready
            set((state) => {
              state.records[projectId] = {
                ...existing,
                rootName: existing.rootName ?? handle.name ?? projectId,
                handle,
                status: 'ready',
                updatedAt: Date.now(),
              }
            })
            // Multi-root: bind with rootName (handle.name or existing rootName)
            const rootName = existing.rootName ?? handle.name ?? projectId
            bindRuntimeDirectoryHandle(projectId, rootName, handle)
            await notifyWorkspaceNativeDirectoryGranted(handle)
            // Self-heal: ensure the SQLite `project_roots` table has a row for
            // this root. IndexedDB (folderAccessRepo) and SQLite can drift
            // apart after schema migrations / DB resets, leaving a handle
            // bound in memory but unresolvable by resolvePath() → sync-to-disk
            // routes to the wrong root. reconcileProjectRoots is idempotent.
            await reconcileProjectRoots(projectId)
            if (DEV) {
              console.log('[FolderAccessStore] Permission granted, handle ready:', handle.name)
            }
          } else if (permission === 'prompt') {
            // Needs user activation -> needs_user_activation
            set((state) => {
              state.records[projectId] = {
                ...existing,
                handle: null,
                status: 'needs_user_activation',
                updatedAt: Date.now(),
              }
            })
            if (DEV) {
              console.log('[FolderAccessStore] Permission prompt, needs activation:', handle.name)
            }
          } else {
            // Permission denied -> delete record, back to idle
            if (DEV) {
              console.log('[FolderAccessStore] Permission denied, clearing record')
            }
            await folderAccessRepo.delete(projectId)
            set((state) => {
              state.records[projectId] = createEmptyRecord(projectId)
            })
          }
        } catch (permError) {
          // Permission query failed, handle may have expired
          console.error('[FolderAccessStore] Permission query failed:', permError)
          await folderAccessRepo.delete(projectId)
          set((state) => {
            state.records[projectId] = createEmptyRecord(projectId)
          })
        }
      } catch (error) {
        console.error('[FolderAccessStore] Hydrate failed:', error)
        set((state) => {
          const record = state.records[projectId]
          if (record) {
            record.status = 'error'
            record.error = error instanceof Error ? error.message : 'Unknown error'
          }
        })
      }
    },

    /**
     * Pick a new folder (shows folder picker dialog)
     */
    pickDirectory: async (projectId: string) => {
      set((state) => {
        const record = state.records[projectId]
        if (record) {
          record.status = 'requesting'
        }
      })

      try {
        const handle = await selectFolderReadWrite()

        if (!handle) {
          // User cancelled -> restore previous state
          set((state) => {
            const record = state.records[projectId]
            if (record) {
              // Fix: if there's a valid handle, keep ready status
              // Only set idle/needs_user_activation when no persisted handle exists
              if (record.handle || record.persistedHandle) {
                record.status = 'ready'
              } else {
                record.status = 'idle'
              }
            }
          })
          return false
        }

        const record: FolderAccessRecord = {
          projectId,
          rootName: handle.name,
          folderName: handle.name,
          handle,
          persistedHandle: handle,
          status: 'ready',
          error: undefined,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        }

        // Persist
        await folderAccessRepo.save(record)
        // Multi-root: bind with rootName = handle.name for per-root lookup
        bindRuntimeDirectoryHandle(projectId, handle.name, handle)
        await notifyWorkspaceNativeDirectoryGranted(handle)

        set((state) => {
          state.records[projectId] = record
        })

        toast.success(
          i18nText('projectRoots.folderSelected', `Folder selected: ${handle.name}`, {
            name: handle.name,
          })
        )

        // Ensure a ProjectRoot record exists so loadRoots() can find it
        const rootRepo = getProjectRootRepository()
        const existingRoots = await rootRepo.findByProject(projectId)
        if (!existingRoots.some((r) => r.name === handle.name)) {
          await rootRepo.createRoot({ projectId, name: handle.name })
        }

        // Reload roots so sidebar FileTreePanel picks up the new handle
        await get().loadRoots()

        // Clear file path cache so the local file tree reloads on next search.
        get().clearFilePaths()

        return true
      } catch (error) {
        console.error('[FolderAccessStore] Pick directory failed:', error)

        if (error instanceof Error && error.message === 'User cancelled') {
          // User cancelled, don't set error state
          set((state) => {
            const record = state.records[projectId]
            if (record) {
              // Fix: if there's a valid handle, keep ready status
              // Only set idle/needs_user_activation when no persisted handle exists
              if (record.handle || record.persistedHandle) {
                record.status = 'ready'
              } else {
                record.status = 'idle'
              }
            }
          })
          return false
        }

        set((state) => {
          const record = state.records[projectId]
          if (record) {
            record.status = 'error'
            record.error = error instanceof Error ? error.message : 'Unknown error'
          }
        })

        toast.error(pickDirectoryErrorText(error))
        return false
      }
    },

    /**
     * Set folder handle directly (no dialog, for externally obtained handles)
     */
    setHandle: async (projectId: string, handle: FileSystemDirectoryHandle) => {
      set((state) => {
        const record = state.records[projectId]
        if (record) {
          record.status = 'ready'
          record.error = undefined
        }
      })

      const record: FolderAccessRecord = {
        projectId,
        rootName: handle.name,
        folderName: handle.name,
        handle,
        persistedHandle: handle,
        status: 'ready',
        error: undefined,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }

      // Persist
      await folderAccessRepo.save(record)
      // Multi-root: bind with rootName = handle.name
      bindRuntimeDirectoryHandle(projectId, handle.name, handle)
      await notifyWorkspaceNativeDirectoryGranted(handle)

      set((state) => {
        state.records[projectId] = record
      })

      if (DEV) {
        console.log('[FolderAccessStore] Handle set directly:', handle.name)
      }

      // Ensure a ProjectRoot record exists so loadRoots() can find it
      const rootRepo = getProjectRootRepository()
      const existingRoots = await rootRepo.findByProject(projectId)
      if (!existingRoots.some((r) => r.name === handle.name)) {
        await rootRepo.createRoot({ projectId, name: handle.name })
      }

      // Reload roots so sidebar FileTreePanel picks up the new handle
      await get().loadRoots()

      // Clear file path cache so the local file tree reloads on next search.
      get().clearFilePaths()
    },

    /**
     * Request permission restoration (from needs_user_activation state)
     */
    requestPermission: async (projectId: string) => {
      const record = get().records[projectId]
      if (!record?.persistedHandle) {
        console.warn('[FolderAccessStore] No persisted handle to request permission')
        return false
      }

      set((state) => {
        const r = state.records[projectId]
        if (r) r.status = 'requesting'
      })

      try {
        const handle = record.persistedHandle
        // Same handle, same browser API as the probe: bound it, or a click on
        // "re-authorize" looks like it did nothing when the promise never
        // settles (issue #316).
        const requestedAt = performance.now()
        const result = await requestPermissionWithDeadline(handle)
        if (DEV) {
          console.log('[FolderAccessStore] requestPermission settled', {
            projectId,
            result,
            elapsedMs: Math.round(performance.now() - requestedAt),
          })
        }

        if (result === 'timeout') {
          console.warn(
            `[FolderAccessStore] requestPermission did not answer within ${PERMISSION_REQUEST_DEADLINE_MS}ms for "${record.folderName ?? record.rootName ?? projectId}"`
          )
          if (record.persistedHandle) {
            console.warn(
              '[FolderAccessStore] Handle diagnosis',
              await describeHandle(record.persistedHandle),
              {
                visibilityState: typeof document === 'undefined' ? 'n/a' : document.visibilityState,
                hadFocus: typeof document === 'undefined' ? 'n/a' : document.hasFocus(),
              }
            )
          }
          toast.error(
            i18nText(
              'projectRoots.permissionTimedOut',
              'The browser did not answer the authorization request. Re-add the folder or reload the page.'
            )
          )
          set((state) => {
            const r = state.records[projectId]
            if (r) r.status = 'needs_user_activation'
          })
          return false
        }

        if (result === 'granted') {
          set((state) => {
            const r = state.records[projectId]
            if (r) {
              r.handle = handle
              r.status = 'ready'
              r.error = undefined
              r.updatedAt = Date.now()
            }
          })

          // The handle answers again: forget the earlier timeout verdict so the
          // next loadRoots probes it normally instead of skipping it.
          permissionProbeTimeouts.delete(
            probeKey(projectId, record.rootName ?? handle.name ?? projectId)
          )

          // Update persistence
          await folderAccessRepo.save(get().records[projectId])
          const rootName = record.rootName ?? handle.name ?? projectId
          bindRuntimeDirectoryHandle(projectId, rootName, handle)
          await notifyWorkspaceNativeDirectoryGranted(handle)

          toast.success(i18nText('projectRoots.permissionRestored', 'Folder permission restored'))
          get().clearFilePaths()
          return true
        } else {
          toast.error(i18nText('projectRoots.permissionDenied', 'Permission denied'))
          set((state) => {
            const r = state.records[projectId]
            if (r) r.status = 'needs_user_activation'
          })
          return false
        }
      } catch (error) {
        console.error('[FolderAccessStore] Request permission failed:', error)

        if (error instanceof Error && error.name === 'SecurityError') {
          // Requires user interaction
          set((state) => {
            const r = state.records[projectId]
            if (r) r.status = 'needs_user_activation'
          })
          toast.info(
            i18nText(
              'projectRoots.clickButtonAgain',
              'Please click the button again to restore permission'
            )
          )
        } else {
          set((state) => {
            const r = state.records[projectId]
            if (r) {
              r.status = 'error'
              r.error = error instanceof Error ? error.message : 'Unknown error'
            }
          })
          toast.error(i18nText('projectRoots.permissionFailed', 'Failed to restore permission'))
        }
        return false
      }
    },

    /**
     * Fully release (delete record)
     * Critical: must delete IndexedDB record so next add shows the picker
     */
    release: async (projectId: string) => {
      set((state) => {
        const record = state.records[projectId]
        if (record) {
          record.status = 'releasing'
        }
      })

      try {
        // Critical: fully delete IndexedDB record
        await folderAccessRepo.delete(projectId)
        const record = get().records[projectId]
        const rootName = record?.rootName ?? projectId
        unbindRuntimeDirectoryHandle(projectId, rootName)

        set((state) => {
          state.records[projectId] = createEmptyRecord(projectId)
        })

        get().clearFilePaths()
        toast.success(i18nText('projectRoots.permissionReleased', 'Folder permission released'))
        if (DEV) {
          console.log('[FolderAccessStore] Released and deleted record for project:', projectId)
        }
      } catch (error) {
        console.error('[FolderAccessStore] Release failed:', error)
        set((state) => {
          const record = state.records[projectId]
          if (record) {
            record.status = 'error'
            record.error = error instanceof Error ? error.message : 'Unknown error'
          }
        })
      }
    },

    /**
     * Clear error state
     */
    clearError: (projectId: string) => {
      set((state) => {
        const record = state.records[projectId]
        if (record) {
          record.status = record.persistedHandle ? 'needs_user_activation' : 'idle'
          record.error = undefined
        }
      })
    },

    // ========================================================================
    // Selectors
    // ========================================================================

    /**
     * Get current project record
     */
    getRecord: (): FolderAccessRecord | null => {
      const { activeProjectId, records } = get()
      if (!activeProjectId) return null
      return records[activeProjectId] ?? null
    },

    /**
     * Get current project status
     */
    getCurrentStatus: (): FolderAccessStatus | null => {
      const { activeProjectId, records } = get()
      if (!activeProjectId) return null
      return records[activeProjectId]?.status ?? null
    },

    /**
     * Get current project handle
     */
    getCurrentHandle: (): FileSystemDirectoryHandle | null => {
      const { activeProjectId, records } = get()
      if (!activeProjectId) return null
      return records[activeProjectId]?.handle ?? null
    },

    /**
     * Whether the current project is ready
     */
    isReady: (): boolean => {
      const status = get().getCurrentStatus()
      return status === 'ready'
    },

    // ========================================================================
    // Shared file path cache
    // ========================================================================

    ensureFilePaths: async () => {
      const projectId = get().activeProjectId
      if (!projectId) return []
      // Return cache if already exists for this project
      const existing = get().allFilePaths[projectId]
      if (existing && existing.length > 0) return existing
      // Dedup: concurrent calls share the same traversal Promise
      if (_filePathPromises.has(projectId)) return _filePathPromises.get(projectId)!
      const promise = get()
        .refreshFilePaths()
        .finally(() => {
          _filePathPromises.delete(projectId)
        })
      _filePathPromises.set(projectId, promise)
      return promise
    },

    refreshFilePaths: async () => {
      const { getRuntimeHandlesForProject } = await import('@/native-fs')
      const projectId = get().activeProjectId
      if (!projectId) return []

      // Multi-root: traverse all root handles and prefix paths with rootName
      const allHandles = getRuntimeHandlesForProject(projectId)
      if (allHandles.size === 0) {
        // Fallback: no root handles in memory, try current handle
        const handle = get().getCurrentHandle()
        if (!handle) {
          // Last resort: native-host roots (no FS Access handle)
          const nativeHostPaths = await get().refreshFilePathsNativeHost(projectId)
          set((state) => {
            state.allFilePaths[projectId] = nativeHostPaths
            evictLRU(state, projectId)
          })
          return nativeHostPaths
        }
        const { traverseDirectory } = await import('../services/traversal.service')
        const paths: string[] = []
        for await (const entry of traverseDirectory(handle)) {
          paths.push(entry.path)
          if (paths.length >= 5000) break
        }
        set((state) => {
          state.allFilePaths[projectId] = paths
          evictLRU(state, projectId)
        })
        return paths
      }

      const { traverseDirectory } = await import('../services/traversal.service')
      const paths: string[] = []
      for (const [rootName, handle] of allHandles) {
        // Add the root folder itself so it appears in # file mention suggestions
        paths.push(rootName)
        if (paths.length >= 5000) break
        for await (const entry of traverseDirectory(handle)) {
          // Prefix with rootName for multi-root routing
          paths.push(`${rootName}/${entry.path}`)
          if (paths.length >= 5000) break
        }
      }

      // Also scan native-host roots that have no FS Access handle
      const nativeHostPaths = await get().refreshFilePathsNativeHost(projectId)
      if (nativeHostPaths.length > 0) {
        paths.push(...nativeHostPaths)
      }

      set((state) => {
        state.allFilePaths[projectId] = paths
        evictLRU(state, projectId)
      })
      return paths
    },

    /**
     * Scan native-host roots for file paths (no FileSystemDirectoryHandle).
     * Uses the WorkspaceRuntime's diskExec.listDir to traverse.
     */
    refreshFilePathsNativeHost: async (projectId: string) => {
      try {
        const { getProjectRootRepository } =
          await import('@/sqlite/repositories/project-root.repository')
        const repo = getProjectRootRepository()
        const roots = await repo.findByProject(projectId)
        const nativeHostRoots = roots.filter((r) => r.backend === 'native-host')
        if (nativeHostRoots.length === 0) return []

        // Use WorkspaceManager to access diskExec
        const { getWorkspaceManager } = await import('@/opfs')
        const manager = await getWorkspaceManager()

        const paths: string[] = []
        for (const root of nativeHostRoots) {
          paths.push(root.name)
          // Find a workspace for this project to access the runtime
          const workspaces = manager.getAllWorkspaces()
          const projectWs = workspaces.find((ws) => ws.projectId === projectId)
          if (!projectWs) continue
          const workspace = await manager.getWorkspace(projectWs.workspaceId)
          if (!workspace) continue
          try {
            // Pass root name as path prefix so resolvePath can match it
            const entries = await workspace.scanDiskTree(root.name, 10, projectId, {
              maxEntries: 5000,
              respectGitignore: true,
            })
            if (entries) {
              for (const entry of entries) {
                if (entry.type === 'file') {
                  paths.push(`${root.name}/${entry.path}`)
                  if (paths.length >= 5000) break
                }
              }
            }
          } catch {
            // skip workspace scan failures
          }
        }
        if (DEV) {
          console.log(
            '[folder-access] refreshFilePathsNativeHost found',
            paths.length,
            'paths for',
            nativeHostRoots.length,
            'native-host roots'
          )
        }
        return paths
      } catch {
        return []
      }
    },

    clearFilePaths: () => {
      const projectId = get().activeProjectId
      if (projectId) {
        _filePathPromises.delete(projectId)
        // Remove from LRU order tracking
        const idx = _cacheOrder.indexOf(projectId)
        if (idx >= 0) _cacheOrder.splice(idx, 1)
        set((state) => {
          delete state.allFilePaths[projectId]
        })
      } else {
        _filePathPromises.clear()
        _cacheOrder.length = 0
        set((state) => {
          state.allFilePaths = {}
        })
      }
      // Reload multi-root state in case handles changed
      const pid = get().activeProjectId
      if (pid) {
        get().loadRoots()
      }
    },

    // ========================================================================
    // Multi-root actions
    // ========================================================================

    roots: [],

    repickRoot: async (rootName: string) => {
      const projectId = get().activeProjectId
      if (!projectId) return false

      const capability = getRuntimeCapability()
      if (!capability.canPickDirectory) {
        toast.error(
          i18nText(
            'projectRoots.directoryPickerUnavailable',
            'Directory picker not available in this browser'
          )
        )
        return false
      }

      // A fresh pick is the only thing that works for a stalled handle: the
      // stored one never answers queryPermission/requestPermission, so waiting
      // on it again just burns the request window (issue #316 field report:
      // deleting the root and adding it again restored access immediately).
      let handle: FileSystemDirectoryHandle | null = null
      try {
        handle = await selectFolderReadWrite()
      } catch (error) {
        console.warn('[FolderAccessStore] repickRoot: directory picker failed:', error)
        toast.error(i18nText('projectRoots.permissionFailed', 'Failed to restore permission'))
        return false
      }
      if (!handle) return false

      if (handle.name !== rootName) {
        toast.error(
          i18nText(
            'projectRoots.pickDifferentFolder',
            `Please choose the folder named "${rootName}"`,
            {
              name: rootName,
            }
          )
        )
        return false
      }

      bindRuntimeDirectoryHandle(projectId, rootName, handle)

      try {
        await folderAccessRepo.save({
          projectId,
          rootName,
          handle,
          persistedHandle: handle,
          folderName: rootName,
          status: 'ready',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      } catch (error) {
        console.error('[FolderAccessStore] repickRoot: persist failed:', error)
        toast.error(i18nText('projectRoots.permissionFailed', 'Failed to restore permission'))
        return false
      }

      permissionProbeTimeouts.delete(probeKey(projectId, rootName))

      await get().loadRoots()

      try {
        const { useAgentStore } = await import('./agent.store')
        useAgentStore.setState({ directoryHandle: handle, directoryName: rootName })
      } catch {
        /* ignore */
      }

      get().clearFilePaths()
      toast.success(i18nText('projectRoots.permissionRestored', 'Folder permission restored'))
      return true
    },

    loadRoots: async () => {
      const projectId = get().activeProjectId
      // Mark hydration complete even when there's no active project (so the
      // empty roots state isn't mistaken for "still loading" by the UI).
      // We use a single set() at exit so subscribers see a consistent
      // (roots, rootsHydrated) pair.
      try {
        if (!projectId) {
          set({ roots: [] })
          return
        }

        // Self-heal SQLite `project_roots` before reading: IndexedDB handles and
        // the SQLite table can drift (e.g. after a DB reset / migration), which
        // makes resolvePath() fall back to the wrong root on sync-to-disk.
        await reconcileProjectRoots(projectId)

        // Load from SQLite
        const dbRoots: ProjectRoot[] = await getProjectRootRepository().findByProject(projectId)

        // Load handles from DirectoryHandleManager
        const runtimeHandles = getRuntimeHandlesForProject(projectId)

        const roots: RootInfo[] = await Promise.all(
          dbRoots.map(async (dbRoot) => {
            if (dbRoot.backend === 'native-host') {
              const ready =
                dbRoot.scopeId && isNativeHostAvailable()
                  ? await new NativeHostExecutor().hydrateRoot(projectId, dbRoot.scopeId)
                  : false
              return {
                id: dbRoot.id,
                name: dbRoot.name,
                isDefault: dbRoot.isDefault,
                readOnly: dbRoot.readOnly,
                backend: 'native-host',
                scopeId: dbRoot.scopeId,
                handle: null,
                persistedHandle: null,
                status: ready ? 'ready' : 'idle',
                error: ready
                  ? undefined
                  : 'Native Host is unavailable or this folder authorization no longer exists',
              }
            }

            const runtimeHandle = runtimeHandles.get(dbRoot.name)
            let handle = runtimeHandle ?? null

            // Try to restore persisted handle
            let persistedHandle: FileSystemDirectoryHandle | null = null
            let status: FolderAccessStatus = 'idle'
            let error: string | undefined
            // Set when the stored handle never answered: asking it again is a
            // waste of the 30s request window, only a fresh pick recovers it.
            let stalled = false

            if (handle) {
              status = 'ready'
            } else {
              try {
                const record = await folderAccessRepo.findByProjectAndRoot(projectId, dbRoot.name)
                if (record?.persistedHandle) {
                  persistedHandle = record.persistedHandle
                  // Auto-check if browser still has cached permission — unless
                  // hydrateProject already gave up on this same handle during
                  // this activation. Paying the deadline twice would double the
                  // startup wait for one unanswerable handle.
                  const key = probeKey(projectId, dbRoot.name)
                  if (permissionProbeTimeouts.has(key)) {
                    console.warn(
                      `[FolderAccessStore] Skipping the permission probe for root "${dbRoot.name}": it did not answer during this activation`
                    )
                    status = 'needs_user_activation'
                    stalled = true
                  } else {
                    const permission = await queryPermissionWithDeadline(persistedHandle)
                    if (permission === 'timeout') {
                      stalled = true
                      permissionProbeTimeouts.add(key)
                      console.warn(
                        `[FolderAccessStore] Permission query did not answer within ${PERMISSION_QUERY_DEADLINE_MS}ms for root "${dbRoot.name}"; marking it for re-authorization`
                      )
                      console.warn(
                        '[FolderAccessStore] Handle diagnosis',
                        await describeHandle(persistedHandle),
                        {
                          visibilityState:
                            typeof document === 'undefined' ? 'n/a' : document.visibilityState,
                          hadFocus: typeof document === 'undefined' ? 'n/a' : document.hasFocus(),
                        }
                      )
                    } else {
                      permissionProbeTimeouts.delete(key)
                    }
                    if (permission === 'granted') {
                      handle = persistedHandle
                      status = 'ready'
                      bindRuntimeDirectoryHandle(projectId, dbRoot.name, handle)
                    } else {
                      status = 'needs_user_activation'
                    }
                  }
                } else {
                  status = 'idle'
                }
              } catch {
                status = 'idle'
              }
            }

            return {
              id: dbRoot.id,
              name: dbRoot.name,
              isDefault: dbRoot.isDefault,
              readOnly: dbRoot.readOnly,
              backend: 'fsaccess',
              scopeId: null,
              handle,
              persistedHandle,
              status,
              error,
              stalled,
            }
          })
        )

        set({ roots })

        // Sync first ready handle to agent.store for backward compat
        const firstReady = roots.find((r) => r.status === 'ready' && r.handle)
        if (firstReady?.handle) {
          try {
            const { useAgentStore } = await import('./agent.store')
            useAgentStore.setState({
              directoryHandle: firstReady.handle,
              directoryName: firstReady.name,
            })
          } catch {
            /* ignore */
          }
        }
      } finally {
        // Always mark hydration complete on exit (success or failure), so the
        // UI's "no folder mounted" prompt doesn't flash for users who actually
        // have a root mounted. Mirrors hasApiKeyLoaded in settings.store.
        set({ rootsHydrated: true })
      }
    },

    addRoot: async () => {
      const projectId = get().activeProjectId
      if (!projectId) return false

      // Check if we have directory picker capability
      const capability = getRuntimeCapability()
      if (!capability.canPickDirectory) {
        toast.error(
          i18nText(
            'projectRoots.directoryPickerUnavailable',
            'Directory picker not available in this browser'
          )
        )
        return false
      }

      // Pick folder. selectFolderReadWrite resolves null on cancellation.
      //
      // KNOWN CHROMIUM BUG (crbug 40240444 + WICG/file-system-access#314):
      // inside the extension side panel, showDirectoryPicker() rejects with
      // AbortError EVEN AFTER the user successfully selects a folder — the
      // same DOMException shape as a real dismissal, with no signal to tell
      // them apart. selectFolderReadWrite maps every AbortError to
      // Error('User cancelled'), so the catch below cannot distinguish a
      // real cancel from the bug. That is why the side panel never calls
      // this path (FolderSelector hands off to the /folder-pick full tab);
      // this catch is the fallback for when that handoff fails to open.
      let handle: Awaited<ReturnType<typeof selectFolderReadWrite>>
      try {
        handle = await selectFolderReadWrite()
      } catch (error) {
        console.error('[FolderAccessStore] addRoot: directory picker failed:', error)
        if (isSidePanelMode()) {
          // Known Chromium quirk in side-panel windows: the native picker can
          // reject with AbortError even after a successful selection. Guide
          // the user to the reliable path (persisted handle restore) instead
          // of a misleading "cancelled" message.
          toast.info(
            i18nText(
              'projectRoots.sidePanelPickerUnavailable',
              'Cannot pick a folder from the side panel: authorize it once in a main tab, then click Restore Permission here'
            )
          )
        } else if (!(error instanceof Error && error.message === 'User cancelled')) {
          // Outside a side panel a real dismissal is silent by contract;
          // anything else is a genuine failure.
          toast.error(i18nText('projectRoots.pickFailedGeneric', 'Failed to select folder'))
        }
        return false
      }
      if (!handle) return false

      const rootName = handle.name

      // Check for duplicate name
      const existing = get().roots
      if (existing.some((r) => r.name === rootName)) {
        toast.error(
          i18nText(
            'projectRoots.rootAlreadyExists',
            `A folder named "${rootName}" already exists`,
            { name: rootName }
          )
        )
        return false
      }

      // Create root in SQLite FIRST. If this throws (e.g. UNIQUE constraint,
      // DB error), we bail before binding the handle or persisting to
      // IndexedDB — avoiding orphaned handles with no project_roots row
      // (the exact drift class that breaks syncToDiskMultiRoot routing).
      try {
        await getProjectRootRepository().createRoot({ projectId, name: rootName })
      } catch (createError) {
        console.error(
          '[FolderAccessStore] addRoot: createRoot failed, aborting before handle bind:',
          createError
        )
        console.error('[FolderAccessStore] addRoot: database error details:', createError)
        toast.error(
          i18nText('projectRoots.addRootFailed', `Failed to add folder "${rootName}"`, {
            name: rootName,
          })
        )
        return false
      }

      // SQLite row committed — now bind runtime handle and persist to IndexedDB.
      // If either of these fails we log but keep going: the SQLite row exists,
      // and the handle can be re-granted via loadRoots()/needs_user_activation.

      // Bind handle to runtime
      bindRuntimeDirectoryHandle(projectId, rootName, handle)

      // Persist handle
      await folderAccessRepo.save({
        projectId,
        rootName,
        handle,
        persistedHandle: handle,
        folderName: rootName,
        status: 'ready',
        createdAt: Date.now(),
        updatedAt: Date.now(),
      })

      // Reload roots
      await get().loadRoots()

      // Invalidate workspace-runtime root map cache so that resolvePath()
      // picks up the new root immediately. Without this, the cached _rootMap
      // (keyed by projectId) keeps serving the pre-addRoot snapshot, so read/
      //write/edit tools fail to resolve paths under the new root until the
      // page is refreshed and the runtime is rebuilt from scratch.
      try {
        const { getWorkspaceManager } = await import('@/opfs')
        ;(await getWorkspaceManager()).invalidateRootMapCache(projectId)
      } catch {
        /* manager not ready yet — resolvePath will lazily rebuild */
      }

      // Sync first root to agent.store (used by some tools as default handle)
      try {
        const { useAgentStore } = await import('./agent.store')
        useAgentStore.setState({
          directoryHandle: handle,
          directoryName: rootName,
        })
      } catch {
        /* ignore */
      }

      // Clear the local file path cache after adding a root.
      get().clearFilePaths()

      toast.success(
        i18nText('projectRoots.rootAdded', `Added folder "${rootName}"`, { name: rootName })
      )
      return true
    },

    adoptPickedRoot: async (name: string, pickId: string, pickedProjectId: string | null) => {
      const projectId = get().activeProjectId
      if (!projectId || !pickId || (pickedProjectId !== null && pickedProjectId !== projectId))
        return false

      // Consume only this handoff; mounted-root records remain untouched.
      let handle: FileSystemDirectoryHandle | null = null
      try {
        handle = await folderAccessRepo.takeParkedHandle(pickId, pickedProjectId, name)
      } catch (error) {
        console.error('[FolderAccessStore] adoptPickedRoot: failed to load picked handle:', error)
      }
      if (!handle) {
        console.warn('[FolderAccessStore] adoptPickedRoot: no handle found for', name)
        return false
      }

      const rootName = handle.name

      // Re-picking the same directory restores its grant without creating
      // a duplicate root. A matching name alone cannot authorize replacement.
      const existingRoots = await getProjectRootRepository().findByProject(projectId)
      const existingRoot = existingRoots.find((r) => r.name === rootName)
      if (existingRoot) {
        const runtimeRoot = get().roots.find((r) => r.id === existingRoot.id)
        const previousHandle =
          runtimeRoot?.handle ??
          runtimeRoot?.persistedHandle ??
          getRuntimeHandlesForProject(projectId).get(rootName) ??
          (await folderAccessRepo.findByProjectAndRoot(projectId, rootName))?.persistedHandle
        let sameDirectory = false
        let identityUnknown = false
        if (previousHandle && (existingRoot.backend ?? 'fsaccess') === 'fsaccess') {
          try {
            const same = await isSameEntryWithDeadline(previousHandle, handle)
            identityUnknown = same === 'timeout'
            sameDirectory = same === true
          } catch {
            /* Cannot establish directory identity; do not replace it. */
          }
        }
        if (!sameDirectory) {
          // A previous handle that cannot answer at all (the field case: the
          // directory is fine, the persisted grant is unrecoverable) can never
          // confirm identity. Refusing here would leave the root permanently
          // dead, which is exactly what the user worked around by deleting the
          // root and adding it again. Accept the explicitly picked replacement,
          // loudly.
          if (identityUnknown) {
            console.warn(
              `[FolderAccessStore] adoptPickedRoot: previous handle for "${rootName}" never answered isSameEntry; accepting the re-picked directory`
            )
          } else {
            toast.error(
              i18nText(
                'projectRoots.rootAlreadyExists',
                `A folder named "${rootName}" already exists`,
                { name: rootName }
              )
            )
            return false
          }
        }
      }

      if (get().activeProjectId !== projectId) return false

      // Same ordering contract as addRoot: SQLite row first, then bind the
      // runtime handle and persist, so a failed create never leaves an
      // orphaned handle.
      try {
        if (!existingRoot)
          await getProjectRootRepository().createRoot({ projectId, name: rootName })
      } catch (createError) {
        console.error('[FolderAccessStore] adoptPickedRoot: createRoot failed:', createError)
        toast.error(
          i18nText('projectRoots.addRootFailed', `Failed to add folder "${rootName}"`, {
            name: rootName,
          })
        )
        return false
      }

      bindRuntimeDirectoryHandle(projectId, rootName, handle)

      try {
        await folderAccessRepo.save({
          projectId,
          rootName,
          handle,
          persistedHandle: handle,
          folderName: rootName,
          status: 'ready',
          createdAt: Date.now(),
          updatedAt: Date.now(),
        })
      } catch (error) {
        console.error('[FolderAccessStore] adoptPickedRoot: persist failed:', error)
      }

      await get().loadRoots()

      try {
        const { useAgentStore } = await import('./agent.store')
        useAgentStore.setState({
          directoryHandle: handle,
          directoryName: rootName,
        })
      } catch {
        /* ignore */
      }

      get().clearFilePaths()

      toast.success(
        existingRoot
          ? i18nText('projectRoots.permissionRestored', 'Folder permission restored')
          : i18nText('projectRoots.rootAdded', `Added folder "${rootName}"`, { name: rootName })
      )
      return true
    },

    pickNativeHostRoot: async () => {
      if (!isNativeHostAvailable()) {
        toast.error(
          i18nText('projectRoots.nativeHostUnavailable', 'Local connection is unavailable')
        )
        return null
      }

      try {
        // The OS picker is project-agnostic: `pick_folder` only mints/dedupes a
        // host-side scope by canonical path, so authorization can happen before
        // the project that will bind it exists (new-project dialog).
        const root = await new NativeHostExecutor().authorizeRoot('')
        if (!root) return null
        return { scopeId: root.id, displayName: root.displayName } satisfies NativeHostPickedRoot
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'unknown error'
        toast.error(
          i18nText(
            'projectRoots.nativeRootAddFailed',
            `Failed to add local connection: ${errorMessage}`,
            { error: errorMessage }
          )
        )
        return null
      }
    },

    bindNativeHostRoot: async (projectId: string, picked: NativeHostPickedRoot) => {
      if (!projectId) return false
      try {
        // Duplicate names are checked against the TARGET project, not whatever
        // project happens to be active (exec's in-flow authorization can bind a
        // project the UI pointer has already left).
        const existingRoots = await getProjectRootRepository().findByProject(projectId)
        if (existingRoots.some((root) => root.name === picked.displayName)) {
          toast.error(
            i18nText(
              'projectRoots.rootAlreadyExists',
              `A folder named "${picked.displayName}" already exists`,
              { name: picked.displayName }
            )
          )
          return false
        }
        // Host-side scopes are GLOBAL: if another project already added this
        // same local folder, the Rust host returns the SAME scope_id (scope.rs
        // add_scope dedupes by canonical path) and we simply create another
        // project binding for it — no extra error handling needed here.
        await getProjectRootRepository().createRoot({
          projectId,
          name: picked.displayName,
          backend: 'native-host',
          scopeId: picked.scopeId,
        })
        // loadRoots() reads the ACTIVE project. When the binding targets another
        // project (new-project dialog before navigation, exec in-flow auth), it
        // would pull the wrong project's roots into state — the target project
        // loads its own roots when it becomes active.
        if (get().activeProjectId === projectId) {
          await get().loadRoots()
        }
        try {
          const { getWorkspaceManager } = await import('@/opfs')
          ;(await getWorkspaceManager()).invalidateRootMapCache(projectId)
        } catch {
          /* manager not ready */
        }
        get().clearFilePaths()
        toast.success(
          i18nText(
            'projectRoots.nativeRootAdded',
            `Added "${picked.displayName}" through local connection`,
            { name: picked.displayName }
          )
        )
        return true
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'unknown error'
        toast.error(
          i18nText(
            'projectRoots.nativeRootAddFailed',
            `Failed to add local connection: ${errorMessage}`,
            { error: errorMessage }
          )
        )
        return false
      }
    },

    addNativeHostRoot: async (projectIdOverride?: string) => {
      // Explicit override wins (e.g. exec's in-flow authorization passes the
      // CONVERSATION's project: the global active-project pointer can change
      // mid-run, and a root bound to the wrong project would be invisible to
      // resolveScopeId). Falls back to the UI pointer for direct user clicks.
      const projectId = projectIdOverride ?? get().activeProjectId
      if (!projectId || !isNativeHostAvailable()) {
        toast.error(
          i18nText('projectRoots.nativeHostUnavailable', 'Local connection is unavailable')
        )
        return false
      }
      const picked = await get().pickNativeHostRoot()
      if (!picked) return false
      return get().bindNativeHostRoot(projectId, picked)
    },

    removeRoot: async (rootId: string) => {
      const projectId = get().activeProjectId
      if (!projectId) return

      const root = get().roots.find((r) => r.id === rootId)
      if (!root) return

      // NOTE: native-host scopes are global on the host side (shared across
      // projects — adding the same local folder from another project reuses
      // the same scope_id), so revoking happens AFTER the local removal below,
      // guarded by a cross-project reference count.

      // A native-host row without scopeId (partial write / migration drift)
      // has nothing to revoke — remove locally and say so.
      if (root.backend === 'native-host' && !root.scopeId) {
        console.warn(
          '[FolderAccessStore] removeRoot: native-host root has no scopeId, removing locally only:',
          root.name
        )
        toast.info(
          i18nText(
            'projectRoots.nativeRootRemovedLocalOnly',
            'Removed this folder from the project (no local-connection authorization to revoke)'
          )
        )
      }

      // Unbind handle
      unbindRuntimeDirectoryHandle(projectId, root.name)

      // Delete from SQLite
      await getProjectRootRepository().deleteRoot(rootId)

      // Drop the pending rows and `.baseline` copies of the removed root FIRST:
      // they describe unsynced edits whose only copy is the OPFS mirror, and
      // deleting the mirror under them turns every `modify` into a "delete" on
      // the next scan (which would hit the real disk files if the same folder
      // is mounted again).
      try {
        const { clearRootPendingState, removeRootMirrorDirs } =
          await import('@/opfs/workspace/root-mirror-cleanup')
        const dropped = await clearRootPendingState(projectId, root.name)
        if (dropped > 0) {
          console.warn(
            `[FolderAccessStore] removeRoot: dropped ${dropped} unsynced change(s) of removed root:`,
            root.name
          )
        }
        await removeRootMirrorDirs(projectId, root.name)
        // The active runtime caches the files index in memory — rebuild it so
        // the OPFS tree drops the removed root's paths right away.
        const { useWorkspaceStore } = await import('./workspace.store')
        const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
        if (activeWorkspaceId) {
          const { getWorkspaceManager } = await import('@/opfs')
          const manager = await getWorkspaceManager()
          const runtime = await manager.getWorkspace(activeWorkspaceId)
          await runtime?.rebuildFilesIndex()
        }
        // Let the pending panel drop the rows discarded above right away.
        await useWorkspaceStore.getState().refreshPendingChanges(true)
        const { useOPFSStore } = await import('./opfs.store')
        await useOPFSStore.getState().refresh()
      } catch (error) {
        console.warn('[FolderAccessStore] removeRoot: failed to clean the OPFS mirror:', error)
      }

      // Revoke the native-host scope only when this was the LAST project
      // binding that scope. Otherwise the scope is still in use by other
      // projects and must stay alive (it is global on the host side).
      // Best-effort only: NEVER abort or fail the local removal because the
      // revoke failed — a scope the host no longer knows (host reinstalled,
      // scopes file lost, or extension/background bridge dead) must not make
      // the root unremovable (the "unknown scope_id" deadlock).
      // Known limitation: this check-then-act is not atomic across concurrent
      // removeRoot calls (two tabs removing the last two bindings of one
      // scope can both observe a remaining binding and both skip the revoke,
      // leaving an orphaned host-side authorization). Accepted for the
      // single-user desktop model; an orphan has no local binding and the
      // next add of the same folder reuses the same scope_id.
      if (root.backend === 'native-host' && root.scopeId) {
        try {
          const allBindings = await getProjectRootRepository().findByScopeId(root.scopeId)
          if (allBindings.length === 0) {
            await new NativeHostExecutor().revokeRoot(projectId, root.scopeId)
            toast.info(
              i18nText(
                'projectRoots.nativeRootScopeRevoked',
                'Local-connection authorization revoked for this folder (no other project was using it)'
              )
            )
          } else {
            toast.info(
              i18nText(
                'projectRoots.nativeRootScopeStillShared',
                'Removed this folder from the project. Its local-connection authorization is kept because {count} other project(s) still use it.',
                { count: allBindings.length }
              )
            )
          }
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : 'unknown error'
          console.warn(
            '[FolderAccessStore] removeRoot: revokeRoot failed, continuing with local removal:',
            errorMessage
          )
          toast.warning(
            i18nText(
              'projectRoots.nativeRootRevokeFailedRemovedLocally',
              'Removed this folder from the project, but revoking its local-connection authorization failed: {error}',
              { error: errorMessage }
            )
          )
        }
      }

      // Invalidate workspace-runtime root map cache (same rationale as addRoot).
      try {
        const { getWorkspaceManager } = await import('@/opfs')
        ;(await getWorkspaceManager()).invalidateRootMapCache(projectId)
      } catch {
        /* manager not ready yet */
      }

      // Delete handle record
      await folderAccessRepo.deleteByProjectAndRoot(projectId, root.name)

      // If this was the default root, promote another as default
      if (root.isDefault) {
        const remaining = get().roots.filter((r) => r.id !== rootId)
        if (remaining.length > 0) {
          await getProjectRootRepository().setDefaultRoot(projectId, remaining[0].id)
        }
      }

      // Reload roots
      await get().loadRoots()

      // Sync to agent.store: use first remaining root's handle
      try {
        const { useAgentStore } = await import('./agent.store')
        const remaining = get().roots
        if (remaining.length > 0 && remaining[0].handle) {
          useAgentStore.setState({
            directoryHandle: remaining[0].handle,
            directoryName: remaining[0].name,
          })
        } else {
          useAgentStore.setState({
            directoryHandle: null,
            directoryName: null,
          })
        }
      } catch {
        /* ignore */
      }

      // Clear the local file path cache after removing a root.
      get().clearFilePaths()

      toast.success(
        i18nText('projectRoots.rootRemoved', `Removed folder "${root.name}"`, { name: root.name })
      )
    },

    setDefaultRoot: async (rootId: string) => {
      const projectId = get().activeProjectId
      if (!projectId) return

      await getProjectRootRepository().setDefaultRoot(projectId, rootId)

      // Reload roots
      await get().loadRoots()
    },

    toggleReadOnly: async (rootId: string) => {
      const root = get().roots.find((r) => r.id === rootId)
      if (!root) return

      const dbRoot = await getProjectRootRepository().findById(rootId)
      if (!dbRoot) return
      await getProjectRootRepository().updateRoot({
        ...dbRoot,
        readOnly: !dbRoot.readOnly,
      })
      await get().loadRoots()
    },
  }))
)

/**
 * Background hydration for the non-blocking activation path.
 *
 * Project activation calls `setActiveProject(id, { awaitHydration: false })` so
 * entering a project never waits for a folder permission probe (issue #316). The
 * work still has to happen: this runs it after the UI is free.
 *
 * Generation-guarded — a switch that lands while a probe is in flight must win,
 * so a superseded run stops before publishing roots for a project the user has
 * already left. Failures are logged, never thrown: this task has no caller.
 */
let hydrationGeneration = 0

function runHydrationInBackground(
  projectId: string,
  at: () => number,
  reason: 'activation' | 'same-project'
): void {
  const generation = ++hydrationGeneration
  const superseded = () => generation !== hydrationGeneration

  void (async () => {
    try {
      if (reason === 'activation') {
        await useFolderAccessStore.getState().hydrateProject(projectId)
        if (superseded()) {
          if (DEV) {
            console.log('[FolderAccessActivation] background hydration superseded', {
              projectId,
              stage: 'hydrateProject',
              atMs: at(),
            })
          }
          return
        }
        if (DEV) {
          console.log('[FolderAccessActivation] background hydrateProject done', {
            projectId,
            atMs: at(),
          })
        }
      }

      if (superseded()) return
      await useFolderAccessStore.getState().loadRoots()
      if (DEV) {
        console.log('[FolderAccessActivation] background loadRoots done', { projectId, atMs: at() })
      }
    } catch (error) {
      console.warn('[FolderAccessActivation] background hydration failed:', error)
    }
  })()
}
