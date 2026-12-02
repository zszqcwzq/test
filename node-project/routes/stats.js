const express = require('express')
const router = express.Router()

const pool = require('../db')

// 首页概览：用户数、设备数、用户列表
router.get('/overview', async (req, res) => {
  const [[{ userCount }]] = await pool.query('SELECT COUNT(*) AS userCount FROM users')
  const [[{ deviceCount }]] = await pool.query('SELECT COUNT(*) AS deviceCount FROM devices')
  const [users] = await pool.query(
    'SELECT id, username, role, created_at FROM users ORDER BY id DESC',
  )

  res.status(200).json({
    code: 0,
    msg: 'success',
    data: { userCount, deviceCount, users },
  })
})

module.exports = router
