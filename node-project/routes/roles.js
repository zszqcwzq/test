const express = require('express')

const pool = require('../db')
const { ForbiddenError, NotFoundError } = require('../errors')
const requirePermission = require('../middlewares/requirePermission')
const {
  PAGE_PERMISSIONS,
  SUPER_ADMIN_ROLE,
  buildPermissionTree,
  getEffectivePermissions,
  updateRolePermissions,
} = require('../services/permissions')

const rolesRouter = express.Router()
const permissionRouter = express.Router()

rolesRouter.use(requirePermission(PAGE_PERMISSIONS.roles))
permissionRouter.use(requirePermission(PAGE_PERMISSIONS.roles))

rolesRouter.get('/list', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT r.code, r.name, r.version,
            COUNT(DISTINCT u.id) AS userCount,
            COUNT(DISTINCT CASE WHEN p.node_type = 'page' THEN p.code END) AS permissionCount
       FROM roles r
       LEFT JOIN users u ON u.role COLLATE utf8mb4_unicode_ci = r.code
       LEFT JOIN role_permissions rp ON rp.role_code = r.code
       LEFT JOIN permissions p ON p.code = rp.permission_code
      GROUP BY r.code, r.name, r.version
      ORDER BY r.name ASC, r.code ASC`,
  )

  res.status(200).json({
    code: 0,
    msg: 'success',
    data: {
      roles: rows.map((row) => ({
        ...row,
        version: Number(row.version),
        userCount: Number(row.userCount),
        permissionCount: Number(row.permissionCount),
      })),
    },
  })
})

rolesRouter.get('/:code/permissions', async (req, res) => {
  const { code } = req.params
  if (code === SUPER_ADMIN_ROLE) throw new ForbiddenError('超级管理员权限不可编辑')

  const [roleRows] = await pool.query(
    `SELECT r.code, r.name, r.version, COUNT(DISTINCT u.id) AS userCount
       FROM roles r
       LEFT JOIN users u ON u.role COLLATE utf8mb4_unicode_ci = r.code
      WHERE r.code = ?
      GROUP BY r.code, r.name, r.version`,
    [code],
  )
  const role = roleRows[0]
  if (!role) throw new NotFoundError('角色不存在')

  const [permissionRows] = await pool.query(
    `SELECT p.code
       FROM role_permissions rp
       JOIN permissions p ON p.code = rp.permission_code AND p.node_type = 'page'
      WHERE rp.role_code = ?
      ORDER BY p.sort_order ASC, p.code ASC`,
    [code],
  )
  const grantableCodes = [...(await getEffectivePermissions(req.user.role))]

  res.status(200).json({
    code: 0,
    msg: 'success',
    data: {
      role: {
        code: role.code,
        name: role.name,
        version: Number(role.version),
        userCount: Number(role.userCount),
      },
      permissionCodes: permissionRows.map((row) => row.code),
      grantableCodes,
    },
  })
})

rolesRouter.put('/:code/permissions', async (req, res) => {
  const { code } = req.params
  const { baseVersion, permissionCodes } = req.body ?? {}
  const result = await updateRolePermissions(
    code,
    baseVersion,
    permissionCodes,
    req.user.role,
  )

  res.status(200).json({ code: 0, msg: 'success', data: result })
})

permissionRouter.get('/tree', async (req, res) => {
  const [rows] = await pool.query(
    `SELECT code, name, parent_code, node_type, sort_order
       FROM permissions`,
  )

  try {
    const tree = buildPermissionTree(rows)
    res.status(200).json({ code: 0, msg: 'success', data: { tree } })
  } catch (error) {
    if (error.nodeDetails) {
      console.error('[permission-tree]', error.nodeDetails)
    }
    throw error
  }
})

module.exports = { rolesRouter, permissionRouter }
