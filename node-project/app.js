require('dotenv').config()
const express = require('express')
const cors = require('cors')

const app = express()
const auth = require('./middlewares/auth')
const requireRole = require('./middlewares/requireRole')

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
app.use('/stats', auth, require('./routes/stats'))

// 用户管理：先登录，再校验角色
app.use('/user', auth, requireRole('admin'), require('./routes/users'))

// 404
app.use((req, res) => {
  res.status(404).json({ code: 404, msg: 'Not Found', data: null })
})

// 错误中间件
app.use(require('./middlewares/errorHandler'))

app.listen(port, () => {
  console.log(`服务已启动: http://localhost:${port}`)
})
