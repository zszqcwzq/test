import request, { type ApiResult } from './request'

export interface AuthUser {
  userId: number
  username: string
  role: string
  permissions?: string[]
}

export interface UserInfo {
  id: number
  username: string
  role: string
  created_at?: string
}

export interface LoginResult {
  token: string
  user: AuthUser
}

export function login(username: string, password: string) {
  return request.post<unknown, ApiResult<LoginResult>>('/auth/login', { username, password })
}

export function fetchAuthSession() {
  return request.get<unknown, ApiResult<AuthUser>>('/auth/session')
}

export function fetchUsers() {
  return request.get<unknown, ApiResult<UserInfo[]>>('/user/list')
}

export function createUser(payload: { username: string; password: string; role: 'admin' | 'user' }) {
  return request.post<unknown, ApiResult<{ id: number }>>('/user/add', payload)
}

export function deleteUser(id: number) {
  return request.delete<unknown, ApiResult<{ id: number }>>(`/user/delete/${id}`)
}

export interface Overview {
  userCount: number
  deviceCount: number
  users: UserInfo[]
}

export function fetchOverview() {
  return request.get<unknown, ApiResult<Overview>>('/stats/overview')
}

export function roleLabel(role: string): string {
  if (role === 'admin') return '管理员'
  if (role === 'user') return '普通用户'
  return role
}
