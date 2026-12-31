/**
 * Schedule Storage — persists Schedule metadata to OPFS.
 *
 * Each schedule is stored as a single JSON file:
 *   OPFS/schedules/{scheduleId}.json
 *
 * Schedule files are NOT part of workspace sync — they are global system data.
 */

import { generateId } from '@/opfs/utils/opfs-utils'
import { getNextRunTime, hasComputableOccurrence, isValidCron } from '@/utils/cron-utils'
import { scheduleText } from '@/services/schedule-i18n'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Schedule {
  /** Unique ID with "sched_" prefix */
  id: string
  /** Derived from conversation.projectId at creation time */
  projectId: string
  /** == conversationId, one-to-one binding */
  workspaceId: string
  /** Display name, defaults to conversation.title */
  name: string
  /** Distilled or manually written prompt, frozen at creation */
  prompt: string
  schedule: {
    type: 'cron'
    expression: string
  }
  /** Optional LLM override; resolve URL, credentials, and model defaults from this provider. */
  llm?: {
    /** Provider ID; an unavailable provider fails the run without falling back to current settings. */
    provider: string
    /** Model to use instead of the provider default. */
    model: string
  }
  /** Optional output directory pattern */
  output?: {
    directory: string
    filenamePattern: string
  }
  /** Notification preferences */
  notification?: {
    onSuccess: boolean
    onFailure: boolean
    message?: string
  }
  enabled: boolean
  /** Error state: null | 'CONV_DELETED' | 'LLM_NOT_AVAILABLE' | string */
  error: string | null
  createdAt: number
  updatedAt: number
  lastRunAt: number | null
  lastRunNumber: number
  /**
   * Consecutive failed runs; reset to 0 by a successful run. Failure notices
   * fire once per streak so a persistently failing schedule cannot spam.
   */
  consecutiveFailures?: number
}

// ---------------------------------------------------------------------------
// OPFS path helpers
// ---------------------------------------------------------------------------

const SCHEDULES_DIR = 'schedules'

async function getSchedulesRootDir(): Promise<FileSystemDirectoryHandle> {
  const opfsRoot = await navigator.storage.getDirectory()
  return opfsRoot.getDirectoryHandle(SCHEDULES_DIR, { create: true })
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

/**
 * Load all schedules from OPFS.
 */
export async function loadAllSchedules(): Promise<Schedule[]> {
  try {
    const root = await getSchedulesRootDir()
    const schedules: Schedule[] = []

    for await (const entry of root.values()) {
      if (entry.kind !== 'file') continue
      if (!entry.name.endsWith('.json')) continue

      try {
        const file = await entry.getFile()
        const text = await file.text()
        const schedule = JSON.parse(text) as Schedule
        schedules.push(schedule)
      } catch {
        // Skip corrupted files
        console.warn(`[ScheduleStorage] Failed to load ${entry.name}:`, entry)
      }
    }

    return schedules
  } catch (err) {
    console.error('[ScheduleStorage] Failed to load schedules:', err)
    return []
  }
}

/**
 * Load a single schedule by ID.
 */
export async function loadSchedule(id: string): Promise<Schedule | null> {
  try {
    const root = await getSchedulesRootDir()
    const fileName = `${id}.json`
    const fileHandle = await root.getFileHandle(fileName)
    const file = await fileHandle.getFile()
    const text = await file.text()
    return JSON.parse(text) as Schedule
  } catch {
    return null
  }
}

/**
 * Save a schedule (create or update).
 */
export async function saveSchedule(schedule: Schedule): Promise<void> {
  const root = await getSchedulesRootDir()
  const fileName = `${schedule.id}.json`
  const fileHandle = await root.getFileHandle(fileName, { create: true })
  const writable = await fileHandle.createWritable()
  try {
    await writable.write(JSON.stringify(schedule, null, 2))
  } finally {
    await writable.close()
  }

  // Register/unregister alarm in browser extension
  await _syncScheduleAlarm(schedule)
}

/**
 * Create a new schedule with a generated ID.
 */
export async function createSchedule(
  data: Omit<Schedule, 'id' | 'createdAt' | 'updatedAt' | 'lastRunAt' | 'lastRunNumber' | 'error'>
): Promise<Schedule> {
  const now = Date.now()
  const schedule: Schedule = {
    ...data,
    id: generateId('sched'),
    createdAt: now,
    updatedAt: now,
    lastRunAt: null,
    lastRunNumber: 0,
    error: null,
  }
  await saveSchedule(schedule)
  return schedule
}

/**
 * Delete a schedule by ID.
 */
export async function deleteSchedule(id: string): Promise<void> {
  try {
    const root = await getSchedulesRootDir()
    await root.removeEntry(`${id}.json`)
  } catch {
    // Already deleted
  }
  // Clear alarm in browser extension
  await _clearScheduleAlarm(id)
}

/**
 * Get all schedules for a specific workspace (conversation).
 */
export async function getSchedulesForWorkspace(workspaceId: string): Promise<Schedule[]> {
  const all = await loadAllSchedules()
  return all.filter((s) => s.workspaceId === workspaceId)
}

/**
 * Get all enabled schedules.
 */
export async function getEnabledSchedules(): Promise<Schedule[]> {
  const all = await loadAllSchedules()
  return all.filter((s) => s.enabled && !s.error)
}

/**
 * Error code set when a stored cron expression no longer parses with the
 * current validator (legacy rows saved before stricter parsing landed).
 */
export const SCHEDULE_ERROR_INVALID_CRON = 'INVALID_CRON'

/**
 * Startup reconciliation: re-validate every stored schedule's cron expression
 * with the current parser and bring alarms back in sync.
 *
 * - Invalid expression on an enabled schedule: mark it with `INVALID_CRON`
 *   (which excludes it from getEnabledSchedules and stops the extension alarm
 *   via saveSchedule), then notify so the silent-stop is visible.
 * - Valid expression: re-sync the alarm so lastRunAt-based scheduling stays
 *   correct (a stale alarm from a previous session may be missing or wrong).
 *
 * Surface-only: stored expressions are never rewritten — the user decides
 * whether to fix or delete the schedule.
 */
export async function reconcileStoredSchedules(): Promise<void> {
  let schedules: Schedule[]
  try {
    schedules = await loadAllSchedules()
  } catch (err) {
    console.warn('[ScheduleStorage] Reconcile failed to load schedules:', err)
    return
  }

  for (const schedule of schedules) {
    try {
      const valid = isValidCron(schedule.schedule.expression)
      // Mark ANY schedule (enabled or disabled) whose expression no longer
      // parses: a disabled one would fail silently the moment the user
      // re-enables it, so the error must be visible before that. An
      // un-runnable parser-valid expression (no occurrence at all, e.g.
      // Feb 30) gets the same treatment — `isValidCron` alone would leave it
      // looking healthy while it can never fire.
      const unrunnable = !valid || !hasComputableOccurrence(schedule.schedule.expression)
      if (!schedule.error && unrunnable) {
        await saveSchedule({
          ...schedule,
          error: SCHEDULE_ERROR_INVALID_CRON,
          updatedAt: Date.now(),
        })
        console.warn(
          `[ScheduleStorage] Schedule "${schedule.name}" (${schedule.id}) has an unrunnable ` +
            `cron expression "${schedule.schedule.expression}" — marked ${SCHEDULE_ERROR_INVALID_CRON}`
        )
        // Only enabled schedules pause active behavior — notify for those,
        // and only when the user opted in to failure alerts.
        if (schedule.enabled && schedule.notification?.onFailure !== false) {
          await showScheduleNotification(
            scheduleText('schedule.notice.pausedTitle', `⏰ 定时任务已暂停：${schedule.name}`, {
              name: schedule.name,
            }),
            scheduleText(
              'schedule.notice.invalidCronBody',
              `Cron 表达式 "${schedule.schedule.expression}" 不再有效，请编辑或删除该任务。`,
              { expression: schedule.schedule.expression }
            )
          )
        }
      } else if (schedule.enabled && !schedule.error && !unrunnable) {
        // Re-sync the alarm so lastRunAt-based scheduling stays correct.
        await _syncScheduleAlarm(schedule)
      }
    } catch (err) {
      // One bad schedule must not abort the whole reconciliation pass.
      console.warn(`[ScheduleStorage] Reconcile failed for schedule ${schedule.id}:`, err)
    }
  }
}

// ---------------------------------------------------------------------------
// Browser Extension bridge — sync alarms and send notifications
// ----------------------------------------------------------------------------

declare global {
  interface Window {
    __agentWeb?: {
      scheduleRegisterAlarm?: (
        scheduleId: string,
        nextRunTime: number
      ) => Promise<{ ok: boolean; error?: string }>
      scheduleClearAlarm?: (scheduleId: string) => Promise<{ ok: boolean; error?: string }>
      scheduleShowNotification?: (title: string, body: string) => Promise<{ ok: boolean }>
    }
  }
}

/**
 * Sync schedule alarm state to the browser extension.
 * Registers an alarm if the schedule is enabled, clears it otherwise.
 */
async function _syncScheduleAlarm(schedule: Schedule): Promise<void> {
  if (typeof window === 'undefined' || !window.__agentWeb) return

  try {
    if (schedule.enabled && !schedule.error) {
      const lastAt = schedule.lastRunAt ?? schedule.createdAt
      const nextRun = getNextRunTime(schedule.schedule.expression, lastAt)
      if (nextRun !== null) {
        await window.__agentWeb.scheduleRegisterAlarm?.(schedule.id, nextRun)
      } else if (hasComputableOccurrence(schedule.schedule.expression)) {
        // Valid recurrence whose next occurrence is beyond the 2-year alarm
        // horizon (e.g. Feb 29 just after a leap day): keep any existing
        // extension alarm armed. Clearing it here would leave the schedule
        // dark when its (legitimate) occurrence arrives while the app is
        // closed. The heartbeat still handles it on the page side.
      } else {
        // The expression parses but has NO occurrence at all (e.g. a Feb-30
        // style date). A stale alarm from a previous session must not keep
        // firing a schedule that can never run.
        await window.__agentWeb.scheduleClearAlarm?.(schedule.id)
      }
    } else {
      await window.__agentWeb.scheduleClearAlarm?.(schedule.id)
    }
  } catch {
    // Bridge may not be available — non-fatal
  }
}

/**
 * Clear a schedule's alarm from the browser extension.
 *
 * Best-effort: a failed clear (bridge resolves `{ ok: false }` or rejects) is
 * logged and swallowed, never thrown into the caller. Alarm sync is auxiliary
 * state; failing a save/reconcile over a stuck alarm would break the primary
 * write, and the runner's cron gate stops stale alarms from dispatching
 * anything harmful regardless.
 */
async function _clearScheduleAlarm(scheduleId: string): Promise<void> {
  if (typeof window === 'undefined' || !window.__agentWeb) return
  try {
    const res = await window.__agentWeb.scheduleClearAlarm?.(scheduleId)
    if (res && !res.ok) {
      console.warn(`[ScheduleStorage] Failed to clear alarm for ${scheduleId}:`, res.error)
    }
  } catch (err) {
    console.warn(`[ScheduleStorage] Alarm clear rejected for ${scheduleId}:`, err)
  }
}

/**
 * Show a schedule notification via the browser extension.
 */
export async function showScheduleNotification(title: string, body: string): Promise<void> {
  if (typeof window === 'undefined' || !window.__agentWeb) return
  try {
    await window.__agentWeb.scheduleShowNotification?.(title, body)
  } catch {
    // Bridge may not be available — non-fatal
  }
}
