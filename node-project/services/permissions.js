const pool = require('../db')
const {
  AppError,
  BadRequestError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
} = require('../errors')

const SUPER_ADMIN_ROLE = 'admin'
const PERMISSION_CACHE_TTL_MS = 30_000
const PAGE_PERMISSIONS = Object.freeze({
  dashboard: 'page.dashboard',
  users: 'page.users',
  roles: 'page.roles',
})

const permissionCache = new Map()

class PermissionTreeError extends AppError {
  constructor(nodeDetails) {
    super('权限树数据异常', 500, 'PERMISSION_TREE_INVALID')
    this.nodeDetails = nodeDetails
  }
}

function cacheKey(roleCode) {
  return roleCode === SUPER_ADMIN_ROLE ? 'super:admin' : `role:${roleCode}`
}

function sortPermissionNodes(nodes) {
  return nodes.sort((left, right) => {
    if (left.sortOrder !== right.sortOrder) return left.sortOrder - right.sortOrder
    return left.code.localeCompare(right.code)
  })
}

function treeError(code, parentCode, reason) {
  throw new PermissionTreeError({ code, parentCode, reason })
}

function buildPermissionTree(rows) {
  const nodes = new Map()

  for (const row of rows) {
    const code = typeof row.code === 'string' ? row.code : ''
    if (!code) treeError(String(row.code ?? ''), row.parent_code ?? null, '权限码为空')
    if (nodes.has(code)) treeError(code, row.parent_code ?? null, '权限码重复')

    const nodeType = row.node_type
    if (nodeType !== 'group' && nodeType !== 'page') {
      treeError(code, row.parent_code ?? null, '节点类型非法')
    }

    const sortOrder = Number(row.sort_order)
    if (!Number.isFinite(sortOrder)) {
      treeError(code, row.parent_code ?? null, '排序值非法')
    }

    nodes.set(code, {
      code,
      name: typeof row.name === 'string' ? row.name : '',
      parentCode: row.parent_code == null ? null : String(row.parent_code),
      nodeType,
      sortOrder,
      children: [],
    })
  }

  const roots = []

  for (const node of nodes.values()) {
    if (node.parentCode === node.code) {
      treeError(node.code, node.parentCode, '节点不能引用自身')
    }

    if (node.parentCode === null) {
      roots.push(node)
      continue
    }

    const parent = nodes.get(node.parentCode)
    if (!parent) {
      treeError(node.code, node.parentCode, '父节点不存在')
    }
    if (parent.nodeType === 'page') {
      treeError(node.code, node.parentCode, '页面节点不能拥有子节点')
    }
    if (node.nodeType === 'group') {
      treeError(node.code, node.parentCode, '分组节点不能作为子节点')
    }

    parent.children.push(node)
  }

  let reachableCount = 0
  for (const root of roots) {
    reachableCount += 1
    for (const child of root.children) {
      reachableCount += 1
    }
  }

  if (reachableCount !== nodes.size) {
    const reachableCodes = new Set()
    for (const root of roots) {
      reachableCodes.add(root.code)
      for (const child of root.children) reachableCodes.add(child.code)
    }
    const unreachable = [...nodes.values()].find((node) => !reachableCodes.has(node.code))
    treeError(
      unreachable?.code ?? '',
      unreachable?.parentCode ?? null,
      '节点未被任何根节点可达',
    )
  }

  for (const root of roots) {
    sortPermissionNodes(root.children)
  }

  return sortPermissionNodes(roots).map((root) => ({
    code: root.code,
    name: root.name,
    parentCode: root.parentCode,
    nodeType: root.nodeType,
    sortOrder: root.sortOrder,
    children: root.nodeType === 'group' ? root.children : [],
  }))
}

async function loadPagePermissions(connection = pool) {
  const [rows] = await connection.query(
    "SELECT code FROM permissions WHERE node_type = 'page' ORDER BY sort_order ASC, code ASC",
  )
  return rows.map((row) => row.code)
}

async function loadRolePermissions(roleCode) {
  const [rows] = await pool.query(
    `SELECT r.version, p.code
       FROM roles r
       LEFT JOIN role_permissions rp ON rp.role_code = r.code
       LEFT JOIN permissions p
         ON p.code = rp.permission_code AND p.node_type = 'page'
      WHERE r.code = ?
      ORDER BY p.sort_order ASC, p.code ASC`,
    [roleCode],
  )

  return rows.filter((row) => row.code)
}

async function getEffectivePermissions(roleCode) {
  if (typeof roleCode !== 'string' || !roleCode) {
    return new Set()
  }

  const key = cacheKey(roleCode)
  const cached = permissionCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    return new Set(cached.codes)
  }

  let codes
  let version
  if (roleCode === SUPER_ADMIN_ROLE) {
    codes = await loadPagePermissions()
    version = 0
  } else {
    const rows = await loadRolePermissions(roleCode)
    codes = rows.map((row) => row.code)
    version = Number(rows[0]?.version ?? 0)
  }

  permissionCache.set(key, {
    codes,
    version,
    expiresAt: Date.now() + PERMISSION_CACHE_TTL_MS,
  })

  return new Set(codes)
}

function invalidateRolePermissionCache(roleCode) {
  permissionCache.delete(cacheKey(roleCode))
}

function validateUpdatePayload(baseVersion, permissionCodes) {
  const validVersion = Number.isInteger(baseVersion) && baseVersion > 0
  const validCodes =
    Array.isArray(permissionCodes) &&
    permissionCodes.length <= 50 &&
    permissionCodes.every((code) => typeof code === 'string') &&
    new Set(permissionCodes).size === permissionCodes.length

  if (!validVersion || !validCodes) {
    throw new BadRequestError('请求参数错误')
  }
}

async function updateRolePermissions(roleCode, baseVersion, permissionCodes, actorRole) {
  if (roleCode === SUPER_ADMIN_ROLE) {
    throw new ForbiddenError('超级管理员权限不可编辑')
  }

  const connection = await pool.getConnection()
  let transactionOpen = false

  try {
    await connection.beginTransaction()
    transactionOpen = true

    const [roleRows] = await connection.query(
      'SELECT code, name, version FROM roles WHERE code = ? FOR UPDATE',
      [roleCode],
    )
    const role = roleRows[0]
    if (!role) throw new NotFoundError('角色不存在')

    validateUpdatePayload(baseVersion, permissionCodes)

    const [permissionRows] = await connection.query(
      "SELECT code, node_type FROM permissions ORDER BY sort_order ASC, code ASC",
    )
    const pageCodes = new Set(
      permissionRows.filter((row) => row.node_type === 'page').map((row) => row.code),
    )
    if (permissionCodes.some((code) => !pageCodes.has(code))) {
      throw new BadRequestError('权限节点不合法')
    }

    const [currentRows] = await connection.query(
      `SELECT p.code
         FROM role_permissions rp
         JOIN permissions p ON p.code = rp.permission_code AND p.node_type = 'page'
        WHERE rp.role_code = ?
        ORDER BY p.sort_order ASC, p.code ASC`,
      [roleCode],
    )
    const currentCodes = currentRows.map((row) => row.code)
    const currentSet = new Set(currentCodes)
    const requestedSet = new Set(permissionCodes)

    const actorPermissions = await getEffectivePermissions(actorRole)
    for (const code of requestedSet) {
      if (!currentSet.has(code) && !actorPermissions.has(code)) {
        throw new ForbiddenError('不能授予超出自身权限的权限')
      }
    }

    const unchanged =
      requestedSet.size === currentSet.size &&
      currentCodes.every((code) => requestedSet.has(code))

    if (unchanged) {
      await connection.commit()
      transactionOpen = false
      return {
        code: role.code,
        name: role.name,
        version: role.version,
        permissionCodes: currentCodes,
      }
    }

    if (Number(role.version) !== baseVersion) {
      throw new ConflictError('权限已被其他管理员修改，请刷新后重试', {
        currentVersion: role.version,
        permissionCodes: currentCodes,
      })
    }

    await connection.query('DELETE FROM role_permissions WHERE role_code = ?', [roleCode])
    if (permissionCodes.length > 0) {
      await connection.query(
        'INSERT INTO role_permissions (role_code, permission_code) VALUES ?',
        [permissionCodes.map((code) => [roleCode, code])],
      )
    }
    await connection.query('UPDATE roles SET version = version + 1 WHERE code = ?', [roleCode])

    const [savedRows] = await connection.query(
      `SELECT p.code
         FROM role_permissions rp
         JOIN permissions p ON p.code = rp.permission_code AND p.node_type = 'page'
        WHERE rp.role_code = ?
        ORDER BY p.sort_order ASC, p.code ASC`,
      [roleCode],
    )

    await connection.commit()
    transactionOpen = false
    invalidateRolePermissionCache(roleCode)

    return {
      code: role.code,
      name: role.name,
      version: Number(role.version) + 1,
      permissionCodes: savedRows.map((row) => row.code),
    }
  } catch (error) {
    if (transactionOpen) {
      await connection.rollback()
    }
    throw error
  } finally {
    connection.release()
  }
}

module.exports = {
  SUPER_ADMIN_ROLE,
  PAGE_PERMISSIONS,
  PermissionTreeError,
  buildPermissionTree,
  getEffectivePermissions,
  invalidateRolePermissionCache,
  updateRolePermissions,
}
