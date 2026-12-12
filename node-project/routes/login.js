const express = require('express')
const router = express.Router()
const { BadRequestError, UnauthorizedError } = require('../errors')
const pool = require('../db')
const auth = require('../middlewares/auth')
const sessionEpoch = require('../sessionEpoch')
const { getEffectivePermissions } = require('../services/permissions')

const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')

// 注册
router.post('/register', async (req, res) => {
  const { username, password } = req.body ?? {}
  if (!username || !password) throw new BadRequestError('用户名和密码必填')
  if (String(password).length < 6) throw new BadRequestError('密码至少 6 位')

  // 系统里还没有任何用户时，第一个注册的人就是管理员
  const [[{ count }]] = await pool.query('SELECT COUNT(*) AS count FROM users')
  const role = count === 0 ? 'admin' : 'user'

  const hash = await bcrypt.hash(password, 10)
  const [result] = await pool.query(
    'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
    [username, hash, role]
  )

  res.status(201).json({ code: 0, msg: 'success', data: { id: result.insertId, username, role } })
})

// 登录
router.post('/login', async (req, res) => {
  const { username, password } = req.body ?? {}
  if (!username || !password) throw new BadRequestError('用户名和密码必填')

  const [rows] = await pool.query('SELECT * FROM users WHERE username = ?', [username])
  const user = rows[0]

  // 用户不存在 / 密码错，统一提示，防枚举
  if (!user) throw new UnauthorizedError('用户名或密码错误')
  const ok = await bcrypt.compare(password, user.password_hash)
  if (!ok) throw new UnauthorizedError('用户名或密码错误')

  const permissions = [...(await getEffectivePermissions(user.role))]
  const userInfo = {
    userId: user.id,
    username: user.username,
    role: user.role,
    permissions,
  }

  const token = jwt.sign(
    { userId: user.id, username: user.username, role: user.role, sessionEpoch },
    process.env.JWT_SECRET,
    {
      expiresIn: '2h',
    },
  )
  res.status(200).json({ code: 0, msg: 'success', data: { token, user: userInfo } })
})

// 当前会话用户身份
router.get('/session', auth, async (req, res) => {
  const { userId, username, role } = req.user
  const permissions = [...(await getEffectivePermissions(role))]
  res.status(200).json({ code: 0, msg: 'success', data: { userId, username, role, permissions } })
})

module.exports = router
