/**
 * Regression test for issue #594: the file preview (drawer / split panel)
 * must not survive a conversation switch or a new conversation.
 *
 * WorkspaceLayout is intentionally kept mounted across conversation changes
 * (issue #141), so its component-local preview state would otherwise keep
 * showing the previous conversation's file. The contract: when
 * `activeConversationId` changes, the preview closes; a file selected AFTER
 * the switch still opens.
 */

import { describe, expect, it, vi, beforeEach } from 'vitest'
import React from 'react'
import { render } from '@testing-library/react'
import { WorkspaceLayout } from '@/components/layout/WorkspaceLayout'
import * as conversationStoreModule from '@/store/conversation.store'
import * as conversationContextModule from '@/store/conversation-context.store'

// Test-only extras exported by the vi.mock factories below (absent from the
// real modules, hence the casts).
interface TestConversationState {
  activeConversationId: string | null
  conversations: Array<{ id: string }>
}
interface TestCtxState {
  filePreviewRequestSeq: number
  filePreviewRequestPath: string | null
}
const conversationState = (
  conversationStoreModule as unknown as {
    __testConversationState: TestConversationState
  }
).__testConversationState
const ctxState = (
  conversationContextModule as unknown as {
    __testCtxState: TestCtxState
  }
).__testCtxState

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/projects',
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock('@/components/layout/TopBar', () => ({ TopBar: () => null }))
vi.mock('@/components/layout/Sidebar', () => ({
  Sidebar: () => React.createElement('div', { 'data-testid': 'project-sidebar' }),
}))
vi.mock('@/components/layout/FolderPermissionBanner', () => ({
  FolderPermissionBanner: () => null,
}))
vi.mock('@/components/agent/ConversationView', () => ({ ConversationView: () => null }))
vi.mock('@/components/agent/AgentProfileDrawer', () => ({ AgentProfileDrawer: () => null }))
// Stub that EXPOSES the selected file path — the assertions read it.
vi.mock('@/components/file-viewer/FilePreview', () => ({
  FilePreview: (props: { filePath?: string | null }) =>
    React.createElement('div', {
      'data-testid': 'file-preview',
      'data-file': props.filePath ?? '',
    }),
}))
vi.mock('@/components/WelcomeScreen', () => ({ WelcomeScreen: () => null }))
vi.mock('@/components/sync', () => ({
  SyncPreviewPanel: () => null,
  SharedSyncDialogs: () => null,
}))
vi.mock('@/components/ui/drawer', () => ({
  Drawer: (props: { open?: boolean; children?: React.ReactNode }) =>
    props.open ? React.createElement('div', null, props.children) : null,
}))
vi.mock('@/components/tools', () => ({
  ToolsPanel: () => null,
  QuickActionsPanel: () => null,
}))
vi.mock('@/components/workspace', () => ({
  CommandPalette: () => null,
  KeyboardShortcutsHelp: () => null,
  GoToFileDialog: () => null,
  buildEnhancedCommands: () => [],
}))
vi.mock('@/components/export', () => ({
  ExportPanel: () => null,
  useExport: () => ({
    isExportPanelOpen: false,
    exportData: null,
    exportFilename: 'export',
    closeExport: vi.fn(),
  }),
}))
vi.mock('@/components/extension', () => ({
  ExtensionBanner: () => null,
  ExtensionOutdatedBanner: () => null,
}))
vi.mock('@/components/mcp', () => ({ MCPSettingsDialog: () => null }))
vi.mock('@/components/settings/SettingsDialog', () => ({ SettingsDialog: () => null }))
vi.mock('@/components/schedule/ScheduleDrawer', () => ({ ScheduleDrawer: () => null }))
vi.mock('@/components/skills/SkillsManager', () => ({
  SkillsManager: () => null,
}))
vi.mock('@/components/search/MessageSearchPanel', () => ({
  MessageSearchPanel: () => null,
}))

vi.mock('@/components/mobile/useMobile', () => ({ useMobile: () => false }))
vi.mock('@/hooks/useUnloadGuard', () => ({ useUnloadGuard: () => undefined }))
vi.mock('@/i18n', () => ({
  useT: () => (key: string) => key,
  useLocale: () => ['en-US', vi.fn()] as const,
}))
vi.mock('@/lib/extension-distribution', () => ({
  isMobileDeviceForExtension: () => false,
}))
vi.mock('@/skills/skill-scanner', () => ({
  scanProjectSkills: vi.fn(async () => ({ skills: [], resources: [], errors: [] })),
  syncResourcesToOPFS: vi.fn(async () => {}),
  syncProjectSkillsToActiveWorkspace: vi.fn(async () => {}),
}))
vi.mock('@/skills/skill-manager', () => ({
  getSkillManager: () => ({
    clearProjectSkills: vi.fn(),
    setProjectSkills: vi.fn(),
  }),
}))
vi.mock('@/opfs', () => ({
  getWorkspaceManager: async () => ({ getWorkspace: async () => null }),
}))
vi.mock('@/native-fs/directory-handle-manager', () => ({
  getRuntimeHandlesForProject: () => new Set<string>(),
}))
vi.mock('@/services/schedule-heartbeat', () => ({
  startHeartbeat: vi.fn(),
  stopHeartbeat: vi.fn(),
}))
vi.mock('@/store/schedule.store', () => ({
  useScheduleStore: { getState: () => ({ refresh: vi.fn() }) },
}))
vi.mock('@/python/api', () => ({
  pythonExecutor: { warmup: vi.fn() },
}))

vi.mock('@/store/conversation.store', () => {
  const conversationState = {
    activeConversationId: 'conv-1' as string | null,
    conversations: [{ id: 'conv-1' }] as Array<{ id: string }>,
    loaded: true,
    loadError: null as string | null,
    loadFromDB: vi.fn(async () => {}),
    createNew: vi.fn(() => ({ id: 'conv-new' })),
    setActive: vi.fn(async () => {}),
  }
  const useConversationStoreMock = ((selector?: (s: typeof conversationState) => unknown) =>
    selector
      ? selector(conversationState)
      : {
          ...conversationState,
        }) as unknown as typeof import('@/store/conversation.store').useConversationStore
  ;(useConversationStoreMock as unknown as { getState: () => typeof conversationState }).getState =
    () => conversationState
  return {
    useConversationStore: useConversationStoreMock,
    // test-only extra export so the assertions can mutate the state
    __testConversationState: conversationState,
  }
})

vi.mock('@/store/asset.store', () => {
  const assetState = { pendingAssets: [] as Array<{ name: string }> }
  const useAssetStoreMock = ((selector?: (s: typeof assetState) => unknown) =>
    selector
      ? selector(assetState)
      : { ...assetState }) as unknown as typeof import('@/store/asset.store').useAssetStore
  ;(useAssetStoreMock as unknown as { getState: () => typeof assetState }).getState = () =>
    assetState
  return { useAssetStore: useAssetStoreMock }
})

vi.mock('@/store/flow.store', () => {
  const flowState = { setPanelOpen: vi.fn() }
  const useFlowStoreMock = ((selector?: (s: typeof flowState) => unknown) =>
    selector
      ? selector(flowState)
      : { ...flowState }) as unknown as typeof import('@/store/flow.store').useFlowStore
  ;(useFlowStoreMock as unknown as { getState: () => typeof flowState }).getState = () => flowState
  return { useFlowStore: useFlowStoreMock }
})

vi.mock('@/store/agent.store', () => {
  const agentState = { directoryHandle: null as FileSystemDirectoryHandle | null }
  const useAgentStoreMock = ((selector?: (s: typeof agentState) => unknown) =>
    selector
      ? selector(agentState)
      : { ...agentState }) as unknown as typeof import('@/store/agent.store').useAgentStore
  ;(useAgentStoreMock as unknown as { getState: () => typeof agentState }).getState = () =>
    agentState
  return { useAgentStore: useAgentStoreMock }
})

vi.mock('@/store/project.store', () => {
  const projectState = { activeProjectId: null as string | null, isLoading: false }
  const useProjectStoreMock = ((selector?: (s: typeof projectState) => unknown) =>
    selector
      ? selector(projectState)
      : { ...projectState }) as unknown as typeof import('@/store/project.store').useProjectStore
  ;(useProjectStoreMock as unknown as { getState: () => typeof projectState }).getState = () =>
    projectState
  return { useProjectStore: useProjectStoreMock }
})

vi.mock('@/store/settings.store', () => {
  const settingsState = {
    providerType: 'openai' as string,
    modelName: 'gpt-test' as string,
    syncModelForWorkspace: vi.fn(),
    ensureValidModelSelection: vi.fn(),
    saveModelOverrideForWorkspace: vi.fn(),
    getAvailableProviders: vi.fn(async () => []),
  }
  const useSettingsStoreMock = ((selector?: (s: typeof settingsState) => unknown) =>
    selector
      ? selector(settingsState)
      : { ...settingsState }) as unknown as typeof import('@/store/settings.store').useSettingsStore
  ;(useSettingsStoreMock as unknown as { getState: () => typeof settingsState }).getState = () =>
    settingsState
  return { useSettingsStore: useSettingsStoreMock }
})

vi.mock('@/store/conversation-context.store', () => {
  const ctxState = {
    initialized: true,
    showPreview: false,
    hidePreviewPanel: vi.fn(),
    filePreviewRequestSeq: 0,
    filePreviewRequestPath: null as string | null,
  }
  const useConversationContextStoreMock = ((selector?: (s: typeof ctxState) => unknown) =>
    selector
      ? selector(ctxState)
      : {
          ...ctxState,
        }) as unknown as typeof import('@/store/conversation-context.store').useConversationContextStore
  ;(useConversationContextStoreMock as unknown as { getState: () => typeof ctxState }).getState =
    () => ctxState
  return {
    useConversationContextStore: useConversationContextStoreMock,
    // test-only extra export so the assertions can mutate the state
    __testCtxState: ctxState,
  }
})

vi.mock('@/store/agent-profile.store', () => {
  const profileState = { isOpen: false, close: vi.fn() }
  const useAgentProfileStoreMock = ((selector?: (s: typeof profileState) => unknown) =>
    selector
      ? selector(profileState)
      : {
          ...profileState,
        }) as unknown as typeof import('@/store/agent-profile.store').useAgentProfileStore
  ;(useAgentProfileStoreMock as unknown as { getState: () => typeof profileState }).getState = () =>
    profileState
  return { useAgentProfileStore: useAgentProfileStoreMock }
})

vi.mock('@/store/yolo-mode.store', () => {
  const yoloState = { yoloByConversation: {} as Record<string, boolean>, setYolo: vi.fn() }
  const useYoloModeStoreMock = ((selector?: (s: typeof yoloState) => unknown) =>
    selector
      ? selector(yoloState)
      : { ...yoloState }) as unknown as typeof import('@/store/yolo-mode.store').useYoloModeStore
  ;(useYoloModeStoreMock as unknown as { getState: () => typeof yoloState }).getState = () =>
    yoloState
  return { useYoloModeStore: useYoloModeStoreMock, YOLO_WELCOME_SENTINEL: '__welcome__' }
})

vi.mock('@/store/page-action-session.store', () => {
  const pageActionState = { pageActionYolo: false }
  const usePageActionSessionStoreMock = ((selector?: (s: typeof pageActionState) => unknown) =>
    selector
      ? selector(pageActionState)
      : {
          ...pageActionState,
        }) as unknown as typeof import('@/store/page-action-session.store').usePageActionSessionStore
  ;(
    usePageActionSessionStoreMock as unknown as { getState: () => typeof pageActionState }
  ).getState = () => pageActionState
  return { usePageActionSessionStore: usePageActionSessionStoreMock }
})

vi.mock('@/store/skills.store', () => {
  const skillsState = { skillsScanVersion: 0, loaded: true, loadSkills: vi.fn(async () => {}) }
  const useSkillsStoreMock = ((selector?: (s: typeof skillsState) => unknown) =>
    selector
      ? selector(skillsState)
      : { ...skillsState }) as unknown as typeof import('@/store/skills.store').useSkillsStore
  ;(useSkillsStoreMock as unknown as { getState: () => typeof skillsState }).getState = () =>
    skillsState
  return { useSkillsStore: useSkillsStoreMock }
})

vi.mock('@/store/theme.store', () => {
  const themeState = { mode: 'dark' as 'dark' | 'light', setTheme: vi.fn() }
  const useThemeStoreMock = ((selector?: (s: typeof themeState) => unknown) =>
    selector
      ? selector(themeState)
      : { ...themeState }) as unknown as typeof import('@/store/theme.store').useThemeStore
  ;(useThemeStoreMock as unknown as { getState: () => typeof themeState }).getState = () =>
    themeState
  return { useThemeStore: useThemeStoreMock, initializeTheme: () => () => {} }
})

vi.mock('@/store/extension.store', () => {
  const extensionState = { openInstallGuide: vi.fn() }
  const useExtensionStoreMock = ((selector?: (s: typeof extensionState) => unknown) =>
    selector
      ? selector(extensionState)
      : {
          ...extensionState,
        }) as unknown as typeof import('@/store/extension.store').useExtensionStore
  ;(useExtensionStoreMock as unknown as { getState: () => typeof extensionState }).getState = () =>
    extensionState
  return { useExtensionStore: useExtensionStoreMock }
})

vi.mock('@/store/folder-access.store', () => {
  const folderAccessState = {
    roots: [] as Array<{ name: string; status: string; handle: FileSystemDirectoryHandle | null }>,
  }
  const useFolderAccessStoreMock = ((selector?: (s: typeof folderAccessState) => unknown) =>
    selector
      ? selector(folderAccessState)
      : {
          ...folderAccessState,
        }) as unknown as typeof import('@/store/folder-access.store').useFolderAccessStore
  ;(useFolderAccessStoreMock as unknown as { getState: () => typeof folderAccessState }).getState =
    () => folderAccessState
  return { useFolderAccessStore: useFolderAccessStoreMock }
})

// NOTE: @/store/workspace-preferences.store is deliberately NOT mocked —
// the real zustand+immer store is what the component must consume
// (filePreviewMode defaults to 'split', so the preview renders inline).
import { useWorkspacePreferencesStore } from '@/store/workspace-preferences.store'

describe('WorkspaceLayout file preview resets on conversation change (#594)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    conversationState.activeConversationId = 'conv-1'
    conversationState.conversations = [{ id: 'conv-1' }]
    ctxState.filePreviewRequestSeq = 0
    ctxState.filePreviewRequestPath = null
    useWorkspacePreferencesStore.setState((state) => {
      state.panelState.skillsManagerOpen = false
    })
  })

  it('closes the preview when the active conversation changes', () => {
    // Open a preview in conv-1 via the store-driven request path.
    ctxState.filePreviewRequestSeq = 1
    ctxState.filePreviewRequestPath = 'docs/notes.md'
    const { rerender, queryByTestId } = render(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).not.toBeNull()

    // Switch to conv-2 (the layout is NOT remounted — mirrors the real app).
    conversationState.activeConversationId = 'conv-2'
    conversationState.conversations = [{ id: 'conv-2' }]
    rerender(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).toBeNull()
  })

  it('keeps the preview closed across the switch, then allows a new selection', () => {
    ctxState.filePreviewRequestSeq = 1
    ctxState.filePreviewRequestPath = 'a.ts'
    const { rerender, queryByTestId } = render(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).not.toBeNull()

    conversationState.activeConversationId = 'conv-2'
    conversationState.conversations = [{ id: 'conv-2' }]
    rerender(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).toBeNull()

    // Selecting a file in the NEW conversation still opens the preview.
    ctxState.filePreviewRequestSeq = 2
    ctxState.filePreviewRequestPath = 'b.ts'
    rerender(React.createElement(WorkspaceLayout))
    const preview = queryByTestId('file-preview')
    expect(preview).not.toBeNull()
    expect(preview?.getAttribute('data-file')).toBe('b.ts')
  })

  it('does not close the preview while the conversation stays the same', () => {
    ctxState.filePreviewRequestSeq = 1
    ctxState.filePreviewRequestPath = 'same.ts'
    const { rerender, queryByTestId } = render(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).not.toBeNull()

    // An unrelated re-render (same active conversation) must keep it open.
    rerender(React.createElement(WorkspaceLayout))
    expect(queryByTestId('file-preview')).not.toBeNull()
  })
})
