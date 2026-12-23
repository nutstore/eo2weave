import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Schedule } from '@/services/schedule-storage'

const mocks = vi.hoisted(() => ({
  notify: vi.fn<() => Promise<{ ok: boolean }>>(),
  registerAlarm: vi.fn<() => Promise<{ ok: boolean }>>(),
  clearAlarm: vi.fn<() => Promise<{ ok: boolean }>>(),
}))

// In-memory OPFS stand-in so the REAL load/save code paths run end to end.
const fileMap = new Map<string, string>()

function makeFileHandle(name: string) {
  return {
    kind: 'file' as const,
    name,
    getFile: async () => ({ text: async () => fileMap.get(name)! }),
    createWritable: async () => ({
      write: async (data: string) => {
        fileMap.set(name, data)
      },
      close: async () => {},
    }),
  }
}

const rootHandle = {
  kind: 'directory' as const,
  name: 'schedules',
  getDirectoryHandle: async () => rootHandle,
  values: async function* () {
    for (const name of [...fileMap.keys()]) yield makeFileHandle(name)
  },
  getFileHandle: async (name: string) => makeFileHandle(name),
  removeEntry: async (name: string) => {
    fileMap.delete(name)
  },
}

beforeEach(() => {
  vi.clearAllMocks()
  fileMap.clear()
  mocks.notify.mockResolvedValue({ ok: true })
  mocks.registerAlarm.mockResolvedValue({ ok: true })
  mocks.clearAlarm.mockResolvedValue({ ok: true })
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: { getDirectory: async () => rootHandle },
  })
  vi.stubGlobal('window', {
    __agentWeb: {
      scheduleRegisterAlarm: mocks.registerAlarm,
      scheduleClearAlarm: mocks.clearAlarm,
      scheduleShowNotification: mocks.notify,
    },
  })
})

async function seedSchedules(schedules: Schedule[]): Promise<void> {
  for (const s of schedules) fileMap.set(`${s.id}.json`, JSON.stringify(s))
}

function makeSchedule(overrides: Partial<Schedule> = {}): Schedule {
  return {
    id: 'sched_1',
    projectId: 'project-1',
    workspaceId: 'chat-1',
    name: 'Nightly report',
    prompt: 'Write a report',
    schedule: { type: 'cron', expression: '0 2 * * *' },
    enabled: true,
    error: null,
    createdAt: 1_000,
    updatedAt: 1_000,
    lastRunAt: null,
    lastRunNumber: 0,
    ...overrides,
  }
}

async function readStored(id: string): Promise<Schedule> {
  return JSON.parse(fileMap.get(`${id}.json`)!) as Schedule
}

describe('reconcileStoredSchedules', () => {
  it.each(['*/15/30', '*/15/30 * * * *', '*/15/30 * * * * *'])(
    'marks an enabled legacy schedule with an invalid expression and stops its alarm (%s)',
    async (expression) => {
      await seedSchedules([makeSchedule({ schedule: { type: 'cron', expression } })])

      const { reconcileStoredSchedules, SCHEDULE_ERROR_INVALID_CRON } =
        await import('@/services/schedule-storage')
      await reconcileStoredSchedules()

      const saved = await readStored('sched_1')
      expect(saved.enabled).toBe(true)
      expect(saved.error).toBe(SCHEDULE_ERROR_INVALID_CRON)
      // The alarm must stop: the error branch of _syncScheduleAlarm clears it.
      expect(mocks.clearAlarm).toHaveBeenCalledWith('sched_1')
      expect(mocks.registerAlarm).not.toHaveBeenCalled()
      expect(mocks.notify).toHaveBeenCalledTimes(1)
    }
  )

  it('marks a valid-parse but impossible expression (Feb 30) as INVALID_CRON', async () => {
    // "0 0 30 2 *" parses (isValidCron === true) but Feb 30 never exists, so
    // getNextRunTime returns null AND no occurrence exists at any horizon.
    // This is an impossible schedule, not a far-away one: reconciliation must
    // mark it (stopping alarm + heartbeat dispatch) and notify, not silently
    // just clear a stale alarm.
    await seedSchedules([makeSchedule({ schedule: { type: 'cron', expression: '0 0 30 2 *' } })])

    const { reconcileStoredSchedules, SCHEDULE_ERROR_INVALID_CRON } =
      await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    expect(mocks.registerAlarm).not.toHaveBeenCalled()
    expect(mocks.clearAlarm).toHaveBeenCalledWith('sched_1')
    const saved = await readStored('sched_1')
    expect(saved.error).toBe(SCHEDULE_ERROR_INVALID_CRON)
    expect(mocks.notify).toHaveBeenCalledTimes(1)
  })

  it('re-syncs the alarm for an enabled schedule whose expression is still valid', async () => {
    await seedSchedules([makeSchedule({ lastRunAt: 5_000 })])

    const { reconcileStoredSchedules } = await import('@/services/schedule-storage')
    const { getNextRunTime } = await import('@/utils/cron-utils')
    await reconcileStoredSchedules()

    const saved = await readStored('sched_1')
    expect(saved.error).toBeNull()
    expect(mocks.clearAlarm).not.toHaveBeenCalled()
    // Deadline must be computed from lastRunAt (5_000), not createdAt (1_000)
    // or Date.now() — an exact comparison catches a wrong-but-numeric value.
    const expected = getNextRunTime('0 2 * * *', 5_000)
    expect(expected).not.toBeNull()
    expect(mocks.registerAlarm).toHaveBeenCalledWith('sched_1', expected)
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('marks a disabled schedule with an invalid expression without notifying', async () => {
    // A disabled schedule with a now-invalid expression must still be marked:
    // the user would otherwise hit the silent stop the moment they re-enable it.
    const disabled = makeSchedule({
      id: 'sched_off',
      enabled: false,
      schedule: { type: 'cron', expression: '*/15/30' },
    })
    await seedSchedules([disabled])

    const { reconcileStoredSchedules, SCHEDULE_ERROR_INVALID_CRON } =
      await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    const saved = await readStored('sched_off')
    expect(saved.enabled).toBe(false)
    expect(saved.error).toBe(SCHEDULE_ERROR_INVALID_CRON)
    // No active behavior was paused, so no notification fires.
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('respects notification.onFailure=false when pausing an enabled schedule', async () => {
    // The user opted out of failure alerts: reconciliation must still mark the
    // schedule (stop the loop) but must not send the pause notice.
    await seedSchedules([
      makeSchedule({
        schedule: { type: 'cron', expression: '*/15/30' },
        notification: { onSuccess: true, onFailure: false },
      }),
    ])

    const { reconcileStoredSchedules, SCHEDULE_ERROR_INVALID_CRON } =
      await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    expect((await readStored('sched_1')).error).toBe(SCHEDULE_ERROR_INVALID_CRON)
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('keeps the alarm for a valid recurrence whose next run is beyond the horizon', async () => {
    // "0 0 29 2 *" (Feb 29) is feasible but its next occurrence can be years
    // past the 2-year alarm-planning horizon (e.g. queried just after a leap
    // day). That is NOT an impossible schedule: clearing the alarm would leave
    // it dark when the occurrence arrives while the app is closed.
    await seedSchedules([makeSchedule({ schedule: { type: 'cron', expression: '0 0 29 2 *' } })])

    const { reconcileStoredSchedules } = await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    expect((await readStored('sched_1')).error).toBeNull()
    expect(mocks.clearAlarm).not.toHaveBeenCalled()
  })

  it('leaves already-errored schedules untouched', async () => {
    const errored = makeSchedule({ id: 'sched_err', error: 'CONV_DELETED' })
    await seedSchedules([errored])

    const { reconcileStoredSchedules } = await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    expect(JSON.parse(fileMap.get('sched_err.json')!)).toEqual(errored)
    expect(mocks.clearAlarm).not.toHaveBeenCalled()
    expect(mocks.registerAlarm).not.toHaveBeenCalled()
    expect(mocks.notify).not.toHaveBeenCalled()
  })

  it('keeps reconciling when one schedule fails to save', async () => {
    await seedSchedules([
      makeSchedule({ id: 'sched_bad', schedule: { type: 'cron', expression: '*/15/30' } }),
      makeSchedule({ id: 'sched_good' }),
    ])
    // Make the in-memory OPFS write itself fail for sched_bad so the failure
    // is raised from saveSchedule's write (the alarm bridge swallows its own
    // errors by design, which would mask the intended failure).
    vi.spyOn(
      rootHandle as unknown as { getFileHandle: typeof rootHandle.getFileHandle },
      'getFileHandle'
    ).mockImplementationOnce(async () => {
      throw new Error('disk full')
    })

    const { reconcileStoredSchedules } = await import('@/services/schedule-storage')
    await reconcileStoredSchedules()

    // sched_bad failed mid-save, sched_good still got reconciled + its alarm.
    expect(mocks.registerAlarm).toHaveBeenCalledWith('sched_good', expect.any(Number))
    expect((await readStored('sched_good')).error).toBeNull()
  })
})
