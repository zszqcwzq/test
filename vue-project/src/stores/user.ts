import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { login as loginApi, type LoginResult } from '@/api/user'

export const useUserStore = defineStore('user', () => {
  const token = ref(localStorage.getItem('token') ?? '')
  const user = ref<LoginResult['user'] | null>(
    JSON.parse(localStorage.getItem('user') ?? 'null'),
  )

  // 管理员判断放在 store 里，菜单、路由守卫、页面三处共用同一份逻辑
  const isAdmin = computed(() => user.value?.role === 'admin')

  async function login(username: string, password: string) {
    const res = await loginApi(username, password)
    token.value = res.data.token
    user.value = res.data.user
    localStorage.setItem('token', res.data.token)
    localStorage.setItem('user', JSON.stringify(res.data.user))
  }

  function logout() {
    token.value = ''
    user.value = null
    localStorage.removeItem('token')
    localStorage.removeItem('user')
  }

  return { token, user, isAdmin, login, logout }
})
