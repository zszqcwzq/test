<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { ElMessage } from 'element-plus'
import {
  cancelAgentTaskStream,
  confirmAgentTaskStream,
  createAgentTaskStream,
  pauseAgentTask,
  rejectAgentTaskStream,
  resumeAgentTask,
  retryAgentTaskStream,
  type AgentPlanStep,
  type AgentRunStatus,
  type AgentStreamEvent,
  type AgentStreamHandle,
  type AgentStreamKind,
  type AgentToolCall,
  type StepStatus,
} from '@/api/agent'
import { T } from '@/i18n'

type Phase =
  | 'idle'
  | 'connecting'
  | 'streaming'
  | 'paused'
  | 'awaiting_confirmation'
  | 'completed'
  | 'failed'
  | 'cancelled'

type ToolState = 'selected' | 'waiting' | 'running' | 'success' | 'failed' | 'cancelled' | null

interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  streaming?: boolean
}

interface CurrentRun {
  runId: string
  plan: AgentPlanStep[]
  toolCall: AgentToolCall | null
  toolState: ToolState
  toolResult: string | null
  finalReply: string
  error: string
  cancelReason: string | null
  serverStatus: AgentRunStatus | null
}

const EXAMPLE_TASKS = ['模拟查询今天的天气', '模拟统计在线设备数量', '模拟失败：检查环境']
const MAX_TASK_LENGTH = 500

const PHASE_LABELS: Record<Phase, string> = {
  idle: '空闲',
  connecting: '连接中',
  streaming: '流式执行中',
  paused: '已暂停',
  awaiting_confirmation: '等待确认',
  completed: '已完成',
  failed: '已失败',
  cancelled: '已取消',
}

const STEP_STATUS_LABELS: Record<StepStatus, string> = {
  pending: '待执行',
  active: '进行中',
  waiting: '等待确认',
  paused: '已暂停',
  done: '已完成',
  failed: '失败',
  cancelled: '已取消',
}

const TOOL_STATE_LABELS: Record<Exclude<ToolState, null>, string> = {
  selected: '已选择',
  waiting: '等待确认',
  running: '执行中',
  success: '成功',
  failed: '失败',
  cancelled: '已取消',
}

const messages = ref<ChatMessage[]>([])
const input = ref('')
const phase = ref<Phase>('idle')
const streamKind = ref<AgentStreamKind | null>(null)
const currentRun = ref<CurrentRun | null>(null)
const requestError = ref('')
const controlError = ref('')
const controlPending = ref(false)
const canRetry = ref(false)
const previousPhase = ref<Phase | null>(null)
const previousCanRetry = ref(false)

let activeStream: AgentStreamHandle | null = null
let streamAssistantMessageId: string | null = null
let messageSeed = 0
let disposed = false

const isConnected = computed(
  () => phase.value === 'streaming' || phase.value === 'paused',
)
const connectionStatus = computed(() => {
  if (phase.value === 'connecting') return T('连接中')
  if (isConnected.value) return T('已连接')
  return T('未连接')
})
const connectionTagType = computed(() => {
  if (phase.value === 'connecting') return 'warning'
  if (isConnected.value) return 'success'
  return 'info'
})
const phaseTagType = computed(() => {
  if (phase.value === 'completed') return 'success'
  if (phase.value === 'failed') return 'danger'
  if (phase.value === 'paused' || phase.value === 'awaiting_confirmation') return 'warning'
  if (phase.value === 'streaming' || phase.value === 'connecting') return 'primary'
  return 'info'
})

const sendablePhase = computed(() =>
  ['idle', 'completed', 'cancelled', 'failed'].includes(phase.value),
)
const inputDisabled = computed(() => !sendablePhase.value)
const exampleDisabled = inputDisabled
const clearDisabled = computed(() =>
  ['connecting', 'streaming', 'paused'].includes(phase.value),
)
const canStop = computed(() =>
  ['connecting', 'streaming', 'paused'].includes(phase.value),
)
const showPause = computed(
  () => phase.value === 'streaming' && streamKind.value === 'tool',
)
const showException = computed(() => phase.value === 'failed' || Boolean(requestError.value))
const exceptionText = computed(
  () => requestError.value || currentRun.value?.error || T('执行异常'),
)
const toolStateLabel = computed(() => {
  const state = currentRun.value?.toolState
  return state ? T(TOOL_STATE_LABELS[state]) : T('未选择')
})
const toolStateTagType = computed(() => {
  const state = currentRun.value?.toolState
  if (state === 'success') return 'success'
  if (state === 'failed') return 'danger'
  if (state === 'waiting' || state === 'running') return 'warning'
  if (state === 'selected') return 'primary'
  return 'info'
})
const toolErrorText = computed(() => {
  const run = currentRun.value
  if (!run || run.toolState !== 'failed') return ''
  return run.error || requestError.value
})

function formatText(key: string, named: Record<string, string | number>) {
  const template = T(key)
  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    return Object.prototype.hasOwnProperty.call(named, name) ? String(named[name]) : placeholder
  })
}

function cloneSteps(steps: AgentPlanStep[]): AgentPlanStep[] {
  return steps.map((step) => ({ ...step }))
}

function createRunState(): CurrentRun {
  return {
    runId: '',
    plan: [],
    toolCall: null,
    toolState: null,
    toolResult: null,
    finalReply: '',
    error: '',
    cancelReason: null,
    serverStatus: 'running',
  }
}

function nextMessageId() {
  messageSeed += 1
  return `message-${messageSeed}`
}

function appendMessage(
  role: ChatMessage['role'],
  content: string,
  streaming = false,
): string {
  const id = nextMessageId()
  messages.value.push({ id, role, content, streaming })
  return id
}

function finishStreamingMessage(fallbackReply = '') {
  if (streamAssistantMessageId) {
    const message = messages.value.find((item) => item.id === streamAssistantMessageId)
    if (message) {
      message.streaming = false
    }
  } else if (fallbackReply) {
    appendMessage('assistant', fallbackReply)
  }
  streamAssistantMessageId = null
}

function resetSessionState() {
  activeStream?.stop()
  activeStream = null
  messages.value = []
  input.value = ''
  currentRun.value = null
  phase.value = 'idle'
  streamKind.value = null
  requestError.value = ''
  controlError.value = ''
  controlPending.value = false
  canRetry.value = false
  previousPhase.value = null
  previousCanRetry.value = false
  streamAssistantMessageId = null
}

function clearSession() {
  if (clearDisabled.value) return
  resetSessionState()
}

function selectExample(task: string) {
  if (exampleDisabled.value) return
  input.value = task
}

function restorePreStreamFailure(message: string) {
  requestError.value = message
  controlError.value = ''
  controlPending.value = false
  streamAssistantMessageId = null
  activeStream = null

  if (streamKind.value === 'create') {
    phase.value = 'idle'
    currentRun.value = null
    return
  }

  phase.value = previousPhase.value ?? 'idle'
  canRetry.value = previousCanRetry.value
}

function failInStream(message: string) {
  finishStreamingMessage()
  if (currentRun.value) {
    currentRun.value.serverStatus = 'failed'
    currentRun.value.error = message
  }
  requestError.value = message
  phase.value = 'failed'
  canRetry.value = false
  controlPending.value = false
  controlError.value = ''
  activeStream = null
  ElMessage.error(T(message))
}

function resetAfterUnauthorized() {
  resetSessionState()
}

function handleStreamEvent(event: AgentStreamEvent) {
  const run = currentRun.value
  if (!run) return

  switch (event.event) {
    case 'run_started':
      run.runId = event.data.runId
      if (streamKind.value === 'tool') {
        run.toolState = 'running'
        run.serverStatus = 'running'
        run.error = ''
      }
      break
    case 'plan': {
      run.plan = cloneSteps(event.data.steps)
      run.toolState = null
      const planText = event.data.steps
        .map((step, index) => `${index + 1}. ${step.title}`)
        .join('\n')
      appendMessage('assistant', `${T('已生成执行计划：')}\n${planText}`)
      break
    }
    case 'step_status':
      run.plan = cloneSteps(event.data.steps)
      break
    case 'tool_call':
      run.toolCall = {
        name: event.data.name,
        arguments: { query: event.data.arguments.query },
      }
      run.toolState = 'selected'
      break
    case 'awaiting_confirmation':
      run.toolState = 'waiting'
      run.serverStatus = 'awaiting_confirmation'
      phase.value = 'awaiting_confirmation'
      controlError.value = ''
      activeStream = null
      break
    case 'tool_result':
      run.toolState = 'success'
      run.toolResult = event.data.output
      appendMessage(
        'assistant',
        formatText('工具结果：{output}', { output: event.data.output }),
      )
      break
    case 'delta': {
      if (!streamAssistantMessageId) {
        streamAssistantMessageId = appendMessage('assistant', '', true)
      }
      const message = messages.value.find((item) => item.id === streamAssistantMessageId)
      if (message) {
        message.content += event.data.text
      }
      break
    }
    case 'paused':
      phase.value = 'paused'
      run.serverStatus = 'paused'
      controlError.value = ''
      break
    case 'resumed':
      phase.value = 'streaming'
      run.serverStatus = 'running'
      controlError.value = ''
      break
    case 'done':
      finishStreamingMessage(event.data.finalReply)
      run.finalReply = event.data.finalReply
      run.serverStatus = 'completed'
      run.error = ''
      run.cancelReason = null
      phase.value = 'completed'
      requestError.value = ''
      controlError.value = ''
      controlPending.value = false
      canRetry.value = false
      activeStream = null
      break
    case 'failed':
      finishStreamingMessage()
      run.toolState = 'failed'
      run.error = event.data.error
      run.serverStatus = 'failed'
      appendMessage(
        'assistant',
        formatText('任务失败：{error}', { error: event.data.error }),
      )
      requestError.value = event.data.error
      phase.value = 'failed'
      canRetry.value = true
      controlPending.value = false
      controlError.value = ''
      activeStream = null
      break
    case 'cancelled':
      finishStreamingMessage()
      run.toolState = 'cancelled'
      run.cancelReason = event.data.reason
      run.finalReply = event.data.finalReply
      run.serverStatus = 'cancelled'
      appendMessage('assistant', event.data.finalReply)
      phase.value = 'cancelled'
      requestError.value = ''
      controlError.value = ''
      controlPending.value = false
      canRetry.value = false
      activeStream = null
      break
    case 'error':
      finishStreamingMessage()
      run.error = event.data.msg
      run.serverStatus = 'failed'
      if (run.toolCall) {
        run.toolState = 'failed'
      }
      requestError.value = event.data.msg
      phase.value = 'failed'
      canRetry.value = streamKind.value === 'tool'
      controlPending.value = false
      controlError.value = ''
      activeStream = null
      ElMessage.error(T(event.data.msg))
      break
  }
}

function createStreamHandlers(onOpen: () => void) {
  return {
    onOpen,
    onEvent: handleStreamEvent,
    onHttpError(status: number, msg: string | null) {
      const message = msg || formatText('请求失败（HTTP {status}）', { status })
      restorePreStreamFailure(message)
      ElMessage.error(T(message))
    },
    onUnauthorized: resetAfterUnauthorized,
    onTimeout() {
      const message = '连接超时，请稍后重试'
      restorePreStreamFailure(message)
      ElMessage.error(T(message))
    },
    onNetworkError() {
      const message = '连接失败，请稍后重试'
      restorePreStreamFailure(message)
      ElMessage.error(T(message))
    },
    onProtocolError(kind: 'pre_stream' | 'in_stream') {
      if (kind === 'pre_stream') {
        const message = '响应格式错误'
        restorePreStreamFailure(message)
        ElMessage.error(T(message))
        return
      }
      failInStream('流数据解析失败')
    },
    onInterrupted() {
      failInStream('连接中断，响应可能不完整')
    },
  }
}

function sendTask() {
  if (!sendablePhase.value) return

  const message = input.value.trim()
  if (!message) {
    ElMessage.warning(T('请输入任务内容'))
    return
  }
  if (message.length > MAX_TASK_LENGTH) {
    ElMessage.warning(T('任务内容不能超过 500 个字符'))
    return
  }

  activeStream?.stop()
  activeStream = null
  currentRun.value = null
  requestError.value = ''
  controlError.value = ''
  controlPending.value = false
  canRetry.value = false
  previousPhase.value = null
  previousCanRetry.value = false
  streamKind.value = 'create'
  streamAssistantMessageId = null
  phase.value = 'connecting'

  const handlers = createStreamHandlers(() => {
    currentRun.value = createRunState()
    appendMessage('user', message)
    input.value = ''
    phase.value = 'streaming'
  })
  activeStream = createAgentTaskStream(message, handlers)
}

type AgentAction = 'confirm' | 'reject' | 'cancel' | 'retry'

function runAction(action: AgentAction) {
  if (phase.value !== 'awaiting_confirmation' && action !== 'retry') return
  if (action === 'retry' && (phase.value !== 'failed' || !canRetry.value)) return

  const runId = currentRun.value?.runId
  if (!runId) return

  previousPhase.value = phase.value
  previousCanRetry.value = canRetry.value
  if (action === 'retry') {
    canRetry.value = false
  }
  requestError.value = ''
  controlError.value = ''
  controlPending.value = false
  streamAssistantMessageId = null
  streamKind.value = action === 'confirm' || action === 'retry' ? 'tool' : 'cancel'
  phase.value = 'connecting'
  activeStream = null

  const handlers = createStreamHandlers(() => {
    phase.value = 'streaming'
  })

  if (action === 'confirm') {
    activeStream = confirmAgentTaskStream(runId, handlers)
  } else if (action === 'reject') {
    activeStream = rejectAgentTaskStream(runId, handlers)
  } else if (action === 'cancel') {
    activeStream = cancelAgentTaskStream(runId, handlers)
  } else {
    activeStream = retryAgentTaskStream(runId, handlers)
  }
}

async function pauseStream() {
  if (
    phase.value !== 'streaming' ||
    streamKind.value !== 'tool' ||
    controlPending.value ||
    !currentRun.value?.runId
  ) {
    return
  }

  controlPending.value = true
  controlError.value = ''
  try {
    const result = await pauseAgentTask(currentRun.value.runId)
    if (disposed) return
    if (result.status === 401) {
      resetAfterUnauthorized()
      return
    }
    if (!result.ok) {
      controlError.value =
        result.msg ||
        (result.status
          ? formatText('控制请求失败（HTTP {status}）', { status: result.status })
          : T('控制请求失败，请稍后重试'))
    }
  } finally {
    if (!disposed) {
      controlPending.value = false
    }
  }
}

async function resumeStream() {
  if (phase.value !== 'paused' || controlPending.value || !currentRun.value?.runId) {
    return
  }

  controlPending.value = true
  controlError.value = ''
  try {
    const result = await resumeAgentTask(currentRun.value.runId)
    if (disposed) return
    if (result.status === 401) {
      resetAfterUnauthorized()
      return
    }
    if (!result.ok) {
      controlError.value =
        result.msg ||
        (result.status
          ? formatText('控制请求失败（HTTP {status}）', { status: result.status })
          : T('控制请求失败，请稍后重试'))
    }
  } finally {
    if (!disposed) {
      controlPending.value = false
    }
  }
}

function stopStream() {
  if (!canStop.value) return

  const stoppedPhase = phase.value
  const stoppedKind = streamKind.value
  activeStream?.stop()
  activeStream = null
  controlPending.value = false

  if (stoppedPhase === 'connecting') {
    if (stoppedKind === 'create') {
      phase.value = 'idle'
      currentRun.value = null
      requestError.value = '已取消发送'
    } else {
      phase.value = previousPhase.value ?? 'idle'
      canRetry.value = previousCanRetry.value
      requestError.value = '已取消操作'
    }
    controlError.value = ''
    streamAssistantMessageId = null
    return
  }

  finishStreamingMessage()
  appendMessage('assistant', T('已停止生成。'))
  phase.value = 'cancelled'
  requestError.value = ''
  controlError.value = ''
  canRetry.value = false
  streamAssistantMessageId = null

  if (!currentRun.value) return
  currentRun.value.serverStatus = 'cancelled'
  currentRun.value.cancelReason = 'user_aborted'
  for (const step of currentRun.value.plan) {
    if (['active', 'paused', 'waiting'].includes(step.status)) {
      step.status = 'cancelled'
    }
  }
  if (
    currentRun.value.toolState &&
    ['selected', 'waiting', 'running'].includes(currentRun.value.toolState)
  ) {
    currentRun.value.toolState = 'cancelled'
  }
}

function stepTagType(status: StepStatus) {
  if (status === 'done') return 'success'
  if (status === 'failed') return 'danger'
  if (status === 'active') return 'primary'
  if (status === 'waiting' || status === 'paused') return 'warning'
  return 'info'
}

onBeforeUnmount(() => {
  disposed = true
  activeStream?.stop()
  activeStream = null
})
</script>

<template>
  <div class="agent-page">
    <el-card shadow="never" class="toolbar-card">
      <div class="toolbar">
        <div class="status-group">
          <div class="status-item">
            <span class="status-caption">{{ T('连接状态') }}</span>
            <el-tag :type="connectionTagType" effect="plain">{{ connectionStatus }}</el-tag>
          </div>
          <div class="status-item">
            <span class="status-caption">{{ T('流程状态') }}</span>
            <el-tag :type="phaseTagType" effect="dark">{{ T(PHASE_LABELS[phase]) }}</el-tag>
          </div>
        </div>
        <el-button plain :disabled="clearDisabled" @click="clearSession">
          {{ T('清空会话') }}
        </el-button>
      </div>

      <div class="examples">
        <span class="status-caption">{{ T('示例任务') }}</span>
        <el-button
          v-for="task in EXAMPLE_TASKS"
          :key="task"
          size="small"
          :disabled="exampleDisabled"
          @click="selectExample(task)"
        >
          {{ task }}
        </el-button>
      </div>
    </el-card>

    <div class="workspace-grid">
      <div class="left-column">
        <el-card shadow="never" class="panel-card">
          <template #header>
            <div class="card-title">{{ T('执行流程') }}</div>
          </template>

          <div v-if="currentRun?.plan.length" class="step-list">
            <div
              v-for="(step, index) in currentRun.plan"
              :key="step.id"
              class="step-item"
              :class="`step-${step.status}`"
            >
              <span class="step-index">{{ index + 1 }}</span>
              <span class="step-title">{{ step.title }}</span>
              <el-tag size="small" :type="stepTagType(step.status)" effect="plain">
                {{ T(STEP_STATUS_LABELS[step.status]) }}
              </el-tag>
            </div>
          </div>
          <div v-else class="empty-state">{{ T('暂无执行计划') }}</div>
        </el-card>

        <el-card shadow="never" class="panel-card">
          <template #header>
            <div class="card-title">{{ T('工具调用') }}</div>
          </template>

          <template v-if="currentRun?.toolCall">
            <div class="tool-grid">
              <span class="tool-label">{{ T('工具名称') }}</span>
              <span class="tool-value">{{ currentRun.toolCall.name }}</span>
              <span class="tool-label">{{ T('参数') }}</span>
              <span class="tool-value">{{ currentRun.toolCall.arguments.query }}</span>
              <span class="tool-label">{{ T('状态') }}</span>
              <span>
                <el-tag size="small" :type="toolStateTagType" effect="plain">
                  {{ toolStateLabel }}
                </el-tag>
              </span>
            </div>

            <div v-if="currentRun.toolResult" class="tool-detail">
              <div class="detail-label">{{ T('工具结果') }}</div>
              <div class="detail-value">{{ currentRun.toolResult }}</div>
            </div>
            <div v-if="toolErrorText" class="tool-detail">
              <div class="detail-label">{{ T('错误') }}</div>
              <div class="detail-value error-text">{{ toolErrorText }}</div>
            </div>
          </template>
          <div v-else class="empty-state">{{ T('尚未选择工具') }}</div>
        </el-card>

        <div v-if="phase === 'awaiting_confirmation'" class="state-panel waiting-panel">
          <strong>{{ T('等待确认') }}</strong>
          <span>{{ T('请确认、拒绝或取消当前流程。') }}</span>
        </div>
        <div v-if="phase === 'paused'" class="state-panel paused-panel">
          <strong>{{ T('已暂停') }}</strong>
          <span>{{ T('流仍保持连接，点击继续生成恢复输出。') }}</span>
        </div>
        <div v-if="showException" class="state-panel error-panel">
          <strong>{{ T('执行异常') }}</strong>
          <span>{{ exceptionText }}</span>
        </div>
      </div>

      <el-card shadow="never" class="panel-card chat-card">
        <template #header>
          <div class="card-title">{{ T('对话消息') }}</div>
        </template>

        <div class="message-list">
          <div v-if="messages.length === 0" class="empty-state">
            {{ T('暂无消息，请输入任务开始演示。') }}
          </div>
          <div
            v-for="message in messages"
            :key="message.id"
            class="message-row"
            :class="`message-${message.role}`"
          >
            <div class="message-bubble">
              <div class="message-role">
                {{ T(message.role === 'user' ? '你' : '助手') }}
              </div>
              <div class="message-content">
                {{ message.content
                }}<span v-if="message.streaming" class="stream-cursor" aria-hidden="true"></span>
              </div>
            </div>
          </div>
        </div>
      </el-card>
    </div>

    <el-card shadow="never" class="control-card">
      <div class="action-bar">
        <div class="action-group">
          <template v-if="phase === 'awaiting_confirmation'">
            <el-button type="primary" @click="runAction('confirm')">
              {{ T('确认执行') }}
            </el-button>
            <el-button type="danger" plain @click="runAction('reject')">
              {{ T('拒绝执行') }}
            </el-button>
            <el-button plain @click="runAction('cancel')">
              {{ T('取消流程') }}
            </el-button>
          </template>

          <el-button
            v-if="phase === 'failed' && canRetry"
            type="primary"
            @click="runAction('retry')"
          >
            {{ T('重试') }}
          </el-button>

          <el-button
            v-if="showPause"
            :disabled="controlPending"
            :loading="controlPending"
            @click="pauseStream"
          >
            {{ controlPending ? T('处理中') : T('暂停') }}
          </el-button>

          <el-button
            v-if="phase === 'paused'"
            type="primary"
            :disabled="controlPending"
            :loading="controlPending"
            @click="resumeStream"
          >
            {{ controlPending ? T('处理中') : T('继续生成') }}
          </el-button>

          <el-button v-if="canStop" type="danger" plain @click="stopStream">
            {{ T('停止生成') }}
          </el-button>
        </div>
      </div>

      <div v-if="controlError" class="inline-error">
        <strong>{{ T('控制请求失败') }}</strong>
        <span>{{ controlError }}</span>
      </div>
    </el-card>

    <el-card shadow="never" class="input-card">
      <el-input
        v-model="input"
        type="textarea"
        :rows="3"
        resize="vertical"
        :disabled="inputDisabled"
        :placeholder="T('请输入任务内容，最多 500 个字符')"
        @keydown.enter.exact.prevent="sendTask"
      />
      <div class="input-footer">
        <span class="input-counter">{{ input.length }}/500</span>
        <el-button type="primary" :disabled="inputDisabled" @click="sendTask">
          {{ T('发送') }}
        </el-button>
      </div>
    </el-card>
  </div>
</template>

<style scoped>
.agent-page {
  display: grid;
  gap: 16px;
}

.toolbar-card,
.panel-card,
.control-card,
.input-card {
  border-radius: 10px;
}

.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.status-group {
  display: flex;
  flex-wrap: wrap;
  gap: 18px;
}

.status-item {
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-caption {
  color: var(--text-muted);
  font-size: 13px;
}

.examples {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 14px;
  padding-top: 14px;
  border-top: 1px solid var(--border-color);
}

.workspace-grid {
  display: grid;
  grid-template-columns: minmax(320px, 1fr) minmax(360px, 1.15fr);
  gap: 16px;
  align-items: start;
}

.left-column {
  display: grid;
  gap: 16px;
}

.card-title {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
}

.empty-state {
  padding: 18px 8px;
  color: var(--text-muted);
  font-size: 13px;
  text-align: center;
}

.step-list {
  display: grid;
  gap: 10px;
}

.step-item {
  display: grid;
  grid-template-columns: 28px minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-left: 4px solid var(--border-color);
  border-radius: 8px;
  background: var(--surface-bg);
}

.step-index {
  display: inline-flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: var(--hover-bg);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 600;
}

.step-title {
  min-width: 0;
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.step-active {
  border-left-color: var(--accent-color);
  background: var(--accent-soft);
}

.step-waiting,
.step-paused {
  border-left-color: #e6a23c;
}

.step-done {
  border-left-color: #67c23a;
}

.step-failed {
  border-left-color: #f56c6c;
}

.step-cancelled {
  border-left-color: var(--text-muted);
}

.tool-grid {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 10px 12px;
  align-items: start;
  font-size: 13px;
}

.tool-label,
.detail-label {
  color: var(--text-muted);
}

.tool-value,
.detail-value {
  min-width: 0;
  color: var(--text-primary);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.tool-detail {
  display: grid;
  gap: 6px;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
  font-size: 13px;
}

.error-text {
  color: #f56c6c;
}

.state-panel {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border: 1px solid transparent;
  border-radius: 8px;
  font-size: 13px;
}

.waiting-panel {
  border-color: #e6a23c;
  background: rgba(230, 162, 60, 0.1);
  color: #b88230;
}

.paused-panel {
  border-color: #909399;
  background: rgba(144, 147, 153, 0.1);
  color: var(--text-secondary);
}

.error-panel {
  border-color: #f56c6c;
  background: rgba(245, 108, 108, 0.1);
  color: #d9534f;
}

.chat-card {
  min-height: 420px;
}

.message-list {
  display: flex;
  min-height: 320px;
  max-height: 560px;
  flex-direction: column;
  gap: 12px;
  overflow-y: auto;
  padding-right: 4px;
}

.message-row {
  display: flex;
}

.message-user {
  justify-content: flex-end;
}

.message-bubble {
  max-width: 88%;
  padding: 10px 12px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--hover-bg);
}

.message-user .message-bubble {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.message-role {
  margin-bottom: 4px;
  color: var(--text-muted);
  font-size: 12px;
}

.message-content {
  color: var(--text-primary);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

.stream-cursor {
  display: inline-block;
  width: 2px;
  height: 1em;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--accent-color);
  animation: blink 1s steps(2, start) infinite;
}

.action-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.action-group {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.inline-error {
  display: flex;
  gap: 8px;
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--border-color);
  color: #d9534f;
  font-size: 13px;
}

.input-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-top: 10px;
}

.input-counter {
  color: var(--text-muted);
  font-size: 12px;
}

@keyframes blink {
  to {
    visibility: hidden;
  }
}

@media (max-width: 960px) {
  .workspace-grid {
    grid-template-columns: 1fr;
  }

  .toolbar {
    align-items: flex-start;
    flex-direction: column;
  }
}
</style>
