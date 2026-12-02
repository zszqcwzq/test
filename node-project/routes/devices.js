const express = require('express')
const router = express.Router()

const { NotFoundError, BadRequestError } = require('../errors')

const pool = require('../db')

// 增
router.post('/add', async (req, res) => {
  const { name, type } = req.body
  const [rows] = await pool.query('INSERT INTO devices (name, type) VALUES (?, ?)', [name, type])
  const [newROW] = await pool.query('SELECT * FROM devices WHERE id = ?', [rows.insertId])
  res.status(200).json({ code: 0, msg: 'success', data: newROW })
})

// 删
router.delete('/delete/:id', async (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isInteger(id)) {
    throw new BadRequestError('id必须是整数')
  }
  const [result] = await pool.query('DELETE FROM devices WHERE id = ?', [id])
  if (result.affectedRows === 0) {
    throw new NotFoundError('设备不存在')
  }
  res.status(200).json({ code: 0, msg: 'success', data: { id } })
})

// 改
router.put('/update/:id', async (req, res) => {
  const id = Number(req.params.id)
  const { name } = req.body

  if (!Number.isInteger(id)) {
    throw new BadRequestError('id 不合法')
  }
  if (!name) {
    throw new BadRequestError('name 必填')
  }

  const [result] = await pool.query('UPDATE devices SET name = ? WHERE id = ?', [name, id])
  if (result.affectedRows === 0) {
    throw new NotFoundError('设备不存在')
  }

  const [rows] = await pool.query('SELECT * FROM devices WHERE id = ?', [id])
  res.status(200).json({ code: 0, msg: 'success', data: rows[0] })
})

// 查
router.get('/list', async (req, res) => {
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = Math.min(100, Number(req.query.pageSize) || 10)
  const keyword = req.query.keyword || ''
  const offset = (page - 1) * pageSize

  const where = keyword ? `WHERE name LIKE ?` : ''

  const params = keyword ? [`%${keyword}%`] : []

  const [rows] = await pool.query(
    `SELECT * FROM devices ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  )
  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM devices ${where}`, params)

  res.status(200).json({ code: 0, msg: 'success', data: { list: rows, total, page, pageSize } })
})

module.exports = router
