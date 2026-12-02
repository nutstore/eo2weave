/**
 * Nutstore AI (坚果云 AI) console URL — the single place that resolves
 * where the user's credit balance is managed.
 *
 * The console host is the SAME host as the gateway API base: the gateway
 * API is served under `{base}/v1`, while the console (login, credit
 * balance, top-up) lives at the root of that host. So the recharge
 * entries must resolve the host from the deployment's configured base
 * URL rather than hardcoding a hostname — a demo/deployment that points
 * at a different gateway host must not have its recharge button send
 * the user to production (and vice versa).
 *
 * Mirrors the display in the provider card's "Service URL" row.
 */
export function getNutstoreAIConsoleURL(): string {
  const DEFAULT_CONSOLE = 'https://ai.jianguoyun.com'
  const configured = process.env.NEXT_PUBLIC_JIANGUOYUN_AI_BASE_URL
  // A blank / whitespace-only value must not produce an empty console URL —
  // the recharge entry would then open about:blank.
  const base = (configured || '').trim() || DEFAULT_CONSOLE
  // Strip a trailing slash so callers can append a path safely.
  return base.replace(/\/+$/, '')
}

/**
 * Attribution query param attached to every WEB jump from EO2Weave to the
 * Nutstore AI console (recharge entries) — per ticket #520081 (黄卿明,
 * 2026-12-02): the AI-side analytics only attribute the traffic when the
 * jump carries this exact value. Fixed string by decision — do NOT derive
 * it from the current hostname (preview deployments must still attribute
 * to the production web origin).
 *
 * The console host itself is NOT hardcoded here; use together with
 * getNutstoreAIConsoleURL() (or the server-provided verification URI for
 * the device-flow authorize page, see openAuthorizationPage).
 */
export const AI_CONSOLE_UTM_SOURCE = 'weave.eo2suite.cn'

/**
 * Console URL for OUTBOUND jumps only — wraps getNutstoreAIConsoleURL()
 * with the attribution param above. Never use it for DISPLAY text (the
 * provider card's "Service URL" row shows the bare host); call
 * getNutstoreAIConsoleURL() directly there so the shown URL stays clean.
 */
export function getNutstoreAIConsoleJumpURL(): string {
  return appendQueryParamInternal(getNutstoreAIConsoleURL(), 'utm_source', AI_CONSOLE_UTM_SOURCE)
}

/** Append `key=value` with the right separator; value is URL-encoded. */
function appendQueryParamInternal(uri: string, key: string, value: string): string {
  const separator = uri.includes('?') ? '&' : '?'
  return `${uri}${separator}${key}=${encodeURIComponent(value)}`
}
