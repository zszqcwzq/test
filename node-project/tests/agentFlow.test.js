const test = require('node:test')
const assert = require('node:assert/strict')
const { BadRequestError } = require('../errors')
const {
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
} = require('../services/agentFlow')
const { SSE_HEADERS, formatSseEvent } = require('../services/sse')

test('normalizeMessage 校验并返回去除首尾空白后的文本', () => {
  assert.equal(normalizeMessage('  合法任务  '), '合法任务')

  const invalidValues = [
    undefined,
    null,
    123,
    {},
    [],
    '',
    '   ',
    'a'.repeat(MAX_MESSAGE_LENGTH + 1),
  ]

  for (const value of invalidValues) {
    assert.throws(
      () => normalizeMessage(value),
      (error) => error instanceof BadRequestError && error.message === '消息内容不合法',
    )
  }
})

test('createPlan 返回独立的三步初始计划', () => {
  const first = createPlan()
  const second = createPlan()

  assert.deepEqual(first, [
    { id: 'understand', title: '理解任务', status: 'active' },
    { id: 'tool', title: '调用模拟工具 mock_lookup', status: 'pending' },
    { id: 'summarize', title: '汇总结果并回复', status: 'pending' },
  ])
  assert.notEqual(first, second)
  assert.notEqual(first[0], second[0])

  first[0].status = 'done'
  assert.equal(second[0].status, 'active')
})

test('工具调用、模拟工具与固定文案符合契约', () => {
  assert.equal(TOOL_NAME, 'mock_lookup')
  assert.equal(FAILURE_KEYWORD, '模拟失败')
  assert.deepEqual(buildToolCall('查询天气'), {
    name: 'mock_lookup',
    arguments: { query: '查询天气' },
  })
  assert.deepEqual(runMockTool('模拟失败任务', 1), {
    ok: false,
    error: '模拟工具执行失败（模拟失败场景）',
  })
  assert.deepEqual(runMockTool('模拟失败任务', 2), {
    ok: true,
    output: '模拟工具 mock_lookup 已处理：「模拟失败任务」',
  })
  assert.deepEqual(runMockTool('普通任务', 1), {
    ok: true,
    output: '模拟工具 mock_lookup 已处理：「普通任务」',
  })
  assert.equal(
    buildFinalReply('普通任务'),
    '[模拟 Agent] 已处理任务「普通任务」。这是简易全流程 Demo 的流式模拟回复，未调用真实大模型。',
  )
  assert.equal(buildCancelReply('rejected'), '已拒绝执行工具，流程已结束。')
  assert.equal(buildCancelReply('cancelled'), '流程已取消。')
  assert.equal(buildCancelReply('superseded'), '上一流程已被新任务替代。')
  assert.equal(buildCancelReply('client_aborted'), '客户端已断开连接，流程已终止。')
})

test('chunkText 按 Unicode 码点切分且可无损拼接', () => {
  const reply = buildFinalReply('测试😀任务')
  const chunks = chunkText(reply)

  assert.ok(chunks.length >= 2)
  assert.ok(chunks.every((chunk) => Array.from(chunk).length <= 6))
  assert.equal(chunks.join(''), reply)

  const emojiChunks = chunkText('😀😀😀😀😀😀😀', 3)
  assert.deepEqual(emojiChunks, ['😀😀😀', '😀😀😀', '😀'])
})

test('步骤状态辅助函数与状态枚举正确', () => {
  assert.deepEqual(STEP_STATUSES, [
    'pending',
    'active',
    'waiting',
    'paused',
    'done',
    'failed',
    'cancelled',
  ])

  const plan = createPlan()
  setStepStatus(plan, 'tool', 'waiting')
  assert.equal(plan[1].status, 'waiting')
  assert.equal(plan[0].status, 'active')

  const snapshot = snapshotSteps(plan)
  assert.deepEqual(snapshot, plan)
  assert.notEqual(snapshot, plan)
  assert.notEqual(snapshot[0], plan[0])

  snapshot[1].status = 'done'
  assert.equal(plan[1].status, 'waiting')
})

test('formatSseEvent 输出单行 data 帧与 SSE 响应头', () => {
  const frame = formatSseEvent('delta', { runId: 'run-1', text: '你好' })

  assert.ok(frame.startsWith('event: delta\n'))
  assert.ok(frame.endsWith('\n\n'))
  assert.equal(frame.split('\n').filter((line) => line.startsWith('data: ')).length, 1)

  const dataLine = frame.split('\n').find((line) => line.startsWith('data: '))
  assert.deepEqual(JSON.parse(dataLine.slice(6)), { runId: 'run-1', text: '你好' })
  assert.equal(SSE_HEADERS['Content-Type'], 'text/event-stream; charset=utf-8')
  assert.equal(SSE_HEADERS['Cache-Control'], 'no-cache, no-transform')
  assert.equal(SSE_HEADERS.Connection, 'keep-alive')
  assert.equal(SSE_HEADERS['X-Accel-Buffering'], 'no')
})
