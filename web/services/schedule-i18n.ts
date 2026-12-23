import { t as translateStatic } from '@creatorweave/i18n'
import { useI18nStore } from '@/i18n/store'

/**
 * Translate a key with the active locale, falling back to `fallback` when the
 * key is missing. Same pattern as `i18nText` in store/conversation-message-ops:
 * non-React service code must not render raw keys when a catalog entry is
 * absent, so every call site supplies its (Chinese) legacy string as fallback.
 */
export function scheduleText(
  key: string,
  fallback: string,
  params?: Record<string, string | number>
): string {
  const locale = useI18nStore.getState().locale
  const translated = translateStatic(locale, key, params)
  return translated === key ? fallback : translated
}
