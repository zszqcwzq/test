import request, { type ApiResult } from './request'

export interface RoleSummary {
  code: string
  name: string
  version: number
  userCount: number
  permissionCount: number
}

export interface RoleDetail {
  code: string
  name: string
  version: number
  userCount: number
}

export interface PermissionTreeNode {
  code: string
  name: string
  parentCode: string | null
  nodeType: 'group' | 'page'
  sortOrder: number
  children: PermissionTreeNode[]
}

export interface RolePermissionData {
  role: RoleDetail
  permissionCodes: string[]
  grantableCodes: string[]
}

export interface UpdateRolePermissionResult extends RoleDetail {
  permissionCodes: string[]
}

export interface ElTreeNode {
  code: string
  label: string
  nodeType: 'group' | 'page'
  children: ElTreeNode[]
  disabled: boolean
}

export function fetchPermissionTree() {
  return request.get<unknown, ApiResult<{ tree: PermissionTreeNode[] }>>('/permission/tree')
}

export function fetchRoles() {
  return request.get<unknown, ApiResult<{ roles: RoleSummary[] }>>('/role/list')
}

export function fetchRolePermissions(code: string) {
  return request.get<unknown, ApiResult<RolePermissionData>>(
    `/role/${encodeURIComponent(code)}/permissions`,
  )
}

export function updateRolePermissions(
  code: string,
  payload: { baseVersion: number; permissionCodes: string[] },
) {
  return request.put<unknown, ApiResult<UpdateRolePermissionResult>>(
    `/role/${encodeURIComponent(code)}/permissions`,
    payload,
  )
}

export function toElTreeNodes(
  nodes: PermissionTreeNode[],
  grantableCodes: string[],
  t: (value: string) => string,
): ElTreeNode[] {
  const grantable = new Set(grantableCodes)

  return nodes.map((node) => ({
    code: node.code,
    label: t(node.name),
    nodeType: node.nodeType,
    children: toElTreeNodes(node.children, grantableCodes, t),
    disabled: node.nodeType === 'group' || !grantable.has(node.code),
  }))
}
