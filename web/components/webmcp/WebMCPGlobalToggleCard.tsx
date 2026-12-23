import { AlertTriangle, Puzzle, RefreshCw } from 'lucide-react'
import { BrandButton, BrandSwitch } from '@creatorweave/ui'

interface WebMCPGlobalToggleCardProps {
  t: (key: string) => string
  globalEnabled: boolean
  togglingGlobal: boolean
  bridgeAvailable: boolean
  extensionInstalled: boolean
  lastScanAt: number | null
  refreshing: boolean
  onToggleGlobal?: (enabled: boolean) => void
  onRefresh: () => void
  onInstallExtension: () => void
  /** Whether the "extension required → install" prompt shows (hidden on mobile) */
  showInstallPrompt?: boolean
  formatTime: (timestamp: number) => string
}

/**
 * WebMCP connection card — status + local discovery toggle only.
 *
 * Per-site authorization is managed exclusively in the
 * extension popup; this card only tells the user whether the extension
 * bridge is alive and offers a catalog refresh.
 */
export function WebMCPGlobalToggleCard({
  t,
  globalEnabled,
  togglingGlobal,
  bridgeAvailable,
  extensionInstalled,
  lastScanAt,
  refreshing,
  onToggleGlobal,
  onRefresh,
  onInstallExtension,
  showInstallPrompt,
  formatTime,
}: WebMCPGlobalToggleCardProps) {
  return (
    <div className="rounded-lg border border-neutral-200 bg-white p-3 dark:border-neutral-700 dark:bg-neutral-800">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-secondary dark:text-foreground">
            {t('settings.webMCPGlobalToggle')}
          </p>
          <p className="text-tertiary mt-1 text-xs">{t('settings.webMCPGlobalToggleDesc')}</p>
        </div>
        {onToggleGlobal && (
          <BrandSwitch
            checked={globalEnabled}
            disabled={togglingGlobal}
            onCheckedChange={onToggleGlobal}
          />
        )}
      </div>

      <div className="mt-3 flex items-center justify-between rounded-md border border-neutral-200 bg-muted p-2.5 dark:border-neutral-700 dark:bg-neutral-900/40">
        <div>
          <p className="text-sm font-medium text-secondary dark:text-foreground">
            {bridgeAvailable ? t('settings.webMCPConnected') : t('settings.webMCPDisconnected')}
          </p>
          <p className="text-tertiary mt-0.5 text-xs">
            {lastScanAt
              ? t('settings.webMCPLastScan').replace('{time}', formatTime(lastScanAt))
              : t('settings.webMCPNeverScanned')}
          </p>
        </div>
        <BrandButton
          variant="outline"
          className="h-8 gap-2 text-xs"
          onClick={onRefresh}
          disabled={refreshing || !bridgeAvailable || !globalEnabled}
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {t('settings.webMCPRefresh')}
        </BrandButton>
      </div>

      {/* Extension not installed — prompt to install (inline, no tab switching).
          Callers hide this on mobile where extensions cannot be installed. */}
      {(showInstallPrompt ?? (!bridgeAvailable && !extensionInstalled)) && (
        <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-900/20">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
              {t('settings.webMCPExtensionRequired')}
            </p>
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-400/80">
              {t('settings.webMCPExtensionRequiredHint')}
            </p>
            <BrandButton
              variant="ghost"
              className="-ml-2 mt-1.5 h-7 gap-1.5 px-2 text-xs font-medium text-amber-800 hover:bg-amber-100 hover:text-amber-900 dark:text-amber-300 dark:hover:bg-amber-900/40 dark:hover:text-amber-200"
              onClick={onInstallExtension}
            >
              <Puzzle className="h-3.5 w-3.5" />
              {t('settings.webMCPInstallExtension')}
            </BrandButton>
          </div>
        </div>
      )}

      {/* Extension installed but bridge not connected — prompt to refresh */}
      {!bridgeAvailable && extensionInstalled && (
        <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-amber-200 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-900/20">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0">
            <p className="text-sm font-medium text-amber-800 dark:text-amber-300">
              {t('settings.webMCPBridgeDisconnectedTitle')}
            </p>
            <p className="mt-1 text-xs text-amber-700 dark:text-amber-400/80">
              {t('settings.webMCPBridgeDisconnectedHint')}
            </p>
          </div>
        </div>
      )}
    </div>
  )
}
