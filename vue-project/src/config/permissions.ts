export const SUPER_ADMIN_ROLE = 'admin'

export const PAGE_PERMISSIONS = {
  dashboard: 'page.dashboard',
  users: 'page.users',
  roles: 'page.roles',
} as const

export type PagePermissionCode = (typeof PAGE_PERMISSIONS)[keyof typeof PAGE_PERMISSIONS]

export interface PermissionManifestNode {
  code: string
  name: string
  nodeType: 'group' | 'page'
  parentCode: string | null
}

export const PERMISSION_TREE: PermissionManifestNode[] = [
  {
    code: PAGE_PERMISSIONS.dashboard,
    name: '系统概览',
    nodeType: 'page',
    parentCode: null,
  },
  {
    code: 'system',
    name: '系统管理',
    nodeType: 'group',
    parentCode: null,
  },
  {
    code: PAGE_PERMISSIONS.users,
    name: '用户设置',
    nodeType: 'page',
    parentCode: 'system',
  },
  {
    code: PAGE_PERMISSIONS.roles,
    name: '角色设置',
    nodeType: 'page',
    parentCode: 'system',
  },
]

export const ACCESS_ORDER = [
  PAGE_PERMISSIONS.dashboard,
  PAGE_PERMISSIONS.users,
  PAGE_PERMISSIONS.roles,
] as const

export const ACCESS_PATHS: Record<PagePermissionCode, string> = {
  [PAGE_PERMISSIONS.dashboard]: '/dashboard',
  [PAGE_PERMISSIONS.users]: '/users',
  [PAGE_PERMISSIONS.roles]: '/roles',
}
