/**
 * Product brand names — the single source of truth for code that prints the
 * product name. The domestic build ships the Chinese brand (with the
 * registration mark); the international build ships the English product name.
 *
 * Surfaces that cannot import this module keep literal copies: the extension's
 * `_locales/*\/messages.json` (manifest `__MSG_extensionName__`), the static
 * `web/public/llms.txt`, and docs markdown. Keep those in sync by hand.
 */
export const BRAND_CN = '怡氧®AI'
export const BRAND_EN = 'EO2Weave'

/** Brand name for a deployment region (CN build vs international build). */
export function brandForRegion(isCn: boolean): string {
  return isCn ? BRAND_CN : BRAND_EN
}
