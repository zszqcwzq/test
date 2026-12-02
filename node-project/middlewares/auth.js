const jwt = require('jsonwebtoken')
const { UnauthorizedError } = require('../errors')
const sessionEpoch = require('../sessionEpoch')

const SESSION_INVALID_MESSAGE = '登录已失效，请重新登录'

module.exports = (req, res, next) => {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null

  if (!token) throw new UnauthorizedError(SESSION_INVALID_MESSAGE)

  let payload
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET)
  } catch (e) {
    throw new UnauthorizedError(SESSION_INVALID_MESSAGE)
  }

  if (!payload.sessionEpoch || payload.sessionEpoch !== sessionEpoch) {
    throw new UnauthorizedError(SESSION_INVALID_MESSAGE)
  }

  req.user = payload
  next()
}
