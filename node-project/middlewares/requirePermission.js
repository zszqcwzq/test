const { ForbiddenError } = require('../errors')
const { getEffectivePermissions } = require('../services/permissions')

module.exports = (permissionCode) => {
  return async (req, res, next) => {
    if (!req.user) {
      throw new ForbiddenError('未登录')
    }

    const permissions = await getEffectivePermissions(req.user.role)
    if (!permissions.has(permissionCode)) {
      throw new ForbiddenError('没有权限')
    }

    next()
  }
}
