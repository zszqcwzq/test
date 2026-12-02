const express = require('express')
const router = express.Router()
const bcrypt = require('bcryptjs')

const { BadRequestError, NotFoundError } = require('../errors')
const pool = require('../db')

const ROLES = ['admin', 'user']

// 用户列表（不返回密码哈希）
router.get('/list', async (req, res) => {
  const [rows] = await pool.query(
    'SELECT id, username, role, created_at FROM users ORDER BY id DESC',
  )
  res.status(200).json({ code: 0, msg: 'success', data: rows })
})

// 新增用户：可以指定角色
router.post('/add', async (req, res) => {
  const { username, password, role = 'user' } = req.body ?? {}

  if (!username || !password) throw new BadRequestError('用户名和密码必填')
  if (String(password).length < 6) throw new BadRequestError('密码至少 6 位')
  if (!ROLES.includes(role)) throw new BadRequestError('角色不合法')

  const hash = await bcrypt.hash(password, 10)
  const [result] = await pool.query(
    'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)',
    [username, hash, role],
  )

  res.status(201).json({
    code: 0,
    msg: 'success',
    data: { id: result.insertId, username, role },
  })
})

// 删除用户
router.delete('/delete/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) throw new BadRequestError('id 必须是整数')

  // 防止把自己删了，导致没人能进后台
  if (id === req.user.userId) throw new BadRequestError('不能删除当前登录的账号')

  const [result] = await pool.query('DELETE FROM users WHERE id = ?', [id])
  if (result.affectedRows === 0) throw new NotFoundError('用户不存在')

  res.status(200).json({ code: 0, msg: 'success', data: { id } })
})

module.exports = router
