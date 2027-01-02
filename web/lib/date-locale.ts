import type { Locale } from '@creatorweave/i18n'
import { zhCN, enUS, ja, ko } from 'date-fns/locale'
import type { Locale as DateFnsLocale } from 'date-fns'

/**
 * App locale -> date-fns locale mapping shared by all relative-time formatters
 * (ChatsHome, ProjectCard, ContinueWorkCard, ProjectSwitcher). Extracted so
 * every surface formats dates with the same locale for the same app language —
 * previously four private copies had drifted (different fallbacks, and one
 * copy's unquoted `ja`/`ko` keys never matched the app's `ja-JP`/`ko-KR`
 * locale ids, silently falling back to English there).
 */
const DATE_FNS_LOCALE_MAP: Record<Locale, DateFnsLocale> = {
  'zh-CN': zhCN,
  'en-US': enUS,
  'ja-JP': ja,
  'ko-KR': ko,
}

export function getDateFnsLocale(locale: Locale): DateFnsLocale {
  return DATE_FNS_LOCALE_MAP[locale]
}
