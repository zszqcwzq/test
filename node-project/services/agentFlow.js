const { BadRequestError } = require('../errors')

const MAX_MESSAGE_LENGTH = 500
const FAILURE_KEYWORD = '模拟失败'
const TOOL_NAME = 'mock_lookup'
const STEP_STATUSES = ['pending', 'active', 'waiting', 'paused', 'done', 'failed', 'cancelled']

function normalizeMessage(value) {
  if (typeof value !== 'string') {
    throw new BadRequestError('消息内容不合法')
  }

  const message = value.trim()
  if (message.length === 0 || message.length > MAX_MESSAGE_LENGTH) {
    throw new BadRequestError('消息内容不合法')
  }

  return message
}

function createPlan() {
  return [
    { id: 'understand', title: '理解任务', status: 'active' },
    { id: 'tool', title: '调用模拟工具 mock_lookup', status: 'pending' },
    { id: 'summarize', title: '汇总结果并回复', status: 'pending' },
  ]
}

function setStepStatus(steps, id, status) {
  const step = steps.find((item) => item.id === id)
  if (step) {
    step.status = status
  }
  return steps
}

function snapshotSteps(steps) {
  return steps.map((item) => ({ id: item.id, title: item.title, status: item.status }))
}

function buildToolCall(message) {
  return { name: TOOL_NAME, arguments: { query: message } }
}

function runMockTool(message, attempt) {
  if (message.includes(FAILURE_KEYWORD) && attempt === 1) {
    return { ok: false, error: '模拟工具执行失败（模拟失败场景）' }
  }

  return { ok: true, output: `模拟工具 mock_lookup 已处理：「${message}」` }
}

function buildFinalReply(message) {
  return `[模拟 Agent] 已处理任务「${message}」。这是简易全流程 Demo 的流式模拟回复，未调用真实大模型。`
}

function buildCancelReply(reason) {
  if (reason === 'rejected') return '已拒绝执行工具，流程已结束。'
  if (reason === 'superseded') return '上一流程已被新任务替代。'
  if (reason === 'client_aborted') return '客户端已断开连接，流程已终止。'
  return '流程已取消。'
}

function chunkText(text, size = 6) {
  const chars = Array.from(text)
  const step = Number.isInteger(size) && size > 0 ? size : 6
  const chunks = []

  for (let index = 0; index < chars.length; index += step) {
    chunks.push(chars.slice(index, index + step).join(''))
  }

  return chunks
}

module.exports = {
  MAX_MESSAGE_LENGTH,
  FAILURE_KEYWORD,
  TOOL_NAME,
  STEP_STATUSES,
  normalizeMessage,
  createPlan,
  setStepStatus,
  snapshotSteps,
  buildToolCall,
  runMockTool,
  buildFinalReply,
  buildCancelReply,
  chunkText,
}
