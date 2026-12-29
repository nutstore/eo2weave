import { afterEach, describe, expect, it, vi } from 'vitest'

type NativeHostProbeModule = typeof import('@/lib/native-host-probe')

function installBridge(nativeHostCall: (p: { action: string }) => Promise<unknown>) {
  ;(window as unknown as { __agentWeb?: unknown }).__agentWeb = { nativeHostCall }
}

function clearBridge() {
  delete (window as unknown as { __agentWeb?: unknown }).__agentWeb
}

/** The probe keeps its cache in module scope, so every test needs a fresh module instance. */
async function loadProbe(): Promise<NativeHostProbeModule> {
  vi.resetModules()
  return import('@/lib/native-host-probe')
}

afterEach(() => {
  clearBridge()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('native host probe', () => {
  it('marks the host unreachable when the bridge is absent', async () => {
    clearBridge()
    const probe = await loadProbe()

    await probe.probeNativeHost()

    expect(probe.getNativeHostProbeState()).toBe('unreachable')
    expect(probe.isNativeHostReachable()).toBe(false)
  })

  it('treats a bridge without a callable nativeHostCall as absent', async () => {
    ;(window as unknown as { __agentWeb?: unknown }).__agentWeb = {
      nativeHostCall: 'not-a-function',
    }
    const probe = await loadProbe()

    await probe.probeNativeHost()

    expect(probe.getNativeHostProbeState()).toBe('unreachable')
    expect(probe.isNativeHostReachable()).toBe(false)
  })

  it('goes unknown -> probing -> reachable on a successful ping and notifies subscribers on each flip', async () => {
    let resolvePing!: (value: unknown) => void
    const nativeHostCall = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePing = resolve
        })
    )
    installBridge(nativeHostCall)
    const probe = await loadProbe()
    const states: string[] = []
    const unsubscribe = probe.subscribeNativeHostProbe(() => {
      states.push(probe.getNativeHostProbeState())
    })

    expect(probe.getNativeHostProbeState()).toBe('unknown')
    expect(probe.isNativeHostReachable()).toBe(false)

    const pending = probe.probeNativeHost()
    expect(probe.getNativeHostProbeState()).toBe('probing')
    expect(states).toEqual(['probing'])
    expect(nativeHostCall).toHaveBeenCalledTimes(1)
    expect(nativeHostCall).toHaveBeenCalledWith({ action: 'ping' })

    resolvePing({ ok: true, pong: true })
    await pending

    expect(probe.getNativeHostProbeState()).toBe('reachable')
    expect(probe.isNativeHostReachable()).toBe(true)
    expect(states).toEqual(['probing', 'reachable'])
    unsubscribe()
  })

  it.each([
    ['rejects', () => vi.fn().mockRejectedValue(new Error('host missing'))],
    ['resolves without ok', () => vi.fn().mockResolvedValue({})],
  ])('marks the host unreachable when the ping %s', async (_label, makeBridge) => {
    installBridge(makeBridge())
    const probe = await loadProbe()

    await probe.probeNativeHost()

    expect(probe.getNativeHostProbeState()).toBe('unreachable')
    expect(probe.isNativeHostReachable()).toBe(false)
  })

  it('times out a ping that never settles after 2 s', async () => {
    vi.useFakeTimers()
    const nativeHostCall = vi.fn(() => new Promise(() => {}))
    installBridge(nativeHostCall)
    const probe = await loadProbe()

    const pending = probe.probeNativeHost()
    expect(probe.getNativeHostProbeState()).toBe('probing')
    await vi.advanceTimersByTimeAsync(1999)
    expect(probe.getNativeHostProbeState()).toBe('probing')

    await vi.advanceTimersByTimeAsync(1)
    await pending

    expect(probe.getNativeHostProbeState()).toBe('unreachable')
    expect(probe.isNativeHostReachable()).toBe(false)
  })

  it('keeps the failure cooldown for 15 s and lets reprobeNativeHost bypass it', async () => {
    vi.useFakeTimers()
    const nativeHostCall = vi
      .fn()
      .mockRejectedValueOnce(new Error('host missing'))
      .mockResolvedValueOnce({ ok: true, pong: true })
    installBridge(nativeHostCall)
    const probe = await loadProbe()

    await probe.probeNativeHost()
    expect(nativeHostCall).toHaveBeenCalledTimes(1)
    expect(probe.getNativeHostProbeState()).toBe('unreachable')

    await vi.advanceTimersByTimeAsync(14_999)
    await probe.probeNativeHost()
    expect(nativeHostCall).toHaveBeenCalledTimes(1)

    probe.reprobeNativeHost()
    await vi.advanceTimersByTimeAsync(0)

    expect(nativeHostCall).toHaveBeenCalledTimes(2)
    expect(probe.getNativeHostProbeState()).toBe('reachable')
    expect(probe.isNativeHostReachable()).toBe(true)
  })

  it('probes again once the 15 s cooldown has passed', async () => {
    vi.useFakeTimers()
    const nativeHostCall = vi.fn().mockRejectedValue(new Error('host missing'))
    installBridge(nativeHostCall)
    const probe = await loadProbe()

    await probe.probeNativeHost()
    await vi.advanceTimersByTimeAsync(15_000)
    await probe.probeNativeHost()

    expect(nativeHostCall).toHaveBeenCalledTimes(2)
  })

  it('deduplicates concurrent probes while a ping is in flight', async () => {
    let resolvePing!: (value: unknown) => void
    const nativeHostCall = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePing = resolve
        })
    )
    installBridge(nativeHostCall)
    const probe = await loadProbe()
    const states: string[] = []
    probe.subscribeNativeHostProbe(() => {
      states.push(probe.getNativeHostProbeState())
    })

    const first = probe.probeNativeHost()
    const second = probe.probeNativeHost()
    const third = probe.probeNativeHost()

    expect(second).toBe(first)
    expect(third).toBe(first)
    expect(probe.getNativeHostProbeState()).toBe('probing')
    expect(states).toEqual(['probing'])
    expect(nativeHostCall).toHaveBeenCalledTimes(1)

    resolvePing({ ok: true, pong: true })
    await Promise.all([first, second, third])

    expect(nativeHostCall).toHaveBeenCalledTimes(1)
    expect(probe.getNativeHostProbeState()).toBe('reachable')
    expect(states).toEqual(['probing', 'reachable'])
  })

  it('does not re-ping once the host is reachable', async () => {
    const nativeHostCall = vi.fn().mockResolvedValue({ ok: true, pong: true })
    installBridge(nativeHostCall)
    const probe = await loadProbe()

    await probe.probeNativeHost()
    await probe.probeNativeHost()
    probe.reprobeNativeHost()
    await Promise.resolve()

    expect(probe.getNativeHostProbeState()).toBe('reachable')
    expect(nativeHostCall).toHaveBeenCalledTimes(1)
  })

  it('stops notifying after unsubscribe', async () => {
    const nativeHostCall = vi.fn().mockResolvedValue({ ok: true, pong: true })
    installBridge(nativeHostCall)
    const probe = await loadProbe()
    const states: string[] = []
    const unsubscribe = probe.subscribeNativeHostProbe(() => {
      states.push(probe.getNativeHostProbeState())
    })

    const pending = probe.probeNativeHost()
    expect(states).toEqual(['probing'])
    unsubscribe()
    await pending

    expect(probe.getNativeHostProbeState()).toBe('reachable')
    expect(states).toEqual(['probing'])
  })
})
