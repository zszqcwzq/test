import { computed, readonly, ref } from 'vue'
import { getStoredLocale, i18n, setLocale } from '@/i18n'

export type ThemeName = 'light' | 'dark'

export const themeOptions = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
] as const

const THEME_STORAGE_KEY = 'app-theme'
const currentTheme = ref<ThemeName>('light')

function isThemeName(value: unknown): value is ThemeName {
  return themeOptions.some((option) => option.value === value)
}

function getStoredTheme(): ThemeName {
  try {
    const theme = window.localStorage.getItem(THEME_STORAGE_KEY)
    return isThemeName(theme) ? theme : 'light'
  } catch {
    return 'light'
  }
}

export function applyTheme(theme: ThemeName) {
  currentTheme.value = theme
  document.documentElement.setAttribute('theme', theme)
  document.documentElement.classList.toggle('dark', theme === 'dark')

  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, theme)
  } catch {
    // Preferences still apply for the current session when storage is unavailable.
  }
}

export function setTheme(theme: ThemeName) {
  applyTheme(theme)
}

export function initializePreferences() {
  applyTheme(getStoredTheme())
  setLocale(getStoredLocale())
}

export const selectedTheme = readonly(currentTheme)
export const selectedLocale = computed(() => i18n.global.locale.value)
