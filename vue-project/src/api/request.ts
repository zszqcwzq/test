import axios from 'axios'
import { ElMessage } from 'element-plus'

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
  const token = localStorage.getItem('token')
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
    const message = error.response?.data?.msg ?? '网络异常，请稍后重试'

    if (status === 401) {
      // token 过期或被篡改：清干净再回登录页
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      if (window.location.pathname !== '/login') {
        window.location.replace('/login')
      }
    }

    ElMessage.error(message)
    return Promise.reject(error)
  },
)

export default request
