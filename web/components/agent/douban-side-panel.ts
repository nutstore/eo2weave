/**
 * 豆瓣 side-panel detection.
 *
 * Kept out of the component file so the starters module only exports
 * components (react-refresh), and so the composer and the empty state can
 * share one verdict instead of each re-deriving it.
 */

import { getSidePanelHostname, isSidePanelMode } from '@/agent/workspace-assistant-context'

/** `movie.douban.com`, `www.douban.com`, bare `douban.com` — any subdomain. */
const DOUBAN_HOSTNAME = /(^|\.)douban\.com$/i

/**
 * True when the side panel is bound to a 豆瓣 page.
 *
 * Uses the BINDING hostname, which is written once at panel launch. A user
 * who navigates the bound tab to another site keeps seeing the 豆瓣 block
 * until the panel is reopened — accepted for now: the alternative is an extra
 * bridge round-trip (~3s) on every empty-state mount, and the block is
 * harmless if it lingers (the questions still route through the agent, which
 * reads the LIVE page).
 */
export function isDoubanSidePanel(): boolean {
  if (!isSidePanelMode()) return false
  const hostname = getSidePanelHostname()
  return !!hostname && DOUBAN_HOSTNAME.test(hostname)
}
