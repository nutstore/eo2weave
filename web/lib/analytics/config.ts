/**
 * DataFinder (火山引擎增长分析) Web/JS SDK configuration.
 *
 * Deployment target: **SaaS 非云原生 · 国内** → `channel: 'cn'`.
 * No `channel_domain` is set: for this deployment shape the SDK resolves the
 * gator endpoints itself, and the two options are mutually exclusive (setting
 * `channel_domain` makes the SDK ignore `channel`).
 *
 * ── The switch ────────────────────────────────────────────────────────
 * Analytics ships DARK. `NEXT_PUBLIC_DATAFINDER_APP_ID` is the only switch:
 * unset or invalid → no script tag, no `init`, no `start`, no network request,
 * `track()` is a no-op. Nothing else in the app needs to know it is off.
 *
 * `NEXT_PUBLIC_*` is INLINED AT BUILD TIME by Next, not read at runtime. So:
 *   - `pnpm dev`      → restart the dev server after editing .env
 *   - production      → REBUILD; restarting the process is not enough
 * This is the single most likely operational surprise, hence the emphasis.
 *
 * ── Region gate ───────────────────────────────────────────────────────
 * The domestic and international sites are built separately, and DataFinder
 * is a domestic-only service. The gate wins over the env var, so an app_id
 * leaking into a global build pipeline still cannot start reporting.
 *
 * `IS_CN_BUILD` is a LOCAL copy rather than an import from
 * lib/deploy-region.ts. That module is mocked wholesale by several component
 * tests, and importing it here would make every `track()` call depend on the
 * mock listing this constant — a test-only failure mode leaking into
 * production code. lib/currency.ts and lib/site-footer-config.ts define their
 * own copies for the same reason.
 */

const IS_CN_BUILD = process.env.NEXT_PUBLIC_DEPLOY_REGION === 'cn'

/** Pinned SDK build. Bump deliberately — event shapes are version-coupled. */
export const DATAFINDER_SDK_VERSION = '5.2.6'

/**
 * Official CDN build of the SDK (SaaS). Private deployments must override
 * `NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC`.
 */
export const DATAFINDER_DEFAULT_SCRIPT_SRC = `https://lf3-data.volccdn.com/obj/data-static/log-sdk/collect/5.0/collect-rangers-v${DATAFINDER_SDK_VERSION}.js`

/** `cn` = SaaS 非云原生 国内. `sg` is kept for a future overseas deployment. */
export type DataFinderChannel = 'cn' | 'sg'

export interface AnalyticsConfig {
  /** True only when the region gate passes AND a valid app_id is configured. */
  enabled: boolean
  /** Numeric app_id — the SDK rejects a string here. */
  appId: number | null
  channel: DataFinderChannel
  scriptSrc: string
  /** Verbose SDK console logging. Dev only. */
  log: boolean
}

/**
 * The SDK requires `app_id` to be a NUMBER. `Number('')` is 0 and
 * `Number('abc')` is NaN, so both are rejected rather than silently
 * initialising the SDK against a broken id.
 */
export function parseAppId(raw: string | undefined): number | null {
  const trimmed = (raw || '').trim()
  if (!trimmed) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function parseChannel(raw: string | undefined): DataFinderChannel {
  return (raw || '').trim() === 'sg' ? 'sg' : 'cn'
}

export function getAnalyticsConfig(): AnalyticsConfig {
  const appId = parseAppId(process.env.NEXT_PUBLIC_DATAFINDER_APP_ID)
  const scriptSrc =
    (process.env.NEXT_PUBLIC_DATAFINDER_SCRIPT_SRC || '').trim() || DATAFINDER_DEFAULT_SCRIPT_SRC

  return {
    enabled: IS_CN_BUILD && appId !== null,
    appId,
    channel: parseChannel(process.env.NEXT_PUBLIC_DATAFINDER_CHANNEL),
    scriptSrc,
    log: process.env.NODE_ENV !== 'production',
  }
}
