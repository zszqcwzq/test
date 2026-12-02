const { ForbiddenError } = require('../errors')

/**
 * 角色校验中间件工厂
 * 用法：router.use(auth, requireRole('admin'))
 */
module.exports = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      throw new ForbiddenError('未登录')
    }
    if (!roles.includes(req.user.role)) {
      throw new ForbiddenError('没有权限，仅管理员可操作')
    }
    next()
  }
}
