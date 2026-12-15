const test = require('node:test')
const assert = require('node:assert/strict')
const { createAgentRuntime, SCENARIOS, DEFAULT_DELAYS } = require('../services/agentRuntime')

function createFakeScheduler() {
  let sequence = 0
  const tasks = new Map()

  function scheduler(fn, delay) {
    const task = { id: ++sequence, fn, delay, cleared: false }
    tasks.set(task.id, task)
    return task
  }

  function clearScheduler(task) {
    if (!task) return
    task.cleared = true
    tasks.delete(task.id)
  }

  function next() {
    const task = [...tasks.values()].sort((a, b) => a.id - b.id)[0]
    if (!task) throw new Error('没有可执行的定时任务')
    tasks.delete(task.id)
    if (!task.cleared) task.fn()
    return task.delay
  }

  return {
    scheduler,
    clearScheduler,
    next,
    pending() {
      return [...tasks.values()]
    },
  }
}

function createHarness() {
  const scheduler = createFakeScheduler()
  let clock = 0
  const runtime = createAgentRuntime({
    scheduler: scheduler.scheduler,
    clearScheduler: scheduler.clearScheduler,
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString(),
  })
  return { scheduler, runtime }
}

function attachInitialStream(runtime, created) {
  const events = []
  created.emit('run_started', { snapshot: runtime.snapshot(created.run) })
  runtime.attachStream(created.run, (type, data) => {
    events.push({ type, data: JSON.parse(JSON.stringify(data)) })
  })
  return events
}

function advanceUntil(scheduler, runtime, runId, userId, predicate, limit = 100) {
  for (let count = 0; count < limit; count += 1) {
    const run = runtime.getRun(runId, userId)
    if (predicate(run)) return run
    scheduler.next()
  }
  throw new Error('假调度器推进次数超过上限')
}

test('默认配置与场景契约固定', () => {
  assert.deepEqual(DEFAULT_DELAYS, {
    firstStep: 300,
    betweenSteps: 400,
    knowledgeSearch: 600,
    inspectionTask: 500,
    answerChunk: 150,
    heartbeat: 15000,
  })
  assert.deepEqual(Object.keys(SCENARIOS), ['knowledge_qa', 'inspection_task', 'tool_failure'])
  assert.equal(SCENARIOS.knowledge_qa.defaultMessage, '请检索知识库并说明主变压器例行巡检的要点')
  assert.equal(
    SCENARIOS.inspection_task.defaultMessage,
    '请检索巡检规范，并创建一条主变压器巡检任务'
  )
  assert.equal(SCENARIOS.tool_failure.defaultMessage, '请检索知识库中关于红外测温的规范')
})

test('knowledge_qa：顺序流式完成，seq 连续，增量拼接与完成内容一致', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 11
  const created = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  const events = attachInitialStream(runtime, created)
  const { runId } = created.run

  assert.equal(runtime.getRun(runId, userId).state, 'running')
  assert.equal(events[0].type, 'run_started')
  assert.equal(events[0].data.seq, 1)
  assert.equal(created.run.steps.length, 4)
  assert.equal(scheduler.pending()[0].delay, 300)

  const run = advanceUntil(
    scheduler,
    runtime,
    runId,
    userId,
    (candidate) => candidate.state === 'completed'
  )

  assert.equal(scheduler.pending().length, 0)
  assert.equal(runtime.getActiveRun(userId), null)
  assert.deepEqual(
    run.steps.map((step) => step.type),
    ['analysis', 'plan', 'tool', 'answer']
  )
  assert.ok(run.steps.every((step) => step.status === 'succeeded'))

  for (let index = 1; index < events.length; index += 1) {
    assert.equal(events[index].data.seq, events[index - 1].data.seq + 1)
  }
  assert.equal(events.at(-1).type, 'run_completed')

  const deltas = events
    .filter((event) => event.type === 'message_delta')
    .map((event) => event.data.delta)
  const completedMessage = events.find((event) => event.type === 'message_completed')
  assert.equal(deltas.length, 5)
  assert.equal(deltas.join(''), completedMessage.data.content)
  assert.equal(
    run.messages.find((message) => message.role === 'assistant').content,
    completedMessage.data.content
  )
  assert.match(completedMessage.data.content, /3 条模拟知识片段/)
  assert.match(completedMessage.data.content, /设备运维手册 v2.3 §4.1/)

  const toolResult = run.steps.find((step) => step.toolCall?.name === 'knowledge_search').toolCall
  assert.equal(toolResult.status, 'succeeded')
  assert.equal(toolResult.resultSummary, '找到 3 条知识片段')
  assert.equal(toolResult.result.snippets.length, 3)

  const second = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  assert.notEqual(second.run.runId, runId)
  assert.equal(runtime.getRun(runId, userId).state, 'completed')
})

test('knowledge_qa：默认延迟按契约调度并在假调度器中推进', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 12
  const created = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  attachInitialStream(runtime, created)

  const observed = []
  while (scheduler.pending().length > 0) {
    observed.push(scheduler.next())
  }

  assert.deepEqual(observed, [300, 400, 400, 600, 400, 150, 150, 150, 150])
  assert.equal(runtime.getRun(created.run.runId, userId).state, 'completed')
})

test('inspection_task：确认后创建任务，拒绝后失败且可重试再次确认', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 21

  const first = runtime.createRun({ userId, scenario: 'inspection_task' })
  attachInitialStream(runtime, first)
  const waiting = advanceUntil(
    scheduler,
    runtime,
    first.run.runId,
    userId,
    (run) => run.state === 'waiting_confirmation'
  )
  assert.equal(scheduler.pending().length, 0)
  const waitingStep = waiting.steps.find((step) => step.toolCall?.name === 'create_inspection_task')
  assert.equal(waitingStep.status, 'waiting')
  assert.equal(waitingStep.waitingReason, 'confirmation')
  assert.equal(waitingStep.toolCall.status, 'waiting_confirmation')
  assert.equal(runtime.getActiveRun(userId).runId, first.run.runId)

  runtime.control(first.run.runId, userId, 'confirm', { decision: 'approve' })
  assert.equal(runtime.getRun(first.run.runId, userId).state, 'running')
  assert.equal(scheduler.pending()[0].delay, 500)
  const approvedStep = runtime
    .getRun(first.run.runId, userId)
    .steps.find((step) => step.toolCall?.name === 'create_inspection_task')
  assert.equal(approvedStep.waitingReason, 'tool_result')
  assert.equal(approvedStep.toolCall.status, 'running')

  const completed = advanceUntil(
    scheduler,
    runtime,
    first.run.runId,
    userId,
    (run) => run.state === 'completed'
  )
  const createdTask = completed.steps.find(
    (step) => step.toolCall?.name === 'create_inspection_task'
  ).toolCall
  assert.equal(createdTask.status, 'succeeded')
  assert.deepEqual(createdTask.result, {
    taskId: `insp-${first.run.runId.slice(0, 8)}`,
    status: 'created',
    title: '主变压器例行巡检任务',
    deviceName: '1号主变压器',
  })
  assert.equal(createdTask.resultSummary, `已创建模拟巡检任务 insp-${first.run.runId.slice(0, 8)}`)
  assert.ok(completed.steps.every((step) => step.status === 'succeeded'))

  const second = runtime.createRun({ userId, scenario: 'inspection_task' })
  const secondEvents = attachInitialStream(runtime, second)
  advanceUntil(
    scheduler,
    runtime,
    second.run.runId,
    userId,
    (run) => run.state === 'waiting_confirmation'
  )
  runtime.control(second.run.runId, userId, 'confirm', { decision: 'reject' })

  const rejected = runtime.getRun(second.run.runId, userId)
  assert.equal(rejected.state, 'failed')
  assert.equal(rejected.error.code, 'TOOL_REJECTED')
  assert.equal(rejected.error.message, '人工拒绝了工具调用')
  const rejectedStep = rejected.steps.find(
    (step) => step.toolCall?.name === 'create_inspection_task'
  )
  assert.equal(rejectedStep.status, 'failed')
  assert.equal(rejectedStep.toolCall.status, 'rejected')
  assert.equal(rejected.steps.at(-1).status, 'pending')
  assert.equal(scheduler.pending().length, 0)
  assert.ok(!secondEvents.some((event) => event.type === 'run_completed'))
  assert.ok(!secondEvents.some((event) => event.type === 'run_cancelled'))
  assert.equal(runtime.getActiveRun(userId).state, 'failed')
  assert.ok(secondEvents.some((event) => event.type === 'run_failed'))

  runtime.control(second.run.runId, userId, 'retry')
  const retried = runtime.getRun(second.run.runId, userId)
  assert.equal(retried.state, 'waiting_confirmation')
  const retriedStep = retried.steps.find((step) => step.toolCall?.name === 'create_inspection_task')
  assert.equal(retriedStep.attempt, 2)
  assert.equal(retriedStep.status, 'waiting')
  assert.equal(retriedStep.waitingReason, 'confirmation')
  assert.equal(retriedStep.toolCall.status, 'waiting_confirmation')
  assert.equal(scheduler.pending().length, 0)

  runtime.control(second.run.runId, userId, 'confirm', { decision: 'approve' })
  const retriedCompleted = advanceUntil(
    scheduler,
    runtime,
    second.run.runId,
    userId,
    (run) => run.state === 'completed'
  )
  assert.equal(
    retriedCompleted.steps.find((step) => step.toolCall?.name === 'create_inspection_task').attempt,
    2
  )
})

test('tool_failure：首次失败不推进，同一流重试成功并完成', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 31
  const created = runtime.createRun({ userId, scenario: 'tool_failure' })
  const events = attachInitialStream(runtime, created)
  const { runId } = created.run

  const failed = advanceUntil(scheduler, runtime, runId, userId, (run) => run.state === 'failed')
  assert.equal(failed.error.code, 'TOOL_ERROR')
  assert.equal(failed.error.message, '模拟工具调用失败：知识检索服务暂时不可用')
  const failedStep = failed.steps.find((step) => step.status === 'failed')
  assert.equal(failedStep.attempt, 1)
  assert.equal(failedStep.toolCall.status, 'failed')
  assert.equal(failedStep.toolCall.resultSummary, null)
  assert.equal(failed.steps.at(-1).status, 'pending')
  assert.equal(scheduler.pending().length, 0)
  assert.equal(runtime.getActiveRun(userId).state, 'failed')
  assert.ok(!events.some((event) => event.type === 'run_completed'))
  assert.ok(!events.some((event) => event.type === 'run_cancelled'))
  assert.equal(failed.messages.filter((message) => message.role === 'assistant').length, 0)

  const countBeforeRetry = events.length
  runtime.control(runId, userId, 'retry')
  const retrying = runtime.getRun(runId, userId)
  assert.equal(retrying.state, 'running')
  assert.equal(retrying.error, null)
  const retryingStep = retrying.steps.find((step) => step.id === failedStep.id)
  assert.equal(retryingStep.attempt, 2)
  assert.equal(retryingStep.status, 'waiting')
  assert.equal(retryingStep.waitingReason, 'tool_result')
  assert.equal(scheduler.pending()[0].delay, 600)

  const completed = advanceUntil(
    scheduler,
    runtime,
    runId,
    userId,
    (run) => run.state === 'completed'
  )
  assert.equal(completed.steps.find((step) => step.id === failedStep.id).attempt, 2)
  assert.ok(completed.steps.every((step) => step.status === 'succeeded'))
  assert.equal(events.at(-1).type, 'run_completed')
  assert.ok(events.length > countBeforeRetry)
  for (let index = 1; index < events.length; index += 1) {
    assert.equal(events[index].data.seq, events[index - 1].data.seq + 1)
  }
  assert.match(completed.messages.at(-1).content, /工具重试成功/)
})

test('pause/resume：清除定时推进并从游标继续，流式增量不重复不缺失', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 41
  const created = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  const events = attachInitialStream(runtime, created)
  const { runId } = created.run

  scheduler.next() // 300ms：analysis
  assert.equal(runtime.getRun(runId, userId).steps[0].status, 'succeeded')
  assert.equal(scheduler.pending()[0].delay, 400)

  runtime.control(runId, userId, 'pause')
  assert.equal(runtime.getRun(runId, userId).state, 'paused')
  assert.equal(scheduler.pending().length, 0)
  const eventCountPaused = events.length
  assert.equal(events.at(-1).type, 'run_state')
  assert.equal(events.at(-1).data.trigger, 'pause')
  assert.throws(
    () => runtime.control(runId, userId, 'pause'),
    (error) => error.statusCode === 409 && error.message === '当前状态不允许暂停'
  )
  assert.equal(events.length, eventCountPaused)

  runtime.control(runId, userId, 'resume')
  assert.equal(runtime.getRun(runId, userId).state, 'running')
  assert.equal(events.at(-1).data.trigger, 'resume')
  assert.equal(scheduler.pending()[0].delay, 400)

  advanceUntil(
    scheduler,
    runtime,
    runId,
    userId,
    (run) => run.state === 'running' && run.activeStepId === 'step-4'
  )
  assert.equal(scheduler.pending()[0].delay, 150)
  runtime.control(runId, userId, 'pause')
  const pausedAssistant = runtime
    .getRun(runId, userId)
    .messages.find((message) => message.role === 'assistant')
  const pausedContent = pausedAssistant.content
  assert.ok(pausedContent.length > 0)
  assert.equal(scheduler.pending().length, 0)
  assert.equal(pausedAssistant.status, 'streaming')

  runtime.control(runId, userId, 'resume')
  assert.equal(scheduler.pending()[0].delay, 150)
  const completed = advanceUntil(
    scheduler,
    runtime,
    runId,
    userId,
    (run) => run.state === 'completed'
  )

  const deltas = events
    .filter((event) => event.type === 'message_delta')
    .map((event) => event.data.delta)
  const assistant = completed.messages.find((message) => message.role === 'assistant')
  assert.equal(deltas.join(''), assistant.content)
  assert.equal(assistant.status, 'done')
  assert.ok(assistant.content.startsWith(pausedContent))
  assert.equal(
    events.filter((event) => event.type === 'message_completed').at(-1).data.content,
    assistant.content
  )
})

test('cancel：终态保留、幂等取消、completed 拒绝控制、新建与归属校验', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 51
  const otherUserId = 52

  const first = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  const events = attachInitialStream(runtime, first)
  const { runId } = first.run

  assert.throws(
    () => runtime.getRun(runId, otherUserId),
    (error) => error.statusCode === 404 && error.message === '运行不存在'
  )
  assert.throws(
    () => runtime.control(runId, otherUserId, 'cancel'),
    (error) => error.statusCode === 404
  )
  assert.throws(
    () => runtime.getRun('missing-run-id', userId),
    (error) => error.statusCode === 404 && error.message === '运行不存在'
  )

  assert.throws(
    () => runtime.createRun({ userId, scenario: 'knowledge_qa' }),
    (error) =>
      error.statusCode === 409 &&
      error.message === '已有进行中的运行' &&
      error.details.activeRunId === runId
  )
  const other = runtime.createRun({ userId: otherUserId, scenario: 'knowledge_qa' })
  assert.ok(other.run.runId)

  scheduler.next()
  scheduler.next()
  scheduler.next()
  assert.equal(runtime.getRun(runId, userId).activeStepId, 'step-3')
  runtime.control(runId, userId, 'cancel')
  const cancelled = runtime.getRun(runId, userId)
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(runtime.getActiveRun(userId), null)
  assert.ok(cancelled.steps.some((step) => step.status === 'cancelled'))
  assert.equal(events.at(-1).type, 'run_cancelled')
  assert.equal(events.at(-1).data.seq, cancelled._seq)
  assert.equal(scheduler.pending().length, 0)

  const seqAfterCancel = cancelled._seq
  const eventCount = events.length
  runtime.control(runId, userId, 'cancel')
  assert.equal(events.length, eventCount)
  assert.equal(runtime.getRun(runId, userId)._seq, seqAfterCancel)
  assert.equal(runtime.snapshot(cancelled).state, 'cancelled')
  assert.throws(
    () => runtime.control(runId, userId, 'pause'),
    (error) =>
      error.statusCode === 409 &&
      error.message === '当前状态不允许暂停' &&
      error.details.state === 'cancelled'
  )

  const second = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  attachInitialStream(runtime, second)
  advanceUntil(scheduler, runtime, second.run.runId, userId, (run) => run.state === 'completed')
  assert.throws(
    () => runtime.control(second.run.runId, userId, 'cancel'),
    (error) =>
      error.statusCode === 409 &&
      error.message === '当前状态不允许取消' &&
      error.details.state === 'completed'
  )
  assert.equal(runtime.getRun(runId, userId).state, 'cancelled')
})

test('cancel/detach：流式回答中的助手消息收口为 done', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 55
  const first = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  const events = attachInitialStream(runtime, first)
  const runId = first.run.runId

  advanceUntil(scheduler, runtime, runId, userId, (run) =>
    run.messages.some((message) => message.role === 'assistant' && message.status === 'streaming')
  )
  const streamingMessage = runtime
    .getRun(runId, userId)
    .messages.find((message) => message.role === 'assistant')
  assert.equal(streamingMessage.status, 'streaming')
  assert.ok(streamingMessage.content.length > 0)

  runtime.control(runId, userId, 'cancel')
  const cancelled = runtime.snapshot(runtime.getRun(runId, userId))
  const cancelledMessage = cancelled.messages.find((message) => message.role === 'assistant')
  assert.equal(cancelled.state, 'cancelled')
  assert.equal(cancelledMessage.status, 'done')
  assert.equal(cancelledMessage.content, streamingMessage.content)
  assert.equal(cancelled.steps.at(-1).status, 'cancelled')
  assert.equal(events.at(-1).type, 'run_cancelled')

  const second = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  const secondEvents = attachInitialStream(runtime, second)
  advanceUntil(scheduler, runtime, second.run.runId, userId, (run) =>
    run.messages.some((message) => message.role === 'assistant' && message.status === 'streaming')
  )
  const eventCountBeforeDetach = secondEvents.length
  runtime.detachStream(second.run)
  const detached = runtime.snapshot(runtime.getRun(second.run.runId, userId))
  const detachedMessage = detached.messages.find((message) => message.role === 'assistant')
  assert.equal(detached.state, 'cancelled')
  assert.equal(detachedMessage.status, 'done')
  assert.ok(detachedMessage.content.length > 0)
  assert.equal(detached.steps.at(-1).status, 'cancelled')
  assert.equal(secondEvents.length, eventCountBeforeDetach)
})

test('confirm：先校验运行状态，再校验 decision 参数', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 81

  const waiting = runtime.createRun({ userId, scenario: 'inspection_task' })
  attachInitialStream(runtime, waiting)
  advanceUntil(
    scheduler,
    runtime,
    waiting.run.runId,
    userId,
    (run) => run.state === 'waiting_confirmation'
  )

  for (const payload of [{ decision: 'maybe' }, {}, undefined]) {
    assert.throws(
      () => runtime.control(waiting.run.runId, userId, 'confirm', payload),
      (error) => error.statusCode === 400 && error.message === '请求参数错误'
    )
  }
  assert.equal(runtime.getRun(waiting.run.runId, userId).state, 'waiting_confirmation')

  runtime.control(waiting.run.runId, userId, 'cancel')
  for (const payload of [{ decision: 'maybe' }, undefined]) {
    assert.throws(
      () => runtime.control(waiting.run.runId, userId, 'confirm', payload),
      (error) =>
        error.statusCode === 409 &&
        error.message === '当前状态不允许确认' &&
        error.details.state === 'cancelled'
    )
  }

  const completed = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  attachInitialStream(runtime, completed)
  advanceUntil(scheduler, runtime, completed.run.runId, userId, (run) => run.state === 'completed')
  for (const payload of [{ decision: 'maybe' }, {}, undefined]) {
    assert.throws(
      () => runtime.control(completed.run.runId, userId, 'confirm', payload),
      (error) =>
        error.statusCode === 409 &&
        error.message === '当前状态不允许确认' &&
        error.details.state === 'completed'
    )
  }
})

test('参数校验、默认消息、trim 与活动运行冲突', () => {
  const { runtime } = createHarness()
  const userId = 61

  for (const invalidScenario of [
    null,
    42,
    {},
    'bad',
    'toString',
    'constructor',
    '__proto__',
    'hasOwnProperty',
    'valueOf',
  ]) {
    assert.throws(
      () => runtime.createRun({ userId, scenario: invalidScenario }),
      (error) => error.statusCode === 400 && error.message === '不支持的演示场景'
    )
  }
  for (const invalidMessage of [null, '', '   ', 42, {}, 'x'.repeat(501)]) {
    assert.throws(
      () => runtime.createRun({ userId, scenario: 'knowledge_qa', message: invalidMessage }),
      (error) => error.statusCode === 400 && error.message === '消息内容不合法'
    )
  }
  assert.equal(runtime.getActiveRun(userId), null)

  const defaultRun = runtime.createRun({ userId, scenario: 'knowledge_qa', message: undefined })
  assert.equal(defaultRun.run.userMessage, SCENARIOS.knowledge_qa.defaultMessage)
  runtime.control(defaultRun.run.runId, userId, 'cancel')

  const customRun = runtime.createRun({
    userId,
    scenario: 'tool_failure',
    message: '  自定义问题  ',
  })
  assert.equal(customRun.run.userMessage, '自定义问题')
  assert.equal(customRun.run.messages[0].content, '自定义问题')
  assert.equal(
    customRun.run.steps.find((step) => step.toolCall).toolCall.args.query,
    '红外测温规范'
  )
  assert.throws(
    () => runtime.control(customRun.run.runId, userId, 'confirm', { decision: 'maybe' }),
    (error) =>
      error.statusCode === 409 &&
      error.message === '当前状态不允许确认' &&
      error.details.state === 'running'
  )
})

test('SSE 断流：活动运行转 cancelled 并清活动索引，终态断流无副作用', () => {
  const { scheduler, runtime } = createHarness()
  const userId = 71
  const created = runtime.createRun({ userId, scenario: 'inspection_task' })
  const events = attachInitialStream(runtime, created)
  const { runId } = created.run

  advanceUntil(scheduler, runtime, runId, userId, (run) => run.state === 'waiting_confirmation')
  const eventCountBeforeDetach = events.length
  runtime.detachStream(created.run)
  const detached = runtime.getRun(runId, userId)
  assert.equal(detached.state, 'cancelled')
  assert.equal(runtime.getActiveRun(userId), null)
  assert.equal(scheduler.pending().length, 0)
  assert.equal(events.length, eventCountBeforeDetach)
  assert.ok(detached.steps.some((step) => step.status === 'cancelled'))

  const replacement = runtime.createRun({ userId, scenario: 'knowledge_qa' })
  attachInitialStream(runtime, replacement)
  advanceUntil(
    scheduler,
    runtime,
    replacement.run.runId,
    userId,
    (run) => run.state === 'completed'
  )
  runtime.detachStream(replacement.run)
  assert.equal(runtime.getRun(replacement.run.runId, userId).state, 'completed')
})
