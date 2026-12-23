/**
 * Workspace Settings Dialog - comprehensive settings management.
 *
 * Features:
 * - Layout preferences (panel sizes, reset to defaults)
 * - Display settings (theme, font size)
 * - Keyboard shortcuts customization
 * - Data management (reset workspace)
 * - Persist all settings
 */

import { useState, useCallback } from 'react'
import {
  RotateCcw,
  Keyboard,
  X,
  AlertTriangle,
  Info,
  LayoutDashboard,
  Palette,
  Database,
} from 'lucide-react'
import {
  BrandDialog,
  BrandButton,
  BrandSlider,
  BrandSwitch,
  BrandSelect,
  BrandSelectValue,
  BrandSelectTrigger,
  BrandSelectContent,
  BrandSelectItem,
  BrandDialogContent,
  BrandDialogHeader,
  BrandDialogTitle,
  BrandDialogClose,
} from '@creatorweave/ui'
import { useWorkspacePreferencesStore } from '@/store/workspace-preferences.store'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useTheme } from '@/store/theme.store'
import { useT } from '@/i18n'
import { KeyboardShortcutsHelp } from './KeyboardShortcutsHelp'

type SettingsTab = 'layout' | 'display' | 'shortcuts' | 'data'

interface WorkspaceSettingsDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function WorkspaceSettingsDialog({ open, onOpenChange }: WorkspaceSettingsDialogProps) {
  const t = useT()
  const [activeTab, setActiveTab] = useState<SettingsTab>('layout')
  const [showShortcutsHelp, setShowShortcutsHelp] = useState(false)
  const [isTabTransitioning, setIsTabTransitioning] = useState(false)
  const [confirm, setConfirm] = useState<{ kind: 'layout' | 'all'; anchor: HTMLElement } | null>(
    null
  )

  const handleTabChange = useCallback(
    (tabId: SettingsTab) => {
      if (tabId !== activeTab) {
        setIsTabTransitioning(true)
        setActiveTab(tabId)
        setTimeout(() => setIsTabTransitioning(false), 150)
      }
    },
    [activeTab]
  )

  const {
    panelSizes,
    display,
    resetPanelSizes,
    resetToDefaults,
    setSidebarWidth,
    setConversationRatio,
    setPreviewRatio,
    setFontSize,
    setShowLineNumbers,
    setWordWrap,
    setShowMiniMap,
  } = useWorkspacePreferencesStore()

  const { setTheme, mode } = useTheme()

  const tabs: { id: SettingsTab; label: string; icon: React.ReactNode }[] = [
    {
      id: 'layout',
      label: t('workspaceSettings.tabs.layout'),
      icon: <LayoutDashboard className="h-4 w-4" />,
    },
    {
      id: 'display',
      label: t('workspaceSettings.tabs.display'),
      icon: <Palette className="h-4 w-4" />,
    },
    {
      id: 'shortcuts',
      label: t('workspaceSettings.tabs.shortcuts'),
      icon: <Keyboard className="h-4 w-4" />,
    },
    { id: 'data', label: t('workspaceSettings.tabs.data'), icon: <Database className="h-4 w-4" /> },
  ]

  return (
    <>
      <BrandDialog open={open} onOpenChange={onOpenChange}>
        <BrandDialogContent className="max-w-3xl overflow-hidden dark:border-border dark:bg-card">
          <BrandDialogHeader>
            <BrandDialogTitle className="text-base font-semibold">
              {t('workspaceSettings.title')}
            </BrandDialogTitle>
            <BrandDialogClose className="text-neutral-400 text-neutral-500 hover:text-neutral-600 dark:text-neutral-500 dark:hover:text-neutral-300">
              <X className="h-5 w-5" />
            </BrandDialogClose>
          </BrandDialogHeader>

          <div className="flex max-h-[720px] min-h-[560px] flex-col sm:flex-row">
            {/* Sidebar tabs */}
            <div className="border-subtle flex border-r bg-neutral-50 dark:bg-muted sm:w-[180px] sm:flex-col">
              <nav
                role="tablist"
                aria-label={t('workspaceSettings.tabs.ariaLabel')}
                className="flex space-x-1 p-2 sm:flex-col sm:space-x-0 sm:space-y-0.5"
                onKeyDown={(e) => {
                  const tabIds = tabs.map((t) => t.id)
                  const currentIndex = tabIds.indexOf(activeTab)
                  let newIndex = currentIndex

                  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
                    e.preventDefault()
                    newIndex = (currentIndex + 1) % tabIds.length
                  } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
                    e.preventDefault()
                    newIndex = (currentIndex - 1 + tabIds.length) % tabIds.length
                  }

                  if (newIndex !== currentIndex) {
                    handleTabChange(tabIds[newIndex])
                  }
                }}
              >
                {tabs.map((tab) => (
                  <button
                    key={tab.id}
                    id={`tab-${tab.id}`}
                    role="tab"
                    aria-selected={activeTab === tab.id}
                    aria-controls={`tabpanel-${tab.id}`}
                    tabIndex={activeTab === tab.id ? 0 : -1}
                    onClick={() => handleTabChange(tab.id)}
                    className={`group flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-1 ${
                      activeTab === tab.id
                        ? 'bg-primary-50 text-primary-700 dark:bg-primary-100/30 dark:text-primary-700'
                        : 'text-secondary hover:text-foreground dark:text-muted dark:hover:text-foreground'
                    }`}
                  >
                    <span
                      className={`transition-colors duration-150 ${activeTab === tab.id ? 'text-primary-600 dark:text-primary-500' : 'text-secondary group-hover:text-primary-600 dark:text-muted dark:group-hover:text-primary-500'}`}
                    >
                      {tab.icon}
                    </span>
                    <span className="truncate">{tab.label}</span>
                  </button>
                ))}
              </nav>
            </div>

            {/* Tab content */}
            <div
              className={`flex-1 overflow-y-auto p-5 transition-opacity duration-150 sm:p-6 ${isTabTransitioning ? 'opacity-50' : 'opacity-100'}`}
              role="tabpanel"
              aria-label="Settings content"
            >
              {/* Layout Tab */}
              {activeTab === 'layout' && (
                <div
                  id="tabpanel-layout"
                  role="tabpanel"
                  aria-labelledby="tab-layout"
                  className="space-y-6"
                >
                  <div>
                    <h3 className="text-lg font-semibold text-secondary dark:text-foreground">
                      {t('workspaceSettings.layout.title')}
                    </h3>
                    <p className="text-tertiary mt-1 text-sm dark:text-muted">
                      {t('workspaceSettings.layout.description')}
                    </p>
                  </div>

                  <div className="space-y-6">
                    <div>
                      <label
                        htmlFor="sidebar-width-slider"
                        className="mb-2 block text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.layout.sidebarWidth', {
                          value: panelSizes.sidebarWidth,
                        })}
                      </label>
                      <BrandSlider
                        id="sidebar-width-slider"
                        min={200}
                        max={400}
                        step={1}
                        value={[panelSizes.sidebarWidth]}
                        onValueChange={(value) => setSidebarWidth(value[0])}
                        aria-label={t('workspaceSettings.layout.sidebarWidth', {
                          value: panelSizes.sidebarWidth,
                        })}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="conversation-ratio-slider"
                        className="mb-2 block text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.layout.conversationArea', {
                          value: panelSizes.conversationRatio,
                        })}
                      </label>
                      <BrandSlider
                        id="conversation-ratio-slider"
                        min={20}
                        max={80}
                        step={1}
                        value={[panelSizes.conversationRatio]}
                        onValueChange={(value) => setConversationRatio(value[0])}
                        aria-label={t('workspaceSettings.layout.conversationArea', {
                          value: panelSizes.conversationRatio,
                        })}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="preview-ratio-slider"
                        className="mb-2 block text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.layout.previewPanel', {
                          value: panelSizes.previewRatio,
                        })}
                      </label>
                      <BrandSlider
                        id="preview-ratio-slider"
                        min={30}
                        max={80}
                        step={1}
                        value={[panelSizes.previewRatio]}
                        onValueChange={(value) => setPreviewRatio(value[0])}
                        aria-label={t('workspaceSettings.layout.previewPanel', {
                          value: panelSizes.previewRatio,
                        })}
                      />
                    </div>
                  </div>

                  <div className="border-subtle flex gap-2 border-t pt-4">
                    <BrandButton
                      variant="outline"
                      onClick={(e) => setConfirm({ kind: 'layout', anchor: e.currentTarget })}
                    >
                      <RotateCcw className="mr-2 h-4 w-4" />
                      {t('workspaceSettings.layout.resetLayout')}
                    </BrandButton>
                  </div>
                </div>
              )}

              {/* Display Tab */}
              {activeTab === 'display' && (
                <div
                  id="tabpanel-display"
                  role="tabpanel"
                  aria-labelledby="tab-display"
                  className="space-y-6"
                >
                  <div>
                    <h3 className="text-lg font-semibold text-secondary dark:text-foreground">
                      {t('workspaceSettings.display.themeTitle')}
                    </h3>
                    <p className="text-tertiary mt-1 text-sm dark:text-muted">
                      {t('workspaceSettings.display.themeDescription')}
                    </p>
                  </div>

                  <div className="grid grid-cols-3 gap-3">
                    {(['light', 'dark', 'system'] as const).map((themeMode) => (
                      <button
                        key={themeMode}
                        onClick={() => setTheme(themeMode)}
                        className={`rounded-lg border-2 p-4 text-center capitalize transition-all duration-200 ${
                          mode === themeMode
                            ? 'border-primary-500 bg-primary-50 text-primary-700 dark:bg-primary-100/30 dark:text-primary-700'
                            : 'border-subtle hover:scale-[1.02] hover:border-primary-100 dark:hover:border-border'
                        }`}
                      >
                        {t(`workspaceSettings.display.theme.${themeMode}`)}
                      </button>
                    ))}
                  </div>

                  <div className="border-subtle border-t pt-6">
                    <h3 className="text-lg font-semibold text-secondary dark:text-foreground">
                      {t('workspaceSettings.display.editorTitle')}
                    </h3>
                    <p className="text-tertiary mt-1 text-sm dark:text-muted">
                      {t('workspaceSettings.display.editorDescription')}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div>
                      <label className="mb-2 block text-sm font-medium text-secondary dark:text-muted">
                        {t('workspaceSettings.display.fontSize')}
                      </label>
                      <BrandSelect
                        value={display.fontSize}
                        onValueChange={(value) =>
                          setFontSize(value as 'small' | 'medium' | 'large')
                        }
                      >
                        <BrandSelectTrigger className="border-subtle h-10 w-full rounded-md border">
                          <BrandSelectValue />
                        </BrandSelectTrigger>
                        <BrandSelectContent>
                          <BrandSelectItem value="small">
                            {t('workspaceSettings.display.font.small')}
                          </BrandSelectItem>
                          <BrandSelectItem value="medium">
                            {t('workspaceSettings.display.font.medium')}
                          </BrandSelectItem>
                          <BrandSelectItem value="large">
                            {t('workspaceSettings.display.font.large')}
                          </BrandSelectItem>
                        </BrandSelectContent>
                      </BrandSelect>
                    </div>

                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="show-line-numbers"
                        className="cursor-pointer text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.display.showLineNumbers')}
                      </label>
                      <BrandSwitch
                        id="show-line-numbers"
                        checked={display.showLineNumbers}
                        onCheckedChange={setShowLineNumbers}
                      />
                    </div>

                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="word-wrap"
                        className="cursor-pointer text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.display.wordWrap')}
                      </label>
                      <BrandSwitch
                        id="word-wrap"
                        checked={display.wordWrap}
                        onCheckedChange={setWordWrap}
                      />
                    </div>

                    <div className="flex items-center justify-between">
                      <label
                        htmlFor="show-minimap"
                        className="cursor-pointer text-sm font-medium text-secondary dark:text-muted"
                      >
                        {t('workspaceSettings.display.showMiniMap')}
                      </label>
                      <BrandSwitch
                        id="show-minimap"
                        checked={display.showMiniMap}
                        onCheckedChange={setShowMiniMap}
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Shortcuts Tab */}
              {activeTab === 'shortcuts' && (
                <div
                  id="tabpanel-shortcuts"
                  role="tabpanel"
                  aria-labelledby="tab-shortcuts"
                  className="space-y-6"
                >
                  <div>
                    <h3 className="text-lg font-semibold text-secondary dark:text-foreground">
                      {t('workspaceSettings.shortcuts.title')}
                    </h3>
                    <p className="text-tertiary mt-1 text-sm dark:text-muted">
                      {t('workspaceSettings.shortcuts.description')}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <div className="border-subtle flex items-center justify-between rounded-md border px-4 py-3">
                      <div>
                        <div className="text-sm font-medium text-secondary dark:text-foreground">
                          {t('workspaceSettings.shortcuts.showAllTitle')}
                        </div>
                        <div className="text-tertiary text-xs dark:text-muted">
                          {t('workspaceSettings.shortcuts.showAllDescription')}
                        </div>
                      </div>
                      <BrandButton variant="outline" onClick={() => setShowShortcutsHelp(true)}>
                        <Keyboard className="mr-2 h-4 w-4" />
                        {t('workspaceSettings.shortcuts.view')}
                      </BrandButton>
                    </div>
                  </div>

                  <div className="border-subtle flex items-start gap-3 rounded-md border bg-muted p-4 dark:bg-muted">
                    <Info className="mt-0.5 h-5 w-5 shrink-0 text-primary-500 dark:text-primary-500" />
                    <p className="text-sm text-secondary dark:text-muted">
                      <strong>{t('workspaceSettings.shortcuts.tipLabel')}</strong>{' '}
                      <kbd className="border-subtle rounded border bg-card px-1.5 py-0.5 font-mono text-xs dark:bg-card">
                        {t('workspaceSettings.shortcuts.tipCommand')}
                      </kbd>{' '}
                      {t('workspaceSettings.shortcuts.tipSuffix')}
                    </p>
                  </div>
                </div>
              )}

              {/* Data Tab */}
              {activeTab === 'data' && (
                <div
                  id="tabpanel-data"
                  role="tabpanel"
                  aria-labelledby="tab-data"
                  className="space-y-6"
                >
                  <div>
                    <h3 className="text-lg font-semibold text-secondary dark:text-foreground">
                      {t('workspaceSettings.data.title')}
                    </h3>
                    <p className="text-tertiary mt-1 text-sm dark:text-muted">
                      {t('workspaceSettings.data.description')}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <div className="flex items-start gap-3 rounded-md border border-warning bg-warning-50 p-4 dark:border-warning dark:bg-warning-bg">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-warning dark:text-warning-200" />
                      <div>
                        <p className="text-sm font-medium text-warning dark:text-warning-200">
                          {t('workspaceSettings.data.warningTitle')}
                        </p>
                        <p className="mt-1 text-xs text-warning dark:text-warning-200">
                          {t('workspaceSettings.data.warningDescription')}
                        </p>
                      </div>
                    </div>

                    <div className="border-subtle border-t pt-4">
                      <h4 className="mb-2 text-sm font-medium text-secondary dark:text-foreground">
                        {t('workspaceSettings.data.resetAllTitle')}
                      </h4>
                      <p className="text-tertiary mb-3 text-xs dark:text-muted">
                        {t('workspaceSettings.data.resetAllDescription')}
                      </p>
                      <BrandButton
                        variant="outline"
                        onClick={(e) => setConfirm({ kind: 'all', anchor: e.currentTarget })}
                      >
                        <RotateCcw className="mr-2 h-4 w-4" />
                        {t('workspaceSettings.data.resetAll')}
                      </BrandButton>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Footer */}
          <div className="border-subtle flex items-center justify-between border-t px-6 py-3">
            <p className="text-tertiary text-xs dark:text-muted">
              <kbd className="border-subtle rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] dark:bg-muted">
                ⌘
              </kbd>{' '}
              <kbd className="border-subtle rounded border bg-muted px-1.5 py-0.5 font-mono text-[10px] dark:bg-muted">
                ,
              </kbd>{' '}
              打开设置
            </p>
            <BrandButton variant="primary" onClick={() => onOpenChange(false)}>
              {t('workspaceSettings.done')}
            </BrandButton>
          </div>

          <ConfirmDialog
            open={!!confirm}
            anchor={confirm?.anchor ?? null}
            title={
              confirm?.kind === 'all'
                ? t('workspaceSettings.data.resetAll')
                : t('workspaceSettings.layout.resetLayout')
            }
            description={
              confirm?.kind === 'all'
                ? t('workspaceSettings.data.resetAllConfirm')
                : t('workspaceSettings.layout.resetLayoutConfirm')
            }
            confirmLabel={
              confirm?.kind === 'all'
                ? t('workspaceSettings.data.resetAll')
                : t('workspaceSettings.layout.resetLayout')
            }
            tone={confirm?.kind === 'all' ? 'danger' : 'primary'}
            onOpenChange={(open) => {
              if (!open) setConfirm(null)
            }}
            onConfirm={() => {
              if (confirm?.kind === 'all') resetToDefaults()
              else resetPanelSizes()
              setConfirm(null)
            }}
          />
        </BrandDialogContent>
      </BrandDialog>

      {/* Shortcuts Help Dialog */}
      <KeyboardShortcutsHelp open={showShortcutsHelp} onOpenChange={setShowShortcutsHelp} />
    </>
  )
}
