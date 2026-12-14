import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Search, ChevronDown } from 'lucide-react'
import type { Project, ProjectStats } from '@/sqlite/repositories/project.repository'
import { useT } from '@/i18n'
import { ProjectCard } from './ProjectCard'

export type ProjectStatusFilter = 'all' | 'active' | 'archived'

/**
 * Toolbar styles mirror the 我的项目 design: an always-visible search field
 * plus a borderless status dropdown (116px menu, left-aligned 12px items,
 * bold selected row).
 */
const projectGridStyles = `
  .project-filter-trigger {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 24px;
    padding: 0;
    border: 0;
    background: transparent;
    color: hsl(var(--text-secondary));
    font-size: 13px;
    line-height: 24px;
    cursor: pointer;
  }
  .project-filter-trigger:hover { color: hsl(var(--text-primary)); }
  .project-filter-trigger:focus-visible {
    outline: 2px solid hsl(var(--primary) / 0.4);
    outline-offset: 2px;
    border-radius: 4px;
  }
  .project-filter-trigger svg { color: hsl(var(--text-tertiary)); }
  .project-filter-menu {
    position: absolute;
    z-index: 30;
    right: 0;
    top: 31px;
    width: 116px;
    padding: 5px;
    border: 1px solid hsl(var(--border));
    border-radius: 8px;
    background: hsl(var(--card));
    box-shadow: 0 10px 24px rgba(23, 57, 47, 0.10);
  }
  .project-filter-menu button {
    display: block;
    width: 100%;
    padding: 7px 8px;
    border: 0;
    border-radius: 5px;
    background: transparent;
    color: hsl(var(--text-tertiary));
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .project-filter-menu button:hover,
  .project-filter-menu button.on {
    background: hsl(var(--muted));
    color: hsl(var(--text-primary));
    font-weight: 700;
  }
`

export interface ProjectGridProps {
  projects: Project[]
  projectStats?: Record<string, ProjectStats>
  activeProjectId?: string
  /** Disable interactive elements (used while a parent action is submitting). */
  isDisabled?: boolean
  /** Set of project IDs with a pending destructive/mutation action. */
  pendingActionIds?: Set<string>
  /** Header subtitle to render next to the title (e.g. "8 projects, 138 conversations"). */
  headerSubtitle?: React.ReactNode
  onOpenProject: (projectId: string) => void
  onRenameProject: (project: Project) => void
  onArchiveToggle: (project: Project, isArchived: boolean) => void
  onDeleteProject: (project: Project) => void
  onExportUsage?: (project: Project) => void
}

const FILTER_OPTIONS: ProjectStatusFilter[] = ['all', 'active', 'archived']

const FILTER_LABEL_KEY: Record<ProjectStatusFilter, string> = {
  all: 'projectHome.filters.all',
  active: 'projectHome.filters.active',
  archived: 'projectHome.filters.archived',
}

export function ProjectGrid({
  projects,
  projectStats = {},
  activeProjectId,
  isDisabled = false,
  pendingActionIds,
  headerSubtitle,
  onOpenProject,
  onRenameProject,
  onArchiveToggle,
  onDeleteProject,
  onExportUsage,
}: ProjectGridProps) {
  const t = useT()
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<ProjectStatusFilter>('active')
  const [filterMenuOpen, setFilterMenuOpen] = useState(false)
  const filterRef = useRef<HTMLDivElement>(null)

  // Close the status menu on outside click / Escape (design behaviour).
  useEffect(() => {
    if (!filterMenuOpen) return
    const onPointerDown = (event: MouseEvent) => {
      if (!filterRef.current?.contains(event.target as Node)) setFilterMenuOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFilterMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [filterMenuOpen])

  const getProjectActivityAt = useCallback(
    (project: Project): number => {
      const workspaceActivityAt =
        projectStats[project.id]?.lastWorkspaceAccessAt ?? 0
      return Math.max(project.updatedAt, workspaceActivityAt)
    },
    [projectStats],
  )

  const visibleProjects = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return projects
      .filter((project) => {
        if (filter === 'active' && project.status === 'archived') return false
        if (filter === 'archived' && project.status !== 'archived') return false
        if (keyword && !project.name.toLowerCase().includes(keyword)) return false
        return true
      })
      .sort((a, b) => getProjectActivityAt(b) - getProjectActivityAt(a))
  }, [projects, filter, search, getProjectActivityAt])

  const filterLabel = t(FILTER_LABEL_KEY[filter])

  return (
    <section className="space-y-4">
      <style>{projectGridStyles}</style>
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h2 className="text-base font-semibold text-secondary dark:text-secondary-foreground">
            {t('projectHome.grid.title')}
          </h2>
          {headerSubtitle && (
            <span className="text-xs text-muted-foreground">{headerSubtitle}</span>
          )}
        </div>

        <div className="flex items-center gap-[18px]">
          {/* Always-visible search field */}
          <div className="flex h-9 w-44 items-center gap-2 rounded-lg border border-border bg-card px-2.5">
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('projectHome.filters.searchPlaceholder')}
              aria-label={t('projectHome.grid.search')}
              className="min-w-0 flex-1 bg-transparent text-sm text-secondary placeholder:text-muted-foreground focus:outline-none"
            />
          </div>

          {/* Status dropdown (active / all / archived) */}
          <div className="relative" ref={filterRef}>
            <button
              type="button"
              onClick={() => setFilterMenuOpen((open) => !open)}
              className="project-filter-trigger"
              aria-haspopup="listbox"
              aria-expanded={filterMenuOpen}
            >
              <span>{filterLabel}</span>
              <ChevronDown className="h-[15px] w-[15px]" aria-hidden />
            </button>
            {filterMenuOpen && (
              <div
                className="project-filter-menu"
                role="listbox"
                aria-label={t('projectHome.filters.label')}
              >
                {FILTER_OPTIONS.map((option) => {
                  const isSelected = option === filter
                  return (
                    <button
                      key={option}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      className={isSelected ? 'on' : undefined}
                      onClick={() => {
                        setFilter(option)
                        setFilterMenuOpen(false)
                      }}
                    >
                      {t(FILTER_LABEL_KEY[option])}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </header>

      {visibleProjects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border py-12 text-center">
          <p className="text-sm text-muted-foreground">
            {search
              ? t('projectHome.empty.noResults')
              : t('projectHome.empty.noProjects')}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {visibleProjects.map((project) => (
            <ProjectCard
              key={project.id}
              project={project}
              stats={projectStats[project.id]}
              activityAt={getProjectActivityAt(project)}
              isActive={project.id === activeProjectId}
              isActionPending={pendingActionIds?.has(project.id) ?? false}
              isDisabled={isDisabled}
              onOpen={onOpenProject}
              onRename={onRenameProject}
              onArchiveToggle={onArchiveToggle}
              onDelete={onDeleteProject}
              onExportUsage={onExportUsage}
            />
          ))}
        </div>
      )}
    </section>
  )
}