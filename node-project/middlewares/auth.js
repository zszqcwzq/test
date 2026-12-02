const jwt = require('jsonwebtoken')
const { UnauthorizedError } = require('../errors')

module.exports = (req, res, next) => {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null

  if (!token) throw new UnauthorizedError('未登录')

  let payload
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET)
  } catch (e) {
    throw new UnauthorizedError('登录已过期')
  }
  req.user = payload
  next()
}
