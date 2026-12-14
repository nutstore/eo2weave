/**
 * 豆瓣 page detection.
 *
 * Deliberately a pure function on a URL string: the caller decides WHICH url to
 * judge. The 豆瓣 prompt starters judge the page the panel is currently
 * following (`useFollowedTab`), not the site the panel was launched on — a user
 * who opens the panel on 坚果云 and then switches to 豆瓣 must still get the
 * starters, and one who switches away must lose them.
 */

/** `movie.douban.com`, `www.douban.com`, bare `douban.com` — any subdomain. */
const DOUBAN_HOSTNAME = /(^|\.)douban\.com$/i

/** True when a page URL points at 豆瓣. Unparseable / empty → false. */
export function isDoubanUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false
  try {
    return DOUBAN_HOSTNAME.test(new URL(rawUrl).hostname)
  } catch {
    return false
  }
}
