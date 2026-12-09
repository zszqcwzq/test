import axios from 'axios'
import { ElMessage } from 'element-plus'
import { T } from '@/i18n'
import { clearAuth, getAuthToken } from './authStorage'

/** 后端统一返回结构 */
export interface ApiResult<T = unknown> {
  code: number
  msg: string
  data: T
}

const request = axios.create({
  baseURL: '/api',
  timeout: 10000,
})

// 请求拦截：自动带上 token
request.interceptors.request.use((config) => {
  const token = getAuthToken()
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

// 响应拦截：直接吐 data，统一处理 401 和错误提示
request.interceptors.response.use(
  (response) => response.data,
  (error) => {
    const status = error.response?.status
    const message = T(error.response?.data?.msg ?? '网络异常，请稍后重试')

    if (status === 401) {
      // 会话失效时清空登录态，并保留当前完整内部路径供登录后返回
      clearAuth()
      if (window.location.pathname !== '/login') {
        const redirect = `${window.location.pathname}${window.location.search}${window.location.hash}`
        window.location.replace(`/login?redirect=${encodeURIComponent(redirect)}`)
      }
    }

    ElMessage.error(message)
    return Promise.reject(error)
  },
)

export default request
