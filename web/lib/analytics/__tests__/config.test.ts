import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * Analytics config gates (lib/analytics/config.ts).
 *
 * Two independent switches must BOTH pass before anything is reported:
 *   1. region gate — DataFinder is a domestic-only service, so the global
 *      build must stay dark even if an app_id leaks into the pipeline;
 *   2. app_id     — analytics ships dark until an id is configured.
 *
 * Region and env are read at import time, so each case re-imports the module
 * with stubbed env (same pattern as lib/__tests__/deploy-region.test.ts).
 */
describe('lib/analytics/config', () => {
  const freshImport = async () => (await import('../config')) as typeof import('../config')

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('parseAppId accepts a positive integer and rejects everything else', async () => {
    const { parseAppId } = await freshImport()
    expect(parseAppId('123456')).toBe(123456)
    expect(parseAppId(' 123456 ')).toBe(123456)
    // The SDK requires a number; a string app_id initialises against garbage.
    expect(parseAppId('')).toBeNull()
    expect(parseAppId(undefined)).toBeNull()
    expect(parseAppId('abc')).toBeNull()
    expect(parseAppId('0')).toBeNull()
    expect(parseAppId('-5')).toBeNull()
    expect(parseAppId('1.5')).toBeNull()
  })

  it('is disabled when no app_id is configured', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '')
    const { getAnalyticsConfig } = await freshImport()
    const config = getAnalyticsConfig()
    expect(config.enabled).toBe(false)
    expect(config.appId).toBeNull()
  })

  it('is disabled when the app_id is present but malformed', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', 'not-a-number')
    const { getAnalyticsConfig } = await freshImport()
    // A typo must not half-enable analytics against a NaN app_id.
    expect(getAnalyticsConfig().enabled).toBe(false)
  })

  it('is disabled in the global build even when an app_id is present', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'global')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '123456')
    const { getAnalyticsConfig } = await freshImport()
    const config = getAnalyticsConfig()
    // The region gate must win over the env var.
    expect(config.enabled).toBe(false)
    expect(config.appId).toBe(123456)
  })

  it('is enabled on the domestic build with a valid app_id', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '123456')
    const { getAnalyticsConfig } = await freshImport()
    const config = getAnalyticsConfig()
    expect(config.enabled).toBe(true)
    expect(config.appId).toBe(123456)
  })

  it('defaults to the cn channel (SaaS non-cloud-native, domestic)', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '123456')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_CHANNEL', '')
    const { getAnalyticsConfig } = await freshImport()
    expect(getAnalyticsConfig().channel).toBe('cn')
  })

  it('honours an explicit channel override and falls back on junk', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '123456')

    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_CHANNEL', 'sg')
    let mod = await freshImport()
    expect(mod.getAnalyticsConfig().channel).toBe('sg')

    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_CHANNEL', 'not-a-channel')
    mod = await freshImport()
    expect(mod.getAnalyticsConfig().channel).toBe('cn')
  })

  it('uses the pinned CDN build by default and allows a private-deployment override', async () => {
    vi.stubEnv('NEXT_PUBLIC_DEPLOY_REGION', 'cn')
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_APP_ID', '123456')

    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC', '')
    let mod = await freshImport()
    expect(mod.getAnalyticsConfig().scriptSrc).toContain('collect-rangers-v5.2.6.js')

    vi.resetModules()
    vi.stubEnv('NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC', 'https://onprem.example.com/collect.js')
    mod = await freshImport()
    expect(mod.getAnalyticsConfig().scriptSrc).toBe('https://onprem.example.com/collect.js')
  })
})
