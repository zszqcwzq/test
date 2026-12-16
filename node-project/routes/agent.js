const crypto = require('node:crypto')
const express = require('express')
const { ConflictError, NotFoundError } = require('../errors')
const {
  normalizeMessage,
  createPlan,
  setStepStatus,
  snapshotSteps,
  buildToolCall,
  runMockTool,
  buildFinalReply,
  buildCancelReply,
  chunkText,
} = require('../services/agentFlow')
const { SSE_HEADERS, formatSseEvent } = require('../services/sse')

const router = express.Router()
const runs = new Map()
const STREAM_DELAY_MS = 50
const PLAN_STREAM_ERROR = '流处理发生错误，请重新发送'
const TOOL_STREAM_ERROR = '流处理发生错误，请重试'

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function findOwnedRun(req, runId) {
  const run = runs.get(runId)
  if (!run || run.userId !== req.user.userId) {
    throw new NotFoundError('流程不存在')
  }
  return run
}

function ensureStatus(run, expected, message) {
  if (run.status !== expected) {
    throw new ConflictError(message)
  }
}

function startSse(res) {
  res.writeHead(200, SSE_HEADERS)
  res.flushHeaders()
}

function cancelForClientAbort(run) {
  run.status = 'cancelled'
  run.cancelReason = 'client_aborted'
  run.error = null
  run.finalReply = buildCancelReply('client_aborted')
  for (const step of run.plan) {
    if (['active', 'paused', 'waiting'].includes(step.status)) {
      step.status = 'cancelled'
    }
  }
  run.activeStreamKind = null
  run.activeStream = null
}

function createStreamSender(res, run) {
  let closed = false
  let stream

  const onClose = () => {
    closed = true
    if (
      !res.writableEnded &&
      run.activeStream === stream &&
      (run.status === 'running' || run.status === 'paused')
    ) {
      cancelForClientAbort(run)
    }
  }

  res.on('close', onClose)

  stream = {
    isClosed: () => closed,
    send(event, data) {
      if (!closed && !res.writableEnded) {
        res.write(formatSseEvent(event, { runId: run.runId, ...data }))
      }
    },
    end() {
      closed = true
      res.off('close', onClose)
      if (run.activeStream === stream) {
        run.activeStream = null
        run.activeStreamKind = null
      }
      if (!res.writableEnded) {
        res.end()
      }
    },
  }

  return stream
}

function openStream(res, run, kind) {
  startSse(res)
  const stream = createStreamSender(res, run)
  run.activeStream = stream
  run.activeStreamKind = kind
  return stream
}

function sendSteps(stream, run) {
  stream.send('step_status', { steps: snapshotSteps(run.plan) })
}

async function checkpoint(run, stream) {
  await delay(STREAM_DELAY_MS)
  while (!stream.isClosed() && run.status === 'paused') {
    await delay(STREAM_DELAY_MS)
  }
  return !stream.isClosed() && run.status === 'running'
}

async function streamToolRun(res, run) {
  const stream = openStream(res, run, 'tool')

  try {
    stream.send('run_started', {})
    setStepStatus(run.plan, 'understand', 'done')
    setStepStatus(run.plan, 'tool', 'active')
    setStepStatus(run.plan, 'summarize', 'pending')
    sendSteps(stream, run)
    if (!(await checkpoint(run, stream))) return stream.end()

    const result = runMockTool(run.message, run.attempt)
    if (!result.ok) {
      if (!(await checkpoint(run, stream))) return stream.end()
      setStepStatus(run.plan, 'tool', 'failed')
      sendSteps(stream, run)
      run.status = 'failed'
      run.failedStage = 'tool'
      run.error = result.error
      run.toolResult = null
      run.finalReply = null
      stream.send('failed', { status: 'failed', error: result.error })
      return stream.end()
    }

    if (!(await checkpoint(run, stream))) return stream.end()
    run.toolResult = { output: result.output }
    stream.send('tool_result', { output: result.output })
    setStepStatus(run.plan, 'tool', 'done')
    setStepStatus(run.plan, 'summarize', 'active')
    sendSteps(stream, run)
    if (!(await checkpoint(run, stream))) return stream.end()

    const finalReply = buildFinalReply(run.message)
    for (const text of chunkText(finalReply)) {
      stream.send('delta', { text })
      if (!(await checkpoint(run, stream))) return stream.end()
    }

    setStepStatus(run.plan, 'summarize', 'done')
    sendSteps(stream, run)
    run.status = 'completed'
    run.failedStage = null
    run.error = null
    run.finalReply = finalReply
    stream.send('done', { status: 'completed', finalReply })
    return stream.end()
  } catch (error) {
    if (!stream.isClosed()) {
      if (run.status === 'running' || run.status === 'paused') {
        run.status = 'failed'
        run.failedStage = 'tool'
        run.error = TOOL_STREAM_ERROR
        run.toolResult = null
        run.finalReply = null
      }
      stream.send('error', { code: 'STREAM_ERROR', msg: TOOL_STREAM_ERROR })
    }
    stream.end()
  }
}

async function streamCancel(res, run, reason, reply) {
  const stream = openStream(res, run, null)

  try {
    stream.send('run_started', {})
    await delay(STREAM_DELAY_MS)
    if (stream.isClosed()) return stream.end()
    setStepStatus(run.plan, 'tool', 'cancelled')
    sendSteps(stream, run)
    await delay(STREAM_DELAY_MS)
    if (stream.isClosed()) return stream.end()
    stream.send('cancelled', { status: 'cancelled', reason, finalReply: reply })
  } catch (error) {
    // 拒绝/取消流程在建立短流前已是终态；流内异常不改变 cancelled 状态，也不再发送 error 事件。
  }

  stream.end()
}

router.post('/tasks', async (req, res) => {
  const message = normalizeMessage(req.body?.message)

  for (const existing of runs.values()) {
    if (
      existing.userId === req.user.userId &&
      (existing.status === 'running' || existing.status === 'paused')
    ) {
      throw new ConflictError('当前有进行中的任务，请稍后再试')
    }
  }

  for (const existing of runs.values()) {
    if (existing.userId === req.user.userId && existing.status === 'awaiting_confirmation') {
      existing.status = 'cancelled'
      existing.cancelReason = 'superseded'
      existing.finalReply = buildCancelReply('superseded')
      existing.toolResult = null
      existing.error = null
      for (const step of existing.plan) {
        if (step.status === 'waiting') step.status = 'cancelled'
      }
    }
  }

  const run = {
    userId: req.user.userId,
    runId: crypto.randomUUID(),
    message,
    status: 'running',
    activeStreamKind: null,
    activeStream: null,
    attempt: 1,
    failedStage: null,
    plan: createPlan(),
    toolCall: buildToolCall(message),
    toolResult: null,
    finalReply: null,
    error: null,
    cancelReason: null,
  }
  runs.set(run.runId, run)

  const stream = openStream(res, run, 'plan')

  try {
    stream.send('run_started', {})
    if (!(await checkpoint(run, stream))) return stream.end()
    stream.send('plan', { steps: snapshotSteps(run.plan) })
    if (!(await checkpoint(run, stream))) return stream.end()
    setStepStatus(run.plan, 'understand', 'done')
    setStepStatus(run.plan, 'tool', 'active')
    sendSteps(stream, run)
    if (!(await checkpoint(run, stream))) return stream.end()
    stream.send('tool_call', { name: run.toolCall.name, arguments: run.toolCall.arguments })
    if (!(await checkpoint(run, stream))) return stream.end()
    setStepStatus(run.plan, 'tool', 'waiting')
    sendSteps(stream, run)
    if (!(await checkpoint(run, stream))) return stream.end()
    run.status = 'awaiting_confirmation'
    stream.send('awaiting_confirmation', { status: 'awaiting_confirmation' })
    stream.end()
  } catch (error) {
    if (!stream.isClosed()) {
      if (run.status === 'running') {
        run.status = 'failed'
        run.failedStage = 'plan'
        run.error = PLAN_STREAM_ERROR
        run.toolResult = null
        run.finalReply = null
      }
      stream.send('error', { code: 'STREAM_ERROR', msg: PLAN_STREAM_ERROR })
    }
    stream.end()
  }
})

router.post('/tasks/:runId/confirm', async (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  ensureStatus(run, 'awaiting_confirmation', '当前状态不允许确认')
  run.status = 'running'
  await streamToolRun(res, run)
})

router.post('/tasks/:runId/retry', async (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  ensureStatus(run, 'failed', '当前状态不允许重试')
  if (run.failedStage !== 'tool') {
    throw new ConflictError('当前状态不允许重试')
  }
  run.status = 'running'
  run.failedStage = null
  run.attempt += 1
  await streamToolRun(res, run)
})

router.post('/tasks/:runId/pause', (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  if (
    run.status !== 'running' ||
    run.activeStreamKind !== 'tool' ||
    !run.activeStream ||
    run.activeStream.isClosed()
  ) {
    throw new ConflictError('当前状态不允许暂停')
  }

  run.status = 'paused'
  run.activeStream.send('paused', { status: 'paused' })
  for (const step of run.plan) {
    if (step.status === 'active') step.status = 'paused'
  }
  sendSteps(run.activeStream, run)
  res
    .status(200)
    .json({ code: 0, msg: 'success', data: { runId: run.runId, status: 'paused' } })
})

router.post('/tasks/:runId/resume', (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  if (run.status !== 'paused' || !run.activeStream || run.activeStream.isClosed()) {
    throw new ConflictError('当前状态不允许继续')
  }

  run.status = 'running'
  run.activeStream.send('resumed', { status: 'running' })
  for (const step of run.plan) {
    if (step.status === 'paused') step.status = 'active'
  }
  sendSteps(run.activeStream, run)
  res
    .status(200)
    .json({ code: 0, msg: 'success', data: { runId: run.runId, status: 'running' } })
})

router.post('/tasks/:runId/reject', async (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  ensureStatus(run, 'awaiting_confirmation', '当前状态不允许拒绝')
  run.status = 'cancelled'
  run.cancelReason = 'rejected'
  run.finalReply = buildCancelReply('rejected')
  run.toolResult = null
  run.error = null
  await streamCancel(res, run, 'rejected', run.finalReply)
})

router.post('/tasks/:runId/cancel', async (req, res) => {
  const run = findOwnedRun(req, req.params.runId)
  ensureStatus(run, 'awaiting_confirmation', '当前状态不允许取消')
  run.status = 'cancelled'
  run.cancelReason = 'cancelled'
  run.finalReply = buildCancelReply('cancelled')
  run.toolResult = null
  run.error = null
  await streamCancel(res, run, 'cancelled', run.finalReply)
})

module.exports = router
