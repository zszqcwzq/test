require('dotenv').config()
const express = require('express')
const cors = require('cors')

const app = express()
const auth = require('./middlewares/auth')
const requirePermission = require('./middlewares/requirePermission')
const { PAGE_PERMISSIONS } = require('./services/permissions')
const { rolesRouter, permissionRouter } = require('./routes/roles')

const port = process.env.PORT || 3000

// 解决跨域
app.use(cors())

// 解析请求体
app.use(express.json())

// 日志
app.use(require('./middlewares/logger'))

// 路由
app.use('/auth', require('./routes/login'))
app.use('/device', auth, require('./routes/devices'))
app.use('/stats', auth, requirePermission(PAGE_PERMISSIONS.dashboard), require('./routes/stats'))

app.use('/user', auth, requirePermission(PAGE_PERMISSIONS.users), require('./routes/users'))
app.use('/role', auth, rolesRouter)
app.use('/permission', auth, permissionRouter)
app.use('/agent', auth, require('./routes/agent'))

// 404
app.use((req, res) => {
  res.status(404).json({ code: 404, msg: 'Not Found', data: null })
})

// 错误中间件
app.use(require('./middlewares/errorHandler'))

app.listen(port, () => {
  console.log(`服务已启动: http://localhost:${port}`)
})
