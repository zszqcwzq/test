import type { AuthUser } from './user'

const TOKEN_KEY = 'token'
const USER_KEY = 'user'

let legacyStorageCleaned = false

function cleanLegacyStorage() {
  if (legacyStorageCleaned) return

  legacyStorageCleaned = true
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
}

function isAuthUser(value: unknown): value is AuthUser {
  if (!value || typeof value !== 'object') return false

  const user = value as Partial<AuthUser>
  return (
    typeof user.userId === 'number' &&
    typeof user.username === 'string' &&
    typeof user.role === 'string' &&
    user.role.length > 0 &&
    (user.permissions === undefined ||
      (Array.isArray(user.permissions) &&
        user.permissions.every((permission) => typeof permission === 'string')))
  )
}

export function parseStoredJson(value: string | null): unknown {
  if (!value) return null

  try {
    return JSON.parse(value)
  } catch {
    return null
  }
}

export function getAuthToken() {
  cleanLegacyStorage()
  return sessionStorage.getItem(TOKEN_KEY) ?? ''
}

export function getAuthUser(): AuthUser | null {
  cleanLegacyStorage()
  const user = parseStoredJson(sessionStorage.getItem(USER_KEY))
  return isAuthUser(user) ? user : null
}

export function saveAuth(token: string, user: AuthUser) {
  cleanLegacyStorage()
  sessionStorage.setItem(TOKEN_KEY, token)
  sessionStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function clearAuth() {
  cleanLegacyStorage()
  sessionStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(USER_KEY)
}
