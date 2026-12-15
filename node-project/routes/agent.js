const express = require('express')
const router = express.Router()
const { createAgentRuntime, DEFAULT_DELAYS } = require('../services/agentRuntime')
const { BadRequestError } = require('../errors')

const runtime = createAgentRuntime()

function writeSseEvent(res, eventType, payload) {
  res.write(`event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`)
}

router.post('/runs', (req, res) => {
  const body = req.body ?? {}
  const { run, emit } = runtime.createRun({
    userId: req.user.userId,
    scenario: body.scenario,
    message: body.message,
  })

  emit('run_started', { snapshot: runtime.snapshot(run) })

  res.status(200)
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
  res.setHeader('Cache-Control', 'no-cache, no-transform')
  res.setHeader('Connection', 'keep-alive')
  res.setHeader('X-Accel-Buffering', 'no')
  if (typeof res.flushHeaders === 'function') res.flushHeaders()

  let heartbeatTimer = null
  let closed = false

  function clearHeartbeat() {
    if (heartbeatTimer) {
      clearTimeout(heartbeatTimer)
      heartbeatTimer = null
    }
  }

  function scheduleHeartbeat() {
    clearHeartbeat()
    if (closed || !['running', 'waiting_confirmation', 'paused', 'failed'].includes(run.state)) {
      return
    }
    heartbeatTimer = setTimeout(() => {
      heartbeatTimer = null
      if (closed) return
      if (['running', 'waiting_confirmation', 'paused', 'failed'].includes(run.state)) {
        res.write(': ping\n\n')
        scheduleHeartbeat()
      }
    }, DEFAULT_DELAYS.heartbeat)
  }

  function writer(eventType, payload) {
    if (closed) return
    writeSseEvent(res, eventType, payload)
    scheduleHeartbeat()
    if (eventType === 'run_completed' || eventType === 'run_cancelled') {
      closed = true
      clearHeartbeat()
      res.end()
    }
  }

  res.on('close', () => {
    closed = true
    clearHeartbeat()
    runtime.detachStream(run)
  })

  runtime.attachStream(run, writer)
})

function handleControl(action) {
  return (req, res) => {
    const run = runtime.getRun(req.params.runId, req.user.userId)
    let payload
    if (action === 'confirm') {
      const decision = req.body?.decision
      if (decision !== 'approve' && decision !== 'reject') {
        throw new BadRequestError('请求参数错误')
      }
      payload = { decision }
    }

    const controlledRun = runtime.control(run.runId, req.user.userId, action, payload)
    res.status(200).json({
      code: 0,
      msg: 'success',
      data: runtime.snapshot(controlledRun),
    })
  }
}

router.get('/runs/active', (req, res) => {
  res.status(200).json({
    code: 0,
    msg: 'success',
    data: runtime.getActiveRun(req.user.userId),
  })
})

router.get('/runs/:runId', (req, res) => {
  const run = runtime.getRun(req.params.runId, req.user.userId)
  res.status(200).json({
    code: 0,
    msg: 'success',
    data: runtime.snapshot(run),
  })
})

router.post('/runs/:runId/pause', handleControl('pause'))
router.post('/runs/:runId/resume', handleControl('resume'))
router.post('/runs/:runId/cancel', handleControl('cancel'))
router.post('/runs/:runId/confirm', handleControl('confirm'))
router.post('/runs/:runId/retry', handleControl('retry'))

module.exports = router
