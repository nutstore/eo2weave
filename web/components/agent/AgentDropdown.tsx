/**
 * AgentDropdown — active agent selector with create/delete actions.
 */

import { createPortal } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '@/components/icons/hgi'
import { ConfirmDialog } from '@/components/ui/ConfirmDialog'
import { useT } from '@/i18n'
import { useAgentProfileStore } from '@/store/agent-profile.store'
import type { AgentMeta } from '@/opfs'

interface AgentDropdownProps {
  allAgents: AgentMeta[]
  activeAgentId: string | null
  setActiveAgent: (agentId: string) => void | Promise<void>
  deleteAgent: (agentId: string) => Promise<boolean>
}

export function AgentDropdown({
  allAgents,
  activeAgentId,
  setActiveAgent,
  deleteAgent,
}: AgentDropdownProps) {
  const t = useT()
  const openProfile = useAgentProfileStore((s) => s.open)
  const [isOpen, setIsOpen] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const [menuPosition, setMenuPosition] = useState<{ top: number; left: number } | null>(null)

  const showGuide = allAgents.length <= 1

  /**
   * Display name for the trigger. The prototype shows a human label (the
   * localized "default agent" string) rather than the raw agent id ("default"),
   * which reads as an internal identifier.
   *
   * The default agent is checked FIRST, before the metadata name: AgentManager
   * creates it with `name: id`, so `activeAgent.name` is the literal string
   * "default" and would win over the localized label if the order were
   * reversed. Real agents keep their own name.
   */
  const activeAgent = allAgents.find((agent) => agent.id === activeAgentId)
  const isDefaultAgent = activeAgentId === 'default' || !activeAgentId
  const triggerLabel = isDefaultAgent
    ? t('agent.defaultAgentName')
    : activeAgent?.name || activeAgentId

  // Close dropdown when clicking outside the trigger container or portal menu.
  useEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as Node
      if (!containerRef.current?.contains(target) && !menuRef.current?.contains(target)) {
        setIsOpen(false)
      }
    }

    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [isOpen])

  // Keep the fixed-position portal aligned with its trigger while the page moves.
  useLayoutEffect(() => {
    if (!isOpen) {
      setMenuPosition(null)
      return
    }

    const updatePosition = () => {
      const trigger = triggerRef.current
      const menu = menuRef.current
      if (!trigger || !menu) return
      const triggerRect = trigger.getBoundingClientRect()
      const menuRect = menu.getBoundingClientRect()
      const margin = 8
      const left = Math.min(
        Math.max(margin, triggerRect.left),
        Math.max(margin, window.innerWidth - menuRect.width - margin)
      )
      const aboveTop = triggerRect.top - menuRect.height - 8
      const top = aboveTop >= margin ? aboveTop : triggerRect.bottom + 8
      setMenuPosition({ top, left })
    }

    updatePosition()
    window.addEventListener('resize', updatePosition)
    window.addEventListener('scroll', updatePosition, true)
    return () => {
      window.removeEventListener('resize', updatePosition)
      window.removeEventListener('scroll', updatePosition, true)
    }
  }, [isOpen])

  const handleDeleteAgent = (agentId: string) => {
    if (agentId === 'default') return
    // Close the menu first; the bubble anchors to the always-mounted pill.
    setIsOpen(false)
    setPendingDelete(agentId)
  }

  const handleConfirmDeleteAgent = useCallback(async () => {
    if (!pendingDelete) return
    await deleteAgent(pendingDelete)
    setPendingDelete(null)
  }, [pendingDelete, deleteAgent])

  return (
    <div ref={containerRef} className="agent-dropdown-container relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-label={triggerLabel}
        aria-expanded={isOpen}
        aria-haspopup="menu"
        className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border-none bg-transparent px-2 text-xs font-medium text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800 max-sm:w-7 max-sm:justify-center max-sm:px-0"
      >
        <Icon
          name="at"
          className="h-[15px] w-[15px] shrink-0 text-neutral-500 dark:text-neutral-400"
        />
        {/* Label + chevron hide below sm so the agent pill collapses to its
            glyph on phones; the trigger keeps a full aria-label. */}
        <span className="hidden max-w-[120px] truncate sm:inline">{triggerLabel}</span>
        <Icon
          name="chevronDown"
          className={`hidden h-3 w-3 shrink-0 opacity-50 transition-transform sm:block ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-50 w-52 overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-lg dark:border-neutral-700 dark:bg-neutral-900"
            style={
              menuPosition
                ? { top: menuPosition.top, left: menuPosition.left }
                : { visibility: 'hidden', top: 0, left: 0 }
            }
          >
            <div className="max-h-48 overflow-y-auto py-1">
              {allAgents.map((agent) => {
                const isActive = activeAgentId === agent.id
                return (
                  <div
                    key={agent.id}
                    className="flex w-full items-center justify-between px-3 py-1.5 text-xs transition-colors hover:bg-neutral-100 dark:hover:bg-neutral-800"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        void setActiveAgent(agent.id)
                        setIsOpen(false)
                      }}
                      className="min-w-0 flex-1 text-left"
                    >
                      <span
                        className={`font-medium ${isActive ? 'text-primary-600 dark:text-primary-500' : 'text-neutral-700 dark:text-neutral-300'}`}
                      >
                        @{agent.id}
                      </span>
                    </button>
                    <div className="ml-2 flex items-center gap-1">
                      {isActive && <Icon name="check" className="h-3 w-3 text-primary-500" />}
                      {agent.id !== 'default' && (
                        <button
                          type="button"
                          onClick={() => void handleDeleteAgent(agent.id)}
                          className="rounded p-0.5 text-neutral-500 hover:bg-neutral-200 hover:text-danger dark:text-neutral-400 dark:hover:bg-neutral-700 dark:hover:text-danger"
                          title={`Delete ${agent.id}`}
                        >
                          <Icon name="delete" className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>

            {/* Edit agent profile */}
            <div className="border-t border-neutral-100 dark:border-neutral-800">
              <button
                type="button"
                data-testid="agent-dropdown-edit-profile"
                onClick={() => {
                  openProfile(activeAgentId || 'default')
                  setIsOpen(false)
                }}
                className="flex w-full items-center gap-2 px-3 py-2 text-xs text-neutral-600 transition-colors hover:bg-neutral-100 dark:text-neutral-300 dark:hover:bg-neutral-800"
              >
                <Icon name="edit" className="h-3 w-3" />
                {t('agentProfile.editProfile')}
              </button>
            </div>

            {/* Guide hint — only show when there is just the default agent */}
            {showGuide && (
              <div className="border-t border-neutral-100 px-3 py-2.5 dark:border-neutral-800">
                <div className="flex items-start gap-1.5 text-[11px] leading-relaxed text-neutral-500 dark:text-neutral-400">
                  <Icon name="info" className="mt-0.5 h-3 w-3 shrink-0" />
                  <span>{t('agent.dropdownGuide')}</span>
                </div>
              </div>
            )}
          </div>,
          document.body
        )}

      <ConfirmDialog
        open={!!pendingDelete}
        anchor={triggerRef.current}
        title={pendingDelete ? t('agent.delete', { id: pendingDelete }) : ''}
        description={pendingDelete ? t('agent.confirmDelete', { id: pendingDelete }) : undefined}
        confirmLabel={t('common.delete')}
        tone="danger"
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        onConfirm={handleConfirmDeleteAgent}
      />
    </div>
  )
}
