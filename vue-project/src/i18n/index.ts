import { createI18n } from 'vue-i18n'

export const localeOptions = [
  { value: 'zh-CN', label: '中文' },
  { value: 'en', label: 'English' },
] as const

export type AppLocale = (typeof localeOptions)[number]['value']
type LocaleDictionary = Record<string, string>

const LOCALE_STORAGE_KEY = 'app-locale'
const dictionaries = import.meta.glob<LocaleDictionary>('../locales/*.js', {
  eager: true,
  import: 'default',
})

const messages: Record<string, LocaleDictionary> = {}

for (const [path, dictionary] of Object.entries(dictionaries)) {
  const locale = path.split('/').pop()?.replace(/\.js$/, '')
  if (locale) {
    messages[locale] = dictionary
  }
}

export function isAppLocale(value: unknown): value is AppLocale {
  return localeOptions.some((option) => option.value === value)
}

export function getStoredLocale(): AppLocale {
  try {
    const locale = window.localStorage.getItem(LOCALE_STORAGE_KEY)
    return isAppLocale(locale) ? locale : 'zh-CN'
  } catch {
    return 'zh-CN'
  }
}

export const i18n = createI18n({
  legacy: false,
  locale: getStoredLocale(),
  fallbackLocale: false,
  messages: Object.fromEntries(localeOptions.map(({ value }) => [value, messages[value] ?? {}])),
  missingWarn: false,
  fallbackWarn: false,
})

export function setLocale(locale: AppLocale) {
  i18n.global.locale.value = locale
  document.documentElement.lang = locale

  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale)
  } catch {
    // Preferences still apply for the current session when storage is unavailable.
  }
}

function interpolateFallback(key: string, named?: Record<string, unknown>) {
  if (!named) return key

  return key.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    return Object.prototype.hasOwnProperty.call(named, name) ? String(named[name]) : placeholder
  })
}

/**
 * Translate a Chinese source key. Missing dictionaries and entries deliberately
 * fall back to the interpolated key so new parameterized UI text stays readable.
 */
export function T(key: string, named?: Record<string, unknown>): string {
  const locale = i18n.global.locale.value

  if (!i18n.global.te(key, locale)) {
    return interpolateFallback(key, named)
  }

  return named ? i18n.global.t(key, named, { locale }) : i18n.global.t(key, {}, { locale })
}
