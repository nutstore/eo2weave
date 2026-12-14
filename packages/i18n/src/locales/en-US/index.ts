import { unsupportedBrowser } from './unsupportedBrowser'
import { common } from './common'
import { credential } from './credential'
import { app } from './app'
import { topbar } from './topbar'
import { folderSelector } from './folderSelector'
import { folderPick } from './folderPick'
import { settings } from './settings'
import { projectRoots } from './projectRoots'
import { workspaceSettings } from './workspaceSettings'
import { welcome } from './welcome'
import { skills, discover, skillCard, skillEditor, skillUpload, skillDetail, skillFileEditor } from './skills'
import { workflowEditor, customWorkflowManager, workflowEditorDialog, workflow } from './workflow'
import { conversation, toolCallDisplay, questionCard, runChanges, session } from './conversation'
import { fileViewer, standalonePreview, filePreview, officePreview } from './fileViewer'
import { storageStatusBanner, pendingSync } from './storage'
import { themeToggle } from './themeToggle'
import { activityHeatmap } from './activityHeatmap'
import { errorBoundary } from './errorBoundary'
import { pluginDialog } from './pluginDialog'
import { htmlPreview } from './htmlPreview'
import { commandPalette } from './commandPalette'
import { mcp } from './mcp'
import { onboarding } from './onboarding'
import { workspace } from './workspace'
import { projectHome, siteFooter } from './projectHome'
import { fileTree } from './fileTree'
import { agent } from './agent'
import { agentProfile } from './agentProfile'
import { sidebar } from './sidebar'
import { goToFile } from './goToFile'
import { search } from './search'
import { keyboardShortcuts } from './keyboardShortcuts'
import { extension } from './extension'
import { sidePanelRecipe } from './sidePanelRecipe'
import { sidePanelPackage } from './sidePanelPackage'
import { webmcpPackages } from './webmcpPackages'
import { execPolicy } from './execPolicy'
import { assets } from './assets'
import { processes } from './processes'
import { tools } from './tools'
import { schedule } from './schedule'
import { chats } from './chats'
import { skillInstall } from './skillInstall'

export const enUS = {
  common,
  unsupportedBrowser,
  credential,
  app,
  topbar,
  folderSelector,
  folderPick,
  settings: { ...settings, webmcpPackages },
  projectRoots,
  workspaceSettings,
  welcome,
  skills: { ...skills, discover },
  discover,
  skillCard,
  skillEditor,
  skillUpload,
  skillDetail,
  skillFileEditor,
  workflowEditor,
  customWorkflowManager,
  workflowEditorDialog,
  session,
  fileViewer,
  standalonePreview,
  storageStatusBanner,
  pendingSync,
  themeToggle,
  conversation,
  toolCallDisplay,
  activityHeatmap,
  errorBoundary,
  pluginDialog,
  htmlPreview,
  filePreview,
    officePreview,
  commandPalette,
  mcp,
  onboarding,
  workspace,
  projectHome,
  siteFooter,
  fileTree,
  agent,
  agentProfile,
  sidebar,
  goToFile,
  search,
  keyboardShortcuts,
  workflow,
  questionCard,
  runChanges,
  extension,
  sidePanelRecipe,
  sidePanelPackage,
  execPolicy,
  assets,
  processes,
  tools,
  schedule,
  chats,
  skillInstall,
} as const
