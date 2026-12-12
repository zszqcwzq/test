const { AppError } = require('../errors')

module.exports = (err, req, res, next) => {
  console.error('[error]', err.name, '|', err.message)

  if (err instanceof AppError) {
    return res
      .status(err.statusCode)
      .json({ code: err.statusCode, msg: err.message, data: err.details ?? null })
  }

  const map = {
    ER_DUP_ENTRY: [409, '数据已存在'],
    ER_ROW_IS_REFERENCED_2: [409, '有关联数据，无法删除'],
    ER_DATA_TOO_LONG: [400, '内容过长'],
    ER_NO_REFERENCED_ROW_2: [400, '关联的数据不存在'],
  }

  const [status, msg] = map[err.code] || [500, '服务器错误']
  res.status(status).json({ code: status, msg, data: null })
}
