const { randomUUID } = require('crypto')

// 每个后端进程拥有独立会话版本，进程重启后此前签发的 token 会立即失效。
module.exports = randomUUID()
