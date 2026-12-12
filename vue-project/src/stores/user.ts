import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { fetchAuthSession, login as loginApi, type AuthUser } from '@/api/user'
import { clearAuth, getAuthToken, getAuthUser, saveAuth } from '@/api/authStorage'
import { ACCESS_ORDER, ACCESS_PATHS } from '@/config/permissions'

export type AuthStatus = 'unknown' | 'authenticated' | 'anonymous'

export const useUserStore = defineStore('user', () => {
  const initialToken = getAuthToken()
  const token = ref(initialToken)
  const user = ref<AuthUser | null>(getAuthUser())
  const authStatus = ref<AuthStatus>(initialToken ? 'unknown' : 'anonymous')

  let sessionRequest: Promise<AuthUser | null> | null = null
  let authRevision = 0

  const permissions = computed(() => {
    const codes = user.value?.permissions
    return Array.isArray(codes) ? [...new Set(codes.filter((code) => typeof code === 'string'))] : []
  })

  // 仅用于角色标签展示；菜单与路由授权必须使用 permissions。
  const isAdmin = computed(() => user.value?.role === 'admin')

  function hasPermission(code: string) {
    return permissions.value.includes(code)
  }

  function firstAccessiblePath() {
    const firstCode = ACCESS_ORDER.find((code) => hasPermission(code))
    return firstCode ? ACCESS_PATHS[firstCode] : '/no-access'
  }

  function markAnonymous() {
    token.value = ''
    user.value = null
    authStatus.value = 'anonymous'
    clearAuth()
  }

  async function login(username: string, password: string) {
    const res = await loginApi(username, password)
    authRevision += 1
    token.value = res.data.token
    user.value = res.data.user
    authStatus.value = 'authenticated'
    saveAuth(res.data.token, res.data.user)
  }

  function logout() {
    authRevision += 1
    sessionRequest = null
    markAnonymous()
  }

  async function verifySession(): Promise<AuthUser | null> {
    const verificationToken = token.value
    const verificationRevision = authRevision

    try {
      const res = await fetchAuthSession()

      // 校验期间发生退出或重新登录时，不能在旧请求返回后覆盖新状态
      if (verificationRevision !== authRevision || token.value !== verificationToken) {
        return user.value
      }

      token.value = verificationToken
      user.value = res.data
      authStatus.value = 'authenticated'
      saveAuth(verificationToken, res.data)
      return res.data
    } catch {
      // fail-closed：网络错误、401 或非法会话都不允许继续访问受保护页面
      if (verificationRevision === authRevision && token.value === verificationToken) {
        authRevision += 1
        markAnonymous()
      }
      return null
    }
  }

  function ensureSession(): Promise<AuthUser | null> {
    if (!token.value) {
      if (authStatus.value !== 'anonymous' || user.value) {
        markAnonymous()
      }
      return Promise.resolve(null)
    }

    if (authStatus.value === 'authenticated') {
      return Promise.resolve(user.value)
    }

    if (!sessionRequest) {
      const pending = verifySession().finally(() => {
        if (sessionRequest === pending) {
          sessionRequest = null
        }
      })
      sessionRequest = pending
    }

    return sessionRequest
  }

  return {
    token,
    user,
    authStatus,
    permissions,
    isAdmin,
    hasPermission,
    firstAccessiblePath,
    ensureSession,
    login,
    logout,
  }
})
