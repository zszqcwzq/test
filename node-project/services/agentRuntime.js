const { randomUUID } = require('crypto')
const { BadRequestError, NotFoundError, ConflictError } = require('../errors')

const RUN_STATES = Object.freeze({
  RUNNING: 'running',
  WAITING_CONFIRMATION: 'waiting_confirmation',
  PAUSED: 'paused',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  COMPLETED: 'completed',
})

const ACTIVE_STATES = new Set([
  RUN_STATES.RUNNING,
  RUN_STATES.WAITING_CONFIRMATION,
  RUN_STATES.PAUSED,
  RUN_STATES.FAILED,
])

const DEFAULT_DELAYS = Object.freeze({
  firstStep: 300,
  betweenSteps: 400,
  knowledgeSearch: 600,
  inspectionTask: 500,
  answerChunk: 150,
  heartbeat: 15000,
})

const SCENARIOS = Object.freeze({
  knowledge_qa: Object.freeze({
    defaultMessage: '请检索知识库并说明主变压器例行巡检的要点',
    steps: ['analysis', 'plan', 'knowledge_search', 'answer'],
  }),
  inspection_task: Object.freeze({
    defaultMessage: '请检索巡检规范，并创建一条主变压器巡检任务',
    steps: ['analysis', 'plan', 'knowledge_search', 'create_inspection_task', 'answer'],
  }),
  tool_failure: Object.freeze({
    defaultMessage: '请检索知识库中关于红外测温的规范',
    steps: ['analysis', 'plan', 'knowledge_search', 'answer'],
  }),
})

const TOOLS = Object.freeze({
  knowledge_search: Object.freeze({
    name: 'knowledge_search',
    requiresConfirmation: false,
  }),
  create_inspection_task: Object.freeze({
    name: 'create_inspection_task',
    requiresConfirmation: true,
  }),
})

const KNOWLEDGE_SNIPPETS = Object.freeze([
  Object.freeze({
    id: 'kb-1',
    title: '主变压器例行巡检要点',
    source: '设备运维手册 v2.3 §4.1',
    content: '每班检查油温、油位、呼吸器及声音是否正常，记录套管接头温度……',
  }),
  Object.freeze({
    id: 'kb-2',
    title: '配电室红外测温规范',
    source: '电力安全工作规程 §6.2',
    content: '测温应在负荷稳定时段进行，重点关注开关柜触头、母排接头与电缆终端……',
  }),
  Object.freeze({
    id: 'kb-3',
    title: '巡检异常上报流程',
    source: '运维值班制度 §3.4',
    content: '发现一般缺陷填写巡检记录并通知值班长；重大缺陷立即上报并启动应急处置……',
  }),
])

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
}

function createError(code, message) {
  return { code, message }
}

function getKnowledgeQuery(run) {
  const message = run.userMessage
  if (run.scenario === 'tool_failure' || message.includes('红外')) return '红外测温规范'
  if (message.includes('异常') || message.includes('上报')) return '巡检异常上报流程'
  if (
    run.scenario === 'inspection_task' ||
    message.includes('主变压器') ||
    message.includes('巡检')
  ) {
    return '主变压器例行巡检要点'
  }
  return message
}

function createToolCall(run, stepIndex, name) {
  const args =
    name === 'knowledge_search'
      ? { query: getKnowledgeQuery(run) }
      : { title: '主变压器例行巡检任务', deviceName: '1号主变压器' }

  return {
    id: `${run.runId.slice(0, 8)}-tool-${stepIndex + 1}`,
    name,
    args,
    status: 'pending',
    resultSummary: null,
    result: null,
    error: null,
  }
}

function createStep(run, id, type, title, detail, toolName = null) {
  const index = Number(id.split('-')[1]) - 1
  return {
    id,
    type,
    title,
    status: 'pending',
    waitingReason: null,
    attempt: 1,
    detail,
    startedAt: null,
    finishedAt: null,
    error: null,
    toolCall: toolName ? createToolCall(run, index, toolName) : null,
  }
}

function buildSteps(run) {
  const scenario = SCENARIOS[run.scenario]
  const shortMessage =
    run.userMessage.length > 80 ? `${run.userMessage.slice(0, 80)}…` : run.userMessage
  const descriptions = {
    analysis: `理解用户任务：${shortMessage}`,
    plan: '拆解任务并按“知识检索 → 工具调用 → 回答生成”的顺序执行',
    knowledge_search: '检索内置模拟知识片段并整理来源',
    create_inspection_task: '创建巡检任务前等待人工确认',
    answer: '根据步骤与工具结果组织最终回答',
  }
  const titles = {
    analysis: '任务理解',
    plan: '生成执行计划',
    knowledge_search: '检索知识库',
    create_inspection_task: '创建巡检任务',
    answer: '生成回答',
  }

  return scenario.steps.map((stepName, index) => {
    const isTool = stepName === 'knowledge_search' || stepName === 'create_inspection_task'
    const type = stepName === 'answer' ? 'answer' : isTool ? 'tool' : stepName
    return createStep(
      run,
      `step-${index + 1}`,
      type,
      titles[stepName],
      descriptions[stepName],
      isTool ? stepName : null
    )
  })
}

function createDefaultMessage(scenario) {
  return SCENARIOS[scenario].defaultMessage
}

function buildAnswerChunks(run) {
  const createdStep = run.steps.find(
    (step) =>
      step.toolCall?.name === 'create_inspection_task' && step.toolCall.status === 'succeeded'
  )
  const sourceSummary =
    '本次共检索到 3 条模拟知识片段，来源包括《设备运维手册 v2.3 §4.1》《电力安全工作规程 §6.2》和《运维值班制度 §3.4》。'

  if (run.scenario === 'tool_failure') {
    return [
      '工具重试成功，已完成模拟知识检索。关于红外测温，可重点关注：',
      '1. 测温应在负荷稳定时段进行；',
      '2. 重点关注开关柜触头、母排接头与电缆终端；',
      '3. 发现异常时按巡检异常上报流程处理。',
      sourceSummary,
    ]
  }

  if (run.scenario === 'inspection_task') {
    const taskId = createdStep?.toolCall?.result?.taskId ?? `insp-${run.runId.slice(0, 8)}`
    return [
      '已根据巡检规范完成检索，并创建模拟巡检任务。',
      `任务编号：${taskId}；设备：1号主变压器；任务名称：主变压器例行巡检任务。`,
      '例行巡检应检查油温、油位、呼吸器及设备声音，并记录套管接头温度。',
      '发现一般缺陷填写巡检记录并通知值班长；重大缺陷立即上报并启动应急处置。',
      sourceSummary,
    ]
  }

  return [
    '已完成模拟知识检索。主变压器例行巡检建议重点关注：',
    '1. 每班检查油温、油位、呼吸器及设备声音是否正常；',
    '2. 记录套管接头温度，发现异常及时复核；',
    '3. 一般缺陷填写巡检记录并通知值班长，重大缺陷立即上报并启动应急处置。',
    sourceSummary,
  ]
}

function createAgentRuntime(options = {}) {
  const {
    scheduler = setTimeout,
    clearScheduler = clearTimeout,
    now = () => new Date().toISOString(),
    delays: delayOverrides = {},
  } = options
  const delays = { ...DEFAULT_DELAYS, ...delayOverrides }
  const runs = new Map()
  const activeRunByUser = new Map()

  function touch(run) {
    run.updatedAt = now()
  }

  function removeActiveRun(run) {
    if (activeRunByUser.get(run.userId) === run.runId) {
      activeRunByUser.delete(run.userId)
    }
  }

  function clearTimerOnly(run) {
    if (!run._timer) return
    clearScheduler(run._timer.handle)
    run._timer = null
  }

  function clearScheduling(run) {
    clearTimerOnly(run)
    run._pending = null
  }

  function schedule(run, delay, action) {
    clearTimerOnly(run)
    const pending = { delay, action }
    const timer = { handle: null }
    run._pending = pending
    run._timer = timer
    timer.handle = scheduler(() => {
      if (run._timer !== timer || run._pending !== pending) return
      if (run.state !== RUN_STATES.RUNNING) return
      run._timer = null
      run._pending = null
      action()
    }, delay)
  }

  function emit(run, type, payload = {}) {
    touch(run)
    const event = {
      runId: run.runId,
      seq: ++run._seq,
      ...clone(payload),
    }

    if (!run._writer) {
      run._pendingEvents.push({ type, event })
      return event
    }

    run._writer(type, event)
    if (type === 'run_completed' || type === 'run_cancelled') {
      run._writer = null
    }
    return event
  }

  function emitStep(run, step) {
    return emit(run, 'step_updated', { step })
  }

  function emitTool(run, step) {
    return emit(run, 'tool_call_updated', {
      stepId: step.id,
      toolCall: step.toolCall,
    })
  }

  function emitState(run, state, trigger, error = undefined) {
    const payload = { state, trigger }
    if (error) payload.error = error
    return emit(run, 'run_state', payload)
  }

  function createRun({ userId, scenario, message } = {}) {
    const normalizedScenario = scenario === undefined ? 'knowledge_qa' : scenario
    if (typeof normalizedScenario !== 'string' || !Object.hasOwn(SCENARIOS, normalizedScenario)) {
      throw new BadRequestError('不支持的演示场景')
    }

    let userMessage
    if (message === undefined) {
      userMessage = createDefaultMessage(normalizedScenario)
    } else {
      if (typeof message !== 'string') {
        throw new BadRequestError('消息内容不合法')
      }
      const trimmed = message.trim()
      if (trimmed.length < 1 || trimmed.length > 500) {
        throw new BadRequestError('消息内容不合法')
      }
      userMessage = trimmed
    }

    const activeRunId = activeRunByUser.get(userId)
    if (activeRunId) {
      const existing = runs.get(activeRunId)
      if (existing && ACTIVE_STATES.has(existing.state)) {
        throw new ConflictError('已有进行中的运行', { activeRunId })
      }
      activeRunByUser.delete(userId)
    }

    const timestamp = now()
    const runId = randomUUID()
    const run = {
      runId,
      userId,
      scenario: normalizedScenario,
      userMessage,
      state: RUN_STATES.RUNNING,
      steps: [],
      messages: [
        {
          id: `msg-${runId.slice(0, 8)}-1`,
          role: 'user',
          content: userMessage,
          status: 'done',
        },
      ],
      activeStepId: null,
      error: null,
      createdAt: timestamp,
      updatedAt: timestamp,
      _seq: 0,
      _writer: null,
      _pendingEvents: [],
      _timer: null,
      _pending: null,
      _started: false,
      _chunks: [],
      _chunkIndex: 0,
    }
    run.steps = buildSteps(run)
    runs.set(runId, run)
    activeRunByUser.set(userId, runId)

    return {
      run,
      emit: (type, payload) => emit(run, type, payload),
    }
  }

  function getRun(runId, userId) {
    const run = runs.get(runId)
    if (!run || run.userId !== userId) {
      throw new NotFoundError('运行不存在')
    }
    return run
  }

  function snapshot(run) {
    return {
      runId: run.runId,
      scenario: run.scenario,
      userMessage: run.userMessage,
      state: run.state,
      steps: clone(run.steps),
      messages: clone(run.messages),
      activeStepId: run.activeStepId,
      error: clone(run.error),
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
    }
  }

  function getActiveRun(userId) {
    const runId = activeRunByUser.get(userId)
    if (!runId) return null
    const run = runs.get(runId)
    if (!run || !ACTIVE_STATES.has(run.state)) {
      activeRunByUser.delete(userId)
      return null
    }
    return snapshot(run)
  }

  function scheduleNextStep(run, nextIndex) {
    if (nextIndex >= run.steps.length) return
    schedule(run, delays.betweenSteps, () => startStep(run, nextIndex))
  }

  function completeAnalysisOrPlan(run, step, stepIndex) {
    step.status = 'succeeded'
    step.waitingReason = null
    step.startedAt = step.startedAt ?? now()
    step.finishedAt = now()
    step.error = null
    run.activeStepId = null
    touch(run)
    emitStep(run, step)
    scheduleNextStep(run, stepIndex + 1)
  }

  function startKnowledgeSearch(run, step, stepIndex) {
    step.status = 'waiting'
    step.waitingReason = 'tool_result'
    step.toolCall.status = 'running'
    step.toolCall.error = null
    touch(run)
    emitStep(run, step)
    emitTool(run, step)

    schedule(run, delays.knowledgeSearch, () => {
      const shouldFail =
        run.scenario === 'tool_failure' &&
        step.toolCall.name === 'knowledge_search' &&
        step.attempt === 1

      if (shouldFail) {
        const error = createError('TOOL_ERROR', '模拟工具调用失败：知识检索服务暂时不可用')
        step.status = 'failed'
        step.waitingReason = null
        step.finishedAt = now()
        step.error = error
        step.toolCall.status = 'failed'
        step.toolCall.result = null
        step.toolCall.resultSummary = null
        step.toolCall.error = error
        run.state = RUN_STATES.FAILED
        run.error = error
        run.activeStepId = step.id
        run._pending = null
        touch(run)
        emitTool(run, step)
        emitStep(run, step)
        emitState(run, RUN_STATES.FAILED, 'failure', error)
        emit(run, 'run_failed', { stepId: step.id, error })
        return
      }

      const result = { snippets: clone(KNOWLEDGE_SNIPPETS) }
      step.status = 'succeeded'
      step.waitingReason = null
      step.finishedAt = now()
      step.error = null
      step.toolCall.status = 'succeeded'
      step.toolCall.result = result
      step.toolCall.resultSummary = '找到 3 条知识片段'
      step.toolCall.error = null
      run.activeStepId = null
      touch(run)
      emitTool(run, step)
      emitStep(run, step)
      scheduleNextStep(run, stepIndex + 1)
    })
  }

  function completeInspectionTask(run, step, stepIndex) {
    const taskId = `insp-${run.runId.slice(0, 8)}`
    const result = {
      taskId,
      status: 'created',
      title: '主变压器例行巡检任务',
      deviceName: '1号主变压器',
    }
    step.status = 'succeeded'
    step.waitingReason = null
    step.finishedAt = now()
    step.error = null
    step.toolCall.status = 'succeeded'
    step.toolCall.result = result
    step.toolCall.resultSummary = `已创建模拟巡检任务 ${taskId}`
    step.toolCall.error = null
    run.activeStepId = null
    touch(run)
    emitTool(run, step)
    emitStep(run, step)
    scheduleNextStep(run, stepIndex + 1)
  }

  function startInspectionTask(run, step, stepIndex) {
    run.state = RUN_STATES.WAITING_CONFIRMATION
    step.status = 'waiting'
    step.waitingReason = 'confirmation'
    step.toolCall.status = 'waiting_confirmation'
    step.toolCall.error = null
    run.activeStepId = step.id
    touch(run)
    emitState(run, RUN_STATES.WAITING_CONFIRMATION, 'confirm_wait')
    emitStep(run, step)
    emitTool(run, step)
  }

  function completeAnswer(run, step) {
    const assistantMessage = run.messages.find((message) => message.role === 'assistant')
    if (assistantMessage) assistantMessage.status = 'done'
    step.status = 'succeeded'
    step.finishedAt = now()
    step.error = null
    run.activeStepId = null
    run.error = null
    touch(run)
    if (assistantMessage) {
      emit(run, 'message_completed', {
        messageId: assistantMessage.id,
        content: assistantMessage.content,
      })
    }
    emitStep(run, step)
    run.state = RUN_STATES.COMPLETED
    removeActiveRun(run)
    run._pending = null
    emitState(run, RUN_STATES.COMPLETED, 'complete')
    emit(run, 'run_completed')
  }

  function sendNextChunk(run, step) {
    if (run.state !== RUN_STATES.RUNNING) return
    if (run._chunkIndex >= run._chunks.length) {
      completeAnswer(run, step)
      return
    }

    const assistantMessage = run.messages.find((message) => message.role === 'assistant')
    const chunk = run._chunks[run._chunkIndex]
    run._chunkIndex += 1
    assistantMessage.content += chunk
    touch(run)
    emit(run, 'message_delta', {
      messageId: assistantMessage.id,
      delta: chunk,
    })

    if (run._chunkIndex < run._chunks.length) {
      schedule(run, delays.answerChunk, () => sendNextChunk(run, step))
    } else {
      completeAnswer(run, step)
    }
  }

  function startAnswer(run, step) {
    const assistantMessage = {
      id: `msg-${run.runId.slice(0, 8)}-2`,
      role: 'assistant',
      content: '',
      status: 'streaming',
    }
    run.messages.push(assistantMessage)
    run._chunks = buildAnswerChunks(run)
    run._chunkIndex = 0
    step.status = 'running'
    run.activeStepId = step.id
    touch(run)
    emitStep(run, step)
    sendNextChunk(run, step)
  }

  function startToolStep(run, step, stepIndex) {
    if (step.toolCall.name === TOOLS.create_inspection_task.name) {
      startInspectionTask(run, step, stepIndex)
      return
    }
    startKnowledgeSearch(run, step, stepIndex)
  }

  function startStep(run, stepIndex) {
    if (run.state !== RUN_STATES.RUNNING) return
    const step = run.steps[stepIndex]
    if (!step || step.status !== 'pending') return

    step.status = 'running'
    step.waitingReason = null
    step.startedAt = now()
    step.finishedAt = null
    step.error = null
    run.activeStepId = step.id
    touch(run)
    emitStep(run, step)

    if (step.type === 'analysis' || step.type === 'plan') {
      completeAnalysisOrPlan(run, step, stepIndex)
      return
    }
    if (step.type === 'tool') {
      startToolStep(run, step, stepIndex)
      return
    }
    if (step.type === 'answer') {
      startAnswer(run, step)
    }
  }

  function startRun(run) {
    if (run.state !== RUN_STATES.RUNNING || run._started) return
    run._started = true
    schedule(run, delays.firstStep, () => startStep(run, 0))
  }

  function attachStream(run, writeEvent) {
    if (typeof writeEvent !== 'function') {
      throw new TypeError('writeEvent 必须是函数')
    }
    if (run._writer) {
      throw new ConflictError('运行已绑定 SSE 流')
    }

    run._writer = writeEvent
    const pending = run._pendingEvents.splice(0)
    pending.forEach(({ type, event }) => run._writer(type, event))
    startRun(run)
  }

  function markActiveStepCancelled(run) {
    const activeStep = run.activeStepId
      ? run.steps.find((step) => step.id === run.activeStepId)
      : null
    if (activeStep && (activeStep.status === 'running' || activeStep.status === 'waiting')) {
      activeStep.status = 'cancelled'
      activeStep.waitingReason = null
      activeStep.finishedAt = now()
      return activeStep
    }
    return null
  }

  function closeStreamingAssistantMessages(run) {
    for (const message of run.messages) {
      if (message.role === 'assistant' && message.status === 'streaming') {
        message.status = 'done'
      }
    }
  }

  function detachStream(run) {
    if (!ACTIVE_STATES.has(run.state)) {
      run._writer = null
      return
    }

    run._writer = null
    run._pendingEvents = []
    clearScheduling(run)
    markActiveStepCancelled(run)
    closeStreamingAssistantMessages(run)
    run.state = RUN_STATES.CANCELLED
    run.activeStepId = null
    run._writer = null
    removeActiveRun(run)
    touch(run)
  }

  function pauseRun(run) {
    if (run.state !== RUN_STATES.RUNNING) {
      throw new ConflictError('当前状态不允许暂停', { state: run.state })
    }
    clearTimerOnly(run)
    run.state = RUN_STATES.PAUSED
    emitState(run, RUN_STATES.PAUSED, 'pause')
  }

  function resumeRun(run) {
    if (run.state !== RUN_STATES.PAUSED) {
      throw new ConflictError('当前状态不允许继续', { state: run.state })
    }
    run.state = RUN_STATES.RUNNING
    emitState(run, RUN_STATES.RUNNING, 'resume')

    if (run._pending) {
      const pending = run._pending
      schedule(run, pending.delay, pending.action)
    }
  }

  function cancelRun(run) {
    if (run.state === RUN_STATES.CANCELLED) return
    if (!ACTIVE_STATES.has(run.state)) {
      throw new ConflictError('当前状态不允许取消', { state: run.state })
    }

    clearScheduling(run)
    const cancelledStep = markActiveStepCancelled(run)
    closeStreamingAssistantMessages(run)
    run.state = RUN_STATES.CANCELLED
    run.activeStepId = null
    removeActiveRun(run)
    if (run._writer) {
      if (cancelledStep) emitStep(run, cancelledStep)
      emitState(run, RUN_STATES.CANCELLED, 'cancel')
      emit(run, 'run_cancelled')
    } else {
      touch(run)
    }
  }

  function confirmRun(run, decision) {
    if (run.state !== RUN_STATES.WAITING_CONFIRMATION) {
      throw new ConflictError('当前状态不允许确认', { state: run.state })
    }
    if (!['approve', 'reject'].includes(decision)) {
      throw new BadRequestError('请求参数错误')
    }

    const step = run.steps.find(
      (candidate) =>
        candidate.toolCall && candidate.toolCall.name === TOOLS.create_inspection_task.name
    )
    if (!step) {
      throw new ConflictError('当前状态不允许确认', { state: run.state })
    }

    if (decision === 'reject') {
      const error = createError('TOOL_REJECTED', '人工拒绝了工具调用')
      step.status = 'failed'
      step.waitingReason = null
      step.finishedAt = now()
      step.error = error
      step.toolCall.status = 'rejected'
      step.toolCall.error = error
      step.toolCall.result = null
      step.toolCall.resultSummary = null
      run.state = RUN_STATES.FAILED
      run.error = error
      run.activeStepId = step.id
      clearScheduling(run)
      touch(run)
      emitTool(run, step)
      emitStep(run, step)
      emitState(run, RUN_STATES.FAILED, 'reject', error)
      emit(run, 'run_failed', { stepId: step.id, error })
      return
    }

    const stepIndex = run.steps.findIndex((candidate) => candidate.id === step.id)
    run.state = RUN_STATES.RUNNING
    run.error = null
    step.status = 'waiting'
    step.waitingReason = 'tool_result'
    step.finishedAt = null
    step.error = null
    step.toolCall.status = 'running'
    step.toolCall.error = null
    step.toolCall.result = null
    step.toolCall.resultSummary = null
    run.activeStepId = step.id
    touch(run)
    emitState(run, RUN_STATES.RUNNING, 'confirm')
    emitStep(run, step)
    emitTool(run, step)
    schedule(run, delays.inspectionTask, () => completeInspectionTask(run, step, stepIndex))
  }

  function retryRun(run) {
    if (run.state !== RUN_STATES.FAILED) {
      throw new ConflictError('当前状态不允许重试', { state: run.state })
    }

    const step = run.steps.find((candidate) => candidate.status === 'failed')
    if (!step) {
      throw new ConflictError('当前状态不允许重试', { state: run.state })
    }

    clearScheduling(run)
    const stepIndex = run.steps.findIndex((candidate) => candidate.id === step.id)
    step.attempt += 1
    step.error = null
    step.finishedAt = null
    step.startedAt = now()
    step.waitingReason = null
    run.error = null
    run.activeStepId = step.id

    if (step.toolCall?.name === TOOLS.create_inspection_task.name) {
      run.state = RUN_STATES.WAITING_CONFIRMATION
      step.status = 'waiting'
      step.waitingReason = 'confirmation'
      step.toolCall.status = 'waiting_confirmation'
      step.toolCall.error = null
      step.toolCall.result = null
      step.toolCall.resultSummary = null
      touch(run)
      emitState(run, RUN_STATES.WAITING_CONFIRMATION, 'retry')
      emitStep(run, step)
      emitTool(run, step)
      return
    }

    run.state = RUN_STATES.RUNNING
    if (step.toolCall) {
      step.status = 'waiting'
      step.waitingReason = 'tool_result'
      step.toolCall.status = 'running'
      step.toolCall.error = null
      step.toolCall.result = null
      step.toolCall.resultSummary = null
      touch(run)
      emitState(run, RUN_STATES.RUNNING, 'retry')
      emitStep(run, step)
      emitTool(run, step)

      schedule(run, delays.knowledgeSearch, () => {
        if (run.state !== RUN_STATES.RUNNING) return
        const result = { snippets: clone(KNOWLEDGE_SNIPPETS) }
        step.status = 'succeeded'
        step.waitingReason = null
        step.finishedAt = now()
        step.error = null
        step.toolCall.status = 'succeeded'
        step.toolCall.result = result
        step.toolCall.resultSummary = '找到 3 条知识片段'
        step.toolCall.error = null
        run.activeStepId = null
        touch(run)
        emitTool(run, step)
        emitStep(run, step)
        scheduleNextStep(run, stepIndex + 1)
      })
      return
    }

    step.status = 'running'
    touch(run)
    emitState(run, RUN_STATES.RUNNING, 'retry')
    emitStep(run, step)
    schedule(run, delays.betweenSteps, () => {
      if (run.state !== RUN_STATES.RUNNING) return
      step.status = 'succeeded'
      step.finishedAt = now()
      step.error = null
      run.activeStepId = null
      touch(run)
      emitStep(run, step)
      scheduleNextStep(run, stepIndex + 1)
    })
  }

  function control(runId, userId, action, payload = {}) {
    const run = getRun(runId, userId)
    switch (action) {
      case 'pause':
        pauseRun(run)
        break
      case 'resume':
        resumeRun(run)
        break
      case 'cancel':
        cancelRun(run)
        break
      case 'confirm':
        confirmRun(run, payload?.decision)
        break
      case 'retry':
        retryRun(run)
        break
      default:
        throw new BadRequestError('请求参数错误')
    }
    return run
  }

  return {
    createRun,
    getRun,
    getActiveRun,
    control,
    attachStream,
    detachStream,
    snapshot,
  }
}

module.exports = {
  createAgentRuntime,
  SCENARIOS,
  TOOLS,
  DEFAULT_DELAYS,
  RUN_STATES,
}
