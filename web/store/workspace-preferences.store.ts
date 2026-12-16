/**
 * Workspace Preferences Store - manages UI layout and user preferences.
 *
 * Persists to localStorage using zustand persist middleware.
 * Handles panel sizes, active panels, and display settings.
 */

import { create } from 'zustand'
import { createJSONStorage, persist, type StateStorage } from 'zustand/middleware'
import { immer } from 'zustand/middleware/immer'
import { enableMapSet } from 'immer'
import { useWorkspaceStore } from './workspace.store'

// Enable Immer Map/Set support
enableMapSet()

/**
 * Panel size configuration
 */
export interface PanelSizes {
  sidebarWidth: number // px
  conversationRatio: number // percentage
  previewRatio: number // percentage
}

/**
 * Panel state configuration
 */
export interface PanelState {
  sidebarCollapsed: boolean
  activeResourceTab: 'files' | 'plugins' | 'changes'
  toolsPanelOpen: boolean
  skillsManagerOpen: boolean
  quickActionsOpen: boolean
  /**
   * One-shot "open Settings" request for cross-page entry points (e.g.
   * /skill-install's gateway-disabled login view): the flag is armed
   * BEFORE navigating to a project workspace, and WorkspaceLayout — the
   * SettingsDialog host, mounted only on /projects/:projectId/** —
   * consumes it on mount (open on the LLM tab, then clear). Mirrors the
   * `skillsManagerOpen` request mechanism.
   */
  settingsOpenRequest: boolean
}

/**
 * Display preferences
 */
export interface DisplayPreferences {
  fontSize: 'small' | 'medium' | 'large'
  showLineNumbers: boolean
  wordWrap: boolean
  showMiniMap: boolean
}

/**
 * How pending OPFS changes reach the real disk.
 *
 * - `confirm` — the user approves every flush (and always approves deletions).
 * - `direct`  — the agent may commit changes on its own; deletions still ask.
 *
 * Named after what it decides. It used to be `autoApplyOnRunComplete`, back when
 * a run-end hook applied changes automatically; that hook is gone (sync-to-disk
 * is the only commit point), so the name described a mechanism that no longer
 * exists.
 */
export type DiskWritePolicy = 'confirm' | 'direct'

/**
 * Complete workspace preferences
 */
export interface WorkspacePreferences {
  panelSizes: PanelSizes
  panelState: PanelState
  display: DisplayPreferences
  onboardingCompleted: boolean
  /** Agent execution mode per workspace: 'plan' (read-only) or 'act' (full access) */
  agentMode: 'plan' | 'act'
  /** Persisted mode map keyed by workspace ID */
  agentModeByWorkspace: Record<string, 'plan' | 'act'>
  /** Agent identity selected for each conversation, independent of the open tab. */
  agentIdByWorkspace: Record<string, string>
  /** Disk-write policy of the open workspace (mirror of the map below). */
  diskWritePolicy: DiskWritePolicy
  /** Persisted disk-write policy keyed by workspace ID. Missing = 'confirm'. */
  diskWritePolicyByWorkspace: Record<string, DiskWritePolicy>
  /** Pinned workspace IDs — pinned items show at top of sidebar */
  pinnedWorkspaceIds: string[]
  /** File preview display mode: 'split' = side-by-side with conversation (default), 'overlay' = full-width drawer on top */
  filePreviewMode: 'split' | 'overlay'
  /** User dismissed the input-area "generate image" quick chip — persistently remembered. */
  imageGenChipDismissed: boolean
}

/**
 * Default preferences
 */
const DEFAULT_PREFERENCES: WorkspacePreferences = {
  panelSizes: {
    sidebarWidth: 260,
    conversationRatio: 50,
    previewRatio: 38,
  },
  panelState: {
    sidebarCollapsed: false,
    activeResourceTab: 'files',
    toolsPanelOpen: false,
    skillsManagerOpen: false,
    quickActionsOpen: false,
    settingsOpenRequest: false,
  },
  display: {
    fontSize: 'medium',
    showLineNumbers: true,
    wordWrap: false,
    showMiniMap: true,
  },
  onboardingCompleted: false,
  agentMode: 'act',
  agentModeByWorkspace: {},
  agentIdByWorkspace: {},
  diskWritePolicy: 'confirm',
  diskWritePolicyByWorkspace: {},
  pinnedWorkspaceIds: [],
  filePreviewMode: 'split',
  imageGenChipDismissed: false,
}

/**
 * Workspace preferences store state
 */
interface WorkspacePreferencesState extends WorkspacePreferences {
  setWorkspaceAgentId: (workspaceId: string, agentId: string) => void
  /** Forget the conversation-scoped Agent selection (conversation deleted). */
  clearWorkspaceAgentId: (workspaceId: string) => void
  // Panel sizes actions
  setSidebarWidth: (width: number) => void
  setConversationRatio: (ratio: number) => void
  setPreviewRatio: (ratio: number) => void
  resetPanelSizes: () => void

  // Panel state actions
  setSidebarCollapsed: (collapsed: boolean) => void
  setActiveResourceTab: (tab: 'files' | 'plugins' | 'changes') => void
  setToolsPanelOpen: (open: boolean) => void
  setSkillsManagerOpen: (open: boolean) => void
  setSettingsOpenRequest: (open: boolean) => void
  setQuickActionsOpen: (open: boolean) => void

  // Display preferences actions
  setFontSize: (size: 'small' | 'medium' | 'large') => void
  setShowLineNumbers: (show: boolean) => void
  setWordWrap: (wrap: boolean) => void
  setShowMiniMap: (show: boolean) => void

  // Onboarding actions
  setOnboardingCompleted: (completed: boolean) => void

  // Agent mode actions
  setAgentMode: (mode: 'plan' | 'act') => void
  /**
   * Write ONE conversation's mode. The open-tab mirror (`agentMode`) only
   * follows when that conversation is the active one, so a run that switches its
   * own mode in a background conversation can never relabel the UI.
   */
  setAgentModeForWorkspace: (mode: 'plan' | 'act', workspaceId: string) => void
  syncAgentModeForWorkspace: (workspaceId: string | null) => void

  // Disk-write policy (who decides when pending changes reach the real disk)
  setDiskWritePolicy: (policy: DiskWritePolicy) => void
  /** Write ONE workspace's policy, regardless of which conversation is open. */
  setDiskWritePolicyForWorkspace: (policy: DiskWritePolicy, workspaceId: string) => void
  syncDiskWritePolicyForWorkspace: (workspaceId: string | null) => void

  // Pinned workspaces actions
  setPinnedWorkspaceIds: (ids: string[]) => void

  // File preview mode actions
  setFilePreviewMode: (mode: 'split' | 'overlay') => void

  // Quick-chip dismissal (image generation)
  setImageGenChipDismissed: (dismissed: boolean) => void

  // Reset actions
  resetAll: () => void
  resetToDefaults: () => void
}

/**
 * Storage stand-in for the server pass (prerender), where `localStorage` does
 * not exist. zustand's persist middleware warns on every update when its
 * storage is unavailable; this keeps the build log clean.
 */
const serverNoopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}

export const useWorkspacePreferencesStore = create<WorkspacePreferencesState>()(
  persist(
    immer((set) => ({
      ...DEFAULT_PREFERENCES,
      setWorkspaceAgentId: (workspaceId, agentId) =>
        set((state) => { state.agentIdByWorkspace[workspaceId] = agentId }),

      // Deleted conversations have no reopening path — their persisted Agent
      // selection would otherwise stay in local storage forever and re-apply
      // if a new conversation ever reuses the id (same lifecycle rule as the
      // session-allow/yolo grants cleared in deleteConversation).
      clearWorkspaceAgentId: (workspaceId) =>
        set((state) => { delete state.agentIdByWorkspace[workspaceId] }),

      // Panel sizes actions (rounded to integers — drag gestures produce floats)
      setSidebarWidth: (width) =>
        set((state) => {
          state.panelSizes.sidebarWidth = Math.round(Math.max(200, Math.min(400, width)))
        }),

      setConversationRatio: (ratio) =>
        set((state) => {
          state.panelSizes.conversationRatio = Math.round(Math.max(20, Math.min(80, ratio)))
        }),

      setPreviewRatio: (ratio) =>
        set((state) => {
          state.panelSizes.previewRatio = Math.round(Math.max(30, Math.min(80, ratio)))
        }),

      resetPanelSizes: () =>
        set((state) => {
          state.panelSizes = { ...DEFAULT_PREFERENCES.panelSizes }
        }),

      // Panel state actions
      setSidebarCollapsed: (collapsed) =>
        set((state) => {
          state.panelState.sidebarCollapsed = collapsed
        }),

      setActiveResourceTab: (tab) =>
        set((state) => {
          state.panelState.activeResourceTab = tab
        }),

      setToolsPanelOpen: (open) =>
        set((state) => {
          state.panelState.toolsPanelOpen = open
        }),

      setSkillsManagerOpen: (open) =>
        set((state) => {
          state.panelState.skillsManagerOpen = open
        }),

      setSettingsOpenRequest: (open) =>
        set((state) => {
          state.panelState.settingsOpenRequest = open
        }),

      setQuickActionsOpen: (open) =>
        set((state) => {
          state.panelState.quickActionsOpen = open
        }),

      // Display preferences actions
      setFontSize: (size) =>
        set((state) => {
          state.display.fontSize = size
        }),

      setShowLineNumbers: (show) =>
        set((state) => {
          state.display.showLineNumbers = show
        }),

      setWordWrap: (wrap) =>
        set((state) => {
          state.display.wordWrap = wrap
        }),

      setShowMiniMap: (show) =>
        set((state) => {
          state.display.showMiniMap = show
        }),

      // Onboarding actions
      setOnboardingCompleted: (completed) =>
        set((state) => {
          state.onboardingCompleted = completed
        }),

      // Agent mode actions
      setAgentMode: (mode) =>
        set((state) => {
          const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
          state.agentMode = mode
          if (workspaceId) {
            state.agentModeByWorkspace[workspaceId] = mode
          }
        }),

      setAgentModeForWorkspace: (mode, workspaceId) =>
        set((state) => {
          state.agentModeByWorkspace[workspaceId] = mode
          if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) {
            state.agentMode = mode
          }
        }),

      syncAgentModeForWorkspace: (workspaceId) =>
        set((state) => {
          const hasMappedWorkspaceMode = workspaceId ? state.agentModeByWorkspace[workspaceId] !== undefined : false
          const hasLegacyGlobalModeOnly =
            Object.keys(state.agentModeByWorkspace).length === 0 &&
            state.agentMode !== DEFAULT_PREFERENCES.agentMode

          // One-time migration for users upgrading from global mode storage:
          // bind legacy mode to the first active workspace we observe.
          if (workspaceId && !hasMappedWorkspaceMode && hasLegacyGlobalModeOnly) {
            state.agentModeByWorkspace[workspaceId] = state.agentMode
          }

          state.agentMode = workspaceId
            ? state.agentModeByWorkspace[workspaceId] ?? DEFAULT_PREFERENCES.agentMode
            : DEFAULT_PREFERENCES.agentMode
        }),

      // Disk-write policy
      setDiskWritePolicy: (policy) =>
        set((state) => {
          state.diskWritePolicy = policy
          const workspaceId = useWorkspaceStore.getState().activeWorkspaceId
          if (workspaceId) {
            state.diskWritePolicyByWorkspace[workspaceId] = policy
          }
        }),

      setDiskWritePolicyForWorkspace: (policy, workspaceId) =>
        set((state) => {
          state.diskWritePolicyByWorkspace[workspaceId] = policy
          // The open-tab mirror only follows the workspace it mirrors
          // (same rule as agentMode): a background conversation changing its own
          // policy must never relabel the UI of the conversation in front of you.
          if (useWorkspaceStore.getState().activeWorkspaceId === workspaceId) {
            state.diskWritePolicy = policy
          }
        }),

      syncDiskWritePolicyForWorkspace: (workspaceId) =>
        set((state) => {
          state.diskWritePolicy = workspaceId
            ? state.diskWritePolicyByWorkspace[workspaceId] ?? DEFAULT_PREFERENCES.diskWritePolicy
            : DEFAULT_PREFERENCES.diskWritePolicy
        }),

      // Pinned workspaces actions
      setPinnedWorkspaceIds: (ids) =>
        set((state) => {
          state.pinnedWorkspaceIds = ids
        }),

      // File preview mode actions
      setFilePreviewMode: (mode) =>
        set((state) => {
          state.filePreviewMode = mode
        }),

      // Quick-chip dismissal (image generation)
      setImageGenChipDismissed: (dismissed) =>
        set((state) => {
          state.imageGenChipDismissed = dismissed
        }),

      // Reset actions
      resetAll: () =>
        set((state) => {
          Object.assign(state, DEFAULT_PREFERENCES)
        }),

      resetToDefaults: () =>
        set((state) => {
          state.panelSizes = { ...DEFAULT_PREFERENCES.panelSizes }
          state.display = { ...DEFAULT_PREFERENCES.display }
        }),
    })),
    {
      name: 'bfosa-workspace-preferences',
      // Prerendering evaluates this store in Node, where localStorage does not
      // exist; zustand's persist middleware then warns "Unable to update item …
      // the given storage is currently unavailable" on every update. A no-op
      // storage keeps the server pass silent — nothing persists there anyway.
      storage: createJSONStorage(() =>
        typeof window === 'undefined' ? serverNoopStorage : window.localStorage
      ),
      // v8: renamed the run-end auto-apply flag to a disk-write policy. The old
      // boolean meant "apply without asking" → maps to 'direct' / 'confirm'.
      version: 8,
      partialize: (state) => ({
        panelSizes: state.panelSizes,
        // A pending one-shot open request must not outlive the page: persisting it
        // would reopen Settings on the next mount if the tab closes before the
        // consumer clears it.
        panelState: { ...state.panelState, settingsOpenRequest: false },
        display: state.display,
        onboardingCompleted: state.onboardingCompleted,
        agentMode: state.agentMode,
        agentModeByWorkspace: state.agentModeByWorkspace,
        agentIdByWorkspace: state.agentIdByWorkspace,
        diskWritePolicy: state.diskWritePolicy,
        diskWritePolicyByWorkspace: state.diskWritePolicyByWorkspace,
        pinnedWorkspaceIds: state.pinnedWorkspaceIds,
        filePreviewMode: state.filePreviewMode,
        imageGenChipDismissed: state.imageGenChipDismissed,
      }),
      migrate: (persistedState) => {
        const state = (persistedState || {}) as Partial<WorkspacePreferences>
        // v7: legacy drag gestures may have persisted fractional panel sizes — normalize to integers
        const panelSizes = state.panelSizes
          ? {
              sidebarWidth: Math.round(state.panelSizes.sidebarWidth),
              conversationRatio: Math.round(state.panelSizes.conversationRatio),
              previewRatio: Math.round(state.panelSizes.previewRatio),
            }
          : DEFAULT_PREFERENCES.panelSizes
        // A one-shot open request from an older build must not survive hydration.
        const panelState = {
          ...(state.panelState || DEFAULT_PREFERENCES.panelState),
          settingsOpenRequest: false,
        }
        // v8 migration: the pre-rename boolean (true = "apply without asking")
        // becomes the equivalent policy instead of being dropped — a user who had
        // picked "直接保存" must not silently land back on "保存前问我".
        const legacy = state as Partial<WorkspacePreferences> & {
          autoApplyOnRunComplete?: boolean
          autoApplyOnRunCompleteByWorkspace?: Record<string, boolean>
        }
        const toPolicy = (enabled: boolean | undefined): DiskWritePolicy | undefined =>
          enabled === undefined ? undefined : enabled ? 'direct' : 'confirm'
        const legacyGlobalPolicy = toPolicy(legacy.autoApplyOnRunComplete)
        const migratedByWorkspace: Record<string, DiskWritePolicy> = {
          ...(state.diskWritePolicyByWorkspace || {}),
        }
        for (const [workspaceId, enabled] of Object.entries(
          legacy.autoApplyOnRunCompleteByWorkspace || {}
        )) {
          if (migratedByWorkspace[workspaceId] === undefined) {
            const policy = toPolicy(enabled)
            if (policy) migratedByWorkspace[workspaceId] = policy
          }
        }
        return {
          ...DEFAULT_PREFERENCES,
          ...state,
          panelSizes,
          panelState,
          agentModeByWorkspace: state.agentModeByWorkspace || {},
          agentIdByWorkspace: state.agentIdByWorkspace || {},
          diskWritePolicyByWorkspace: migratedByWorkspace,
          diskWritePolicy:
            state.diskWritePolicy ?? legacyGlobalPolicy ?? DEFAULT_PREFERENCES.diskWritePolicy,
          pinnedWorkspaceIds: (state as Record<string, unknown>).pinnedWorkspaceIds as string[] || [],
          filePreviewMode: state.filePreviewMode || 'split',
        }
      },
    }
  )
)

// Export types
export type { WorkspacePreferencesState }

// =============================================================================
// Agent Mode helpers - workspace-aware mode management
// =============================================================================

/**
 * Get the current workspace's agent mode.
 * Reads from workspace store to get activeWorkspaceId.
 */
export function getCurrentWorkspaceAgentMode(): 'plan' | 'act' {
  const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
  const state = useWorkspacePreferencesStore.getState()
  if (!activeWorkspaceId) {
    return DEFAULT_PREFERENCES.agentMode
  }
  return state.agentModeByWorkspace[activeWorkspaceId] ?? DEFAULT_PREFERENCES.agentMode
}

/**
 * Set the current workspace's agent mode.
 * Reads from workspace store to identify the active workspace.
 *
 * UI only. Anything that runs on behalf of a specific conversation (an agent
 * loop, a subagent, an externally dispatched run) must use
 * `getAgentModeForWorkspace` / `setAgentModeForWorkspace` instead: the active
 * workspace is whatever tab the user happens to be looking at, which is not
 * necessarily the conversation the work belongs to.
 */
export function setCurrentWorkspaceAgentMode(mode: 'plan' | 'act'): void {
  useWorkspacePreferencesStore.getState().setAgentMode(mode)
}

/**
 * Get the agent mode OWNED BY one conversation, independent of the open tab.
 *
 * A running agent loop resolves its mode boundary through this. Reading
 * `getCurrentWorkspaceAgentMode()` from a loop instead lets a mode switch in a
 * *different* conversation reach into it: with conversation B set to Act, a
 * Plan run in conversation A could execute write tools, and with B set to Plan a
 * running Act run in A suddenly had its write tools rejected mid-turn.
 *
 * Missing workspace: `DEFAULT_PREFERENCES.agentMode`, the same default a
 * never-touched conversation resolves to.
 */
export function getAgentModeForWorkspace(
  workspaceId: string | null | undefined
): 'plan' | 'act' {
  if (!workspaceId) return DEFAULT_PREFERENCES.agentMode
  const state = useWorkspacePreferencesStore.getState()
  return state.agentModeByWorkspace[workspaceId] ?? DEFAULT_PREFERENCES.agentMode
}

/**
 * Set one conversation's agent mode, regardless of which conversation is open.
 * Omitted workspace keeps the legacy UI behaviour (the active conversation).
 */
export function setAgentModeForWorkspace(
  mode: 'plan' | 'act',
  workspaceId: string | null | undefined
): void {
  const store = useWorkspacePreferencesStore.getState()
  if (!workspaceId) {
    store.setAgentMode(mode)
    return
  }
  store.setAgentModeForWorkspace(mode, workspaceId)
}

/**
 * The disk-write policy of one workspace. A workspace with no explicit entry is
 * 'confirm' — the strict reading, because "nobody chose" must never mean
 * "write to the user's disk without asking".
 */
export function getDiskWritePolicy(workspaceId?: string | null): DiskWritePolicy {
  if (!workspaceId) return DEFAULT_PREFERENCES.diskWritePolicy
  const state = useWorkspacePreferencesStore.getState()
  return state.diskWritePolicyByWorkspace[workspaceId] ?? DEFAULT_PREFERENCES.diskWritePolicy
}

/**
 * Does this workspace require the user's approval before pending changes reach
 * the real disk? Disk-writing tools use this to decide whether they must stay
 * interactive — see policy-engine's `requiresExplicitApproval`.
 */
export function isConfirmWritePolicy(workspaceId?: string | null): boolean {
  return getDiskWritePolicy(workspaceId) === 'confirm'
}

// Keep current UI mode in sync with active workspace changes.
// Lazy-init to avoid TDZ from circular dependency with workspace.store.ts:
// workspace-preferences.store → (static import) → workspace.store
// workspace.store → (dynamic import) → workspace-preferences.store
// If we eagerly subscribe at module load, useWorkspaceStore may not yet be initialized.
let workspaceModeSyncInitialized = false
function ensureWorkspaceModeSync() {
  if (workspaceModeSyncInitialized) return
  workspaceModeSyncInitialized = true

  useWorkspaceStore.subscribe((state, prevState) => {
    if (state.activeWorkspaceId === prevState.activeWorkspaceId) return
    const preferences = useWorkspacePreferencesStore.getState()
    preferences.syncAgentModeForWorkspace(state.activeWorkspaceId)
    preferences.syncDiskWritePolicyForWorkspace(state.activeWorkspaceId)
  })

  const preferences = useWorkspacePreferencesStore.getState()
  const activeWorkspaceId = useWorkspaceStore.getState().activeWorkspaceId
  preferences.syncAgentModeForWorkspace(activeWorkspaceId)
  preferences.syncDiskWritePolicyForWorkspace(activeWorkspaceId)
}

// Defer sync setup to the next microtask so the module graph finishes
// initializing first. This breaks the synchronous TDZ reference.
queueMicrotask(() => ensureWorkspaceModeSync())
