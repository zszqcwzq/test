<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import {
  ArrowDown,
  ArrowRight,
  ChatDotRound,
  CircleClose,
  Close,
  Cpu,
  RefreshRight,
  Select,
  Tools,
  VideoPause,
  VideoPlay,
  WarningFilled,
} from '@element-plus/icons-vue'
import { T } from '@/i18n'
import { useUserStore } from '@/stores/user'
import {
  AgentRequestError,
  cancelRun,
  confirmRun,
  pauseRun,
  resumeRun,
  retryRun,
  startAgentRun,
  type AgentEvent,
  type AgentRunSnapshot,
  type AgentScenario,
  type AgentStep,
  type AgentToolCall,
  type RunState,
  type StepStatus,
  type ToolCallStatus,
} from '@/api/agent'

interface ScenarioOption {
  value: AgentScenario
  label: string
  prompt: string
  summary: string
}

type TagType = '' | 'success' | 'warning' | 'info' | 'danger'

const ACTIVE_STATES: ReadonlySet<RunState> = new Set([
  'running',
  'waiting_confirmation',
  'paused',
  'failed',
])

const scenarioOptions: ScenarioOption[] = [
  {
    value: 'knowledge_qa',
    label: '知识问答',
    prompt: '请检索知识库并说明主变压器例行巡检的要点',
    summary: '模拟知识检索、来源摘要与流式回答',
  },
  {
    value: 'inspection_task',
    label: '巡检任务',
    prompt: '请检索巡检规范，并创建一条主变压器巡检任务',
    summary: '高风险工具调用前等待人工确认',
  },
  {
    value: 'tool_failure',
    label: '工具异常',
    prompt: '请检索知识库中关于红外测温的规范',
    summary: '首次工具调用失败并在原 SSE 流中重试',
  },
]

const scenarioOptionMap = Object.fromEntries(
  scenarioOptions.map((option) => [option.value, option]),
) as Record<AgentScenario, ScenarioOption>

const runStatusMeta: Record<RunState, { label: string; type: TagType }> = {
  running: { label: '执行中', type: '' },
  waiting_confirmation: { label: '等待确认', type: 'warning' },
  paused: { label: '已暂停', type: 'info' },
  failed: { label: '执行失败', type: 'danger' },
  cancelled: { label: '已取消', type: 'info' },
  completed: { label: '已完成', type: 'success' },
}

const stepStatusMeta: Record<StepStatus, { label: string; type: TagType }> = {
  pending: { label: '待执行', type: 'info' },
  running: { label: '执行中', type: 'info' },
  waiting: { label: '等待中', type: 'warning' },
  succeeded: { label: '成功', type: 'success' },
  failed: { label: '失败', type: 'danger' },
  cancelled: { label: '已取消', type: 'info' },
}

const toolStatusMeta: Record<ToolCallStatus, { label: string; type: TagType }> = {
  pending: { label: '待调用', type: 'info' },
  running: { label: '调用中', type: 'info' },
  waiting_confirmation: { label: '等待确认', type: 'warning' },
  succeeded: { label: '调用成功', type: 'success' },
  failed: { label: '调用失败', type: 'danger' },
  rejected: { label: '已拒绝', type: 'danger' },
}

const userStore = useUserStore()
const activeRun = ref<AgentRunSnapshot | null>(null)
const pendingUserMessage = ref('')
const input = ref('')
const scenario = ref<AgentScenario>('knowledge_qa')
const streaming = ref(false)
const submitting = ref(false)
const controlAction = ref('')
const errorMessage = ref('')
const expandedToolIds = ref<string[]>([])
const abortController = ref<AbortController | null>(null)
const messagesRef = ref<HTMLElement | null>(null)
const currentRunId = ref<string | null>(null)

let streamEpoch = 0

const currentRunState = computed(() => activeRun.value?.state ?? null)
const isActiveRun = computed(
  () => currentRunState.value !== null && ACTIVE_STATES.has(currentRunState.value),
)
const canStart = computed(() => !submitting.value && !streaming.value && !isActiveRun.value)
const selectedScenario = computed(() => scenarioOptionMap[scenario.value])
const activeScenario = computed(() =>
  activeRun.value ? scenarioOptionMap[activeRun.value.scenario] : null,
)
const analysisStep = computed(
  () => activeRun.value?.steps.find((step) => step.type === 'analysis') ?? null,
)
const toolSteps = computed(
  () =>
    activeRun.value?.steps.filter((step): step is AgentStep & { toolCall: AgentToolCall } =>
      Boolean(step.toolCall),
    ) ?? [],
)
const currentStatusMeta = computed(() =>
  currentRunState.value ? runStatusMeta[currentRunState.value] : null,
)
const showErrorBanner = computed(
  () =>
    Boolean(errorMessage.value) ||
    (activeRun.value?.state === 'failed' && Boolean(activeRun.value.error)),
)
const errorBannerText = computed(() => {
  if (errorMessage.value) return T(errorMessage.value)
  if (activeRun.value?.error) return T(activeRun.value.error.message)
  return ''
})

async function scrollToBottom() {
  await nextTick()
  const container = messagesRef.value
  if (container) container.scrollTop = container.scrollHeight
}

watch(
  () =>
    activeRun.value?.messages
      .map((message) => `${message.id}:${message.content.length}:${message.status}`)
      .join('|') ?? '',
  () => {
    void scrollToBottom()
  },
)
watch(pendingUserMessage, () => {
  void scrollToBottom()
})

function formatJson(value: unknown) {
  if (value === undefined) return ''
  return JSON.stringify(value, null, 2) ?? ''
}

function formatTime(value: string | null) {
  if (!value) return '--:--:--'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '--:--:--'
  return date.toLocaleTimeString('zh-CN', { hour12: false })
}

function shortRunId(runId: string) {
  return runId.slice(0, 8)
}

function attemptLabel(attempt: number) {
  return T('第 {attempt} 次尝试').replace('{attempt}', String(attempt))
}

function isExpanded(toolId: string) {
  return expandedToolIds.value.includes(toolId)
}

function toggleTool(toolId: string) {
  if (expandedToolIds.value.includes(toolId)) {
    expandedToolIds.value = expandedToolIds.value.filter((id) => id !== toolId)
  } else {
    expandedToolIds.value = [...expandedToolIds.value, toolId]
  }
}

function getErrorStatus(error: unknown): number | null {
  if (error instanceof AgentRequestError) return error.status
  if (error && typeof error === 'object') {
    const status = (error as { response?: { status?: unknown } }).response?.status
    if (typeof status === 'number') return status
  }
  return null
}

function getErrorMessage(error: unknown): string {
  if (error instanceof AgentRequestError) return error.message
  if (error && typeof error === 'object') {
    const responseMessage = (error as { response?: { data?: { msg?: unknown } } }).response?.data
      ?.msg
    if (typeof responseMessage === 'string' && responseMessage) return responseMessage
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return '网络异常，请稍后重试'
}

function getActiveRunIdFromError(error: unknown) {
  if (error instanceof AgentRequestError && error.data && typeof error.data === 'object') {
    const activeRunId = (error.data as { activeRunId?: unknown }).activeRunId
    if (typeof activeRunId === 'string' && activeRunId) return activeRunId
  }
  return null
}

function isAbortError(error: unknown) {
  return Boolean(
    error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError',
  )
}

function updateStep(run: AgentRunSnapshot, step: AgentStep) {
  const index = run.steps.findIndex((candidate) => candidate.id === step.id)
  if (index === -1) {
    run.steps.push(step)
  } else {
    run.steps[index] = step
  }
  if (step.status === 'running' || step.status === 'waiting' || step.status === 'failed') {
    run.activeStepId = step.id
  } else if (run.activeStepId === step.id && step.status === 'succeeded') {
    run.activeStepId = null
  }
}

function closeStreamingAssistantMessages(run: AgentRunSnapshot) {
  for (const message of run.messages) {
    if (message.role === 'assistant' && message.status === 'streaming') {
      message.status = 'done'
    }
  }
}

function handleRunEvent(callbackEpoch: number, event: AgentEvent) {
  if (callbackEpoch !== streamEpoch) return

  if (event.type === 'run_started') {
    currentRunId.value = event.runId
    activeRun.value = event.snapshot
    if (pendingUserMessage.value && input.value.trim() === event.snapshot.userMessage) {
      input.value = ''
    }
    pendingUserMessage.value = ''
    expandedToolIds.value = []
    errorMessage.value = ''
    submitting.value = false
    return
  }

  if (event.runId !== currentRunId.value) return
  const run = activeRun.value
  if (!run || run.runId !== event.runId) return

  switch (event.type) {
    case 'run_state':
      run.state = event.state
      if (event.state === 'cancelled' || event.state === 'completed') {
        closeStreamingAssistantMessages(run)
      }
      if (event.error) {
        run.error = event.error
      } else if (event.state !== 'failed') {
        run.error = null
      }
      run.updatedAt = new Date().toISOString()
      break
    case 'step_updated':
      updateStep(run, event.step)
      run.updatedAt = new Date().toISOString()
      break
    case 'tool_call_updated': {
      const step = run.steps.find((candidate) => candidate.id === event.stepId)
      if (step) step.toolCall = event.toolCall
      run.updatedAt = new Date().toISOString()
      break
    }
    case 'message_delta': {
      let message = run.messages.find((candidate) => candidate.id === event.messageId)
      if (!message) {
        message = {
          id: event.messageId,
          role: 'assistant',
          content: '',
          status: 'streaming',
        }
        run.messages.push(message)
      }
      message.content += event.delta
      message.status = 'streaming'
      run.updatedAt = new Date().toISOString()
      break
    }
    case 'message_completed': {
      let message = run.messages.find((candidate) => candidate.id === event.messageId)
      if (!message) {
        message = {
          id: event.messageId,
          role: 'assistant',
          content: '',
          status: 'done',
        }
        run.messages.push(message)
      }
      message.content = event.content
      message.status = 'done'
      run.updatedAt = new Date().toISOString()
      break
    }
    case 'run_failed':
      run.state = 'failed'
      run.error = event.error
      run.activeStepId = event.stepId
      run.updatedAt = new Date().toISOString()
      break
    case 'run_completed':
      run.state = 'completed'
      closeStreamingAssistantMessages(run)
      streaming.value = false
      run.updatedAt = new Date().toISOString()
      break
    case 'run_cancelled':
      run.state = 'cancelled'
      closeStreamingAssistantMessages(run)
      streaming.value = false
      run.updatedAt = new Date().toISOString()
      break
    default:
      break
  }
}

function handleStreamError(callbackEpoch: number, error: Error) {
  if (callbackEpoch !== streamEpoch || isAbortError(error)) return
  submitting.value = false
  streaming.value = false
  errorMessage.value = error.message || '网络异常，请稍后重试'
}

function handleStreamClose(callbackEpoch: number, controller: AbortController) {
  if (callbackEpoch !== streamEpoch) return
  if (
    activeRun.value &&
    (activeRun.value.state === 'cancelled' || activeRun.value.state === 'completed')
  ) {
    closeStreamingAssistantMessages(activeRun.value)
  }
  streaming.value = false
  submitting.value = false
  if (abortController.value === controller) abortController.value = null
}

async function requestStream(
  callbackEpoch: number,
  controller: AbortController,
  nextScenario: AgentScenario,
  message: string,
) {
  await startAgentRun({
    scenario: nextScenario,
    message,
    token: userStore.token,
    signal: controller.signal,
    onEvent: (event) => handleRunEvent(callbackEpoch, event),
    onError: (error) => handleStreamError(callbackEpoch, error),
    onClose: () => handleStreamClose(callbackEpoch, controller),
  })
}

function handleStreamFailure(callbackEpoch: number, error: unknown, controller: AbortController) {
  if (callbackEpoch !== streamEpoch || isAbortError(error) || controller.signal.aborted) return
  submitting.value = false
  streaming.value = false
  if (abortController.value === controller) abortController.value = null
  const status = getErrorStatus(error)
  if (status === 401) return
  const message =
    error instanceof AgentRequestError
      ? error.message
      : status === 409
        ? '已有进行中的运行'
        : getErrorMessage(error)
  errorMessage.value = message
}

async function consumeStream(
  callbackEpoch: number,
  controller: AbortController,
  nextScenario: AgentScenario,
  message: string,
  allowConflictRecovery: boolean,
) {
  try {
    await requestStream(callbackEpoch, controller, nextScenario, message)
  } catch (error) {
    if (callbackEpoch !== streamEpoch) return

    if (allowConflictRecovery && error instanceof AgentRequestError && error.status === 409) {
      const activeRunId = getActiveRunIdFromError(error)
      if (activeRunId && !currentRunId.value && !activeRun.value) {
        try {
          await cancelRun(activeRunId)
        } catch (cancelError) {
          if (callbackEpoch !== streamEpoch) return
          handleStreamFailure(callbackEpoch, cancelError, controller)
          return
        }
        if (callbackEpoch !== streamEpoch) return

        const retryController = new AbortController()
        abortController.value = retryController
        try {
          await requestStream(callbackEpoch, retryController, nextScenario, message)
        } catch (retryError) {
          if (callbackEpoch !== streamEpoch) return
          if (retryError instanceof AgentRequestError && retryError.status === 409) {
            handleStreamFailure(
              callbackEpoch,
              new AgentRequestError('已有进行中的运行', 409),
              retryController,
            )
          } else {
            handleStreamFailure(callbackEpoch, retryError, retryController)
          }
        }
        return
      }
    }
    handleStreamFailure(callbackEpoch, error, controller)
  }
}

async function beginRun(nextScenario: AgentScenario, rawMessage?: string) {
  if (submitting.value) return
  const option = scenarioOptionMap[nextScenario]
  const message = (rawMessage ?? option.prompt).trim()
  if (!message) {
    errorMessage.value = '请输入消息内容'
    return
  }
  if (message.length > 500) {
    errorMessage.value = '消息内容不能超过 500 个字符'
    return
  }

  submitting.value = true
  errorMessage.value = ''
  scenario.value = nextScenario

  const previousRun = activeRun.value
  const previousRunId = currentRunId.value
  if (previousRun && previousRunId && ACTIVE_STATES.has(previousRun.state)) {
    try {
      await cancelRun(previousRunId)
    } catch (error) {
      const status = getErrorStatus(error)
      if (status !== 409) {
        submitting.value = false
        if (status !== 401) errorMessage.value = getErrorMessage(error)
        return
      }
    }
  }

  abortController.value?.abort()
  streamEpoch += 1
  const callbackEpoch = streamEpoch
  currentRunId.value = null
  activeRun.value = null
  pendingUserMessage.value = message
  expandedToolIds.value = []
  streaming.value = true
  controlAction.value = ''

  const controller = new AbortController()
  abortController.value = controller
  void consumeStream(callbackEpoch, controller, nextScenario, message, true)
}

function handleSend() {
  void beginRun(scenario.value, input.value)
}

function handleScenarioClick(option: ScenarioOption) {
  void beginRun(option.value, option.prompt)
}

function handleRestart() {
  if (!activeRun.value || submitting.value) return
  void beginRun(activeRun.value.scenario, activeRun.value.userMessage)
}

async function performControl(action: 'pause' | 'resume' | 'retry') {
  const runId = currentRunId.value
  if (!runId || controlAction.value) return
  const callbackEpoch = streamEpoch
  controlAction.value = action
  errorMessage.value = ''

  try {
    if (action === 'pause') await pauseRun(runId)
    if (action === 'resume') await resumeRun(runId)
    if (action === 'retry') await retryRun(runId)
  } catch (error) {
    if (callbackEpoch !== streamEpoch) return
    if (getErrorStatus(error) !== 401) errorMessage.value = getErrorMessage(error)
  } finally {
    if (callbackEpoch === streamEpoch) controlAction.value = ''
  }
}

async function handleConfirm(decision: 'approve' | 'reject') {
  const runId = currentRunId.value
  if (!runId || controlAction.value) return
  const callbackEpoch = streamEpoch
  controlAction.value = decision
  errorMessage.value = ''

  try {
    await confirmRun(runId, decision)
  } catch (error) {
    if (callbackEpoch !== streamEpoch) return
    if (getErrorStatus(error) !== 401) errorMessage.value = getErrorMessage(error)
  } finally {
    if (callbackEpoch === streamEpoch) controlAction.value = ''
  }
}

async function waitForCancelledEvent(callbackEpoch: number, runId: string) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < 3000) {
    if (callbackEpoch !== streamEpoch) return false
    if (activeRun.value?.runId === runId && activeRun.value.state === 'cancelled') return true
    await new Promise((resolve) => window.setTimeout(resolve, 50))
  }
  return false
}

async function handleCancel() {
  const runId = currentRunId.value
  if (!runId || controlAction.value) return
  const callbackEpoch = streamEpoch
  controlAction.value = 'cancel'
  errorMessage.value = ''

  try {
    const response = await cancelRun(runId)
    if (callbackEpoch !== streamEpoch || runId !== currentRunId.value) return
    const receivedCancelled = await waitForCancelledEvent(callbackEpoch, runId)
    if (callbackEpoch !== streamEpoch || runId !== currentRunId.value) return
    if (!receivedCancelled && activeRun.value?.runId === runId) {
      activeRun.value = response.data
    }
    abortController.value?.abort()
    streaming.value = false
    submitting.value = false
  } catch (error) {
    if (callbackEpoch !== streamEpoch) return
    if (getErrorStatus(error) !== 401) errorMessage.value = getErrorMessage(error)
    if (activeRun.value && ['completed', 'cancelled'].includes(activeRun.value.state)) {
      streaming.value = false
    }
  } finally {
    if (callbackEpoch === streamEpoch) controlAction.value = ''
  }
}

onBeforeUnmount(() => {
  const runId = currentRunId.value
  const run = activeRun.value
  streamEpoch += 1
  if (runId && run && ACTIVE_STATES.has(run.state)) {
    void cancelRun(runId).catch(() => undefined)
  }
  abortController.value?.abort()
  abortController.value = null
})
</script>

<template>
  <div class="agent-workbench">
    <section class="workbench-intro">
      <div>
        <div class="eyebrow">{{ T('AI Agent 对话工作台') }}</div>
        <h2>{{ T('用可解释的执行流程演示 AI 对话') }}</h2>
        <p>
          {{ T('内置确定性模拟运行时，通过 SSE 推送任务分析、工具调用、人工确认与流式回答。') }}
        </p>
      </div>
      <div class="intro-tags">
        <el-tag effect="plain">{{ T('仅登录鉴权') }}</el-tag>
        <el-tag type="success" effect="plain">{{ T('内存状态') }}</el-tag>
        <el-tag type="warning" effect="plain">{{ T('无真实模型调用') }}</el-tag>
      </div>
    </section>

    <div class="workbench-grid">
      <el-card shadow="never" class="chat-card">
        <template #header>
          <div class="panel-header">
            <div class="panel-title">
              <el-icon><ChatDotRound /></el-icon>
              <span>{{ T('对话消息') }}</span>
            </div>
            <div class="panel-header-meta">
              <span v-if="activeScenario">{{ T(activeScenario.label) }}</span>
              <el-tag
                v-if="currentStatusMeta"
                :type="currentStatusMeta.type"
                size="small"
                effect="light"
              >
                {{ T(currentStatusMeta.label) }}
              </el-tag>
            </div>
          </div>
        </template>

        <div ref="messagesRef" class="message-list">
          <el-alert
            v-if="showErrorBanner"
            class="error-banner"
            type="error"
            :title="errorBannerText"
            :closable="!activeRun || activeRun.state !== 'failed'"
            show-icon
            @close="errorMessage = ''"
          />

          <div v-if="!activeRun && !pendingUserMessage" class="empty-conversation">
            <div class="empty-icon">
              <el-icon><Cpu /></el-icon>
            </div>
            <h3>{{ T('从一个可复现的演示场景开始') }}</h3>
            <p>
              {{ T('选择下方示例指令，观察执行步骤、工具卡片与流式回答如何协同更新。') }}
            </p>
          </div>

          <div v-if="pendingUserMessage" class="message-row message-row--user">
            <div class="message-avatar">{{ T('我') }}</div>
            <div class="message-bubble">
              <div class="message-role">{{ T('用户') }}</div>
              <div class="message-content">{{ pendingUserMessage }}</div>
            </div>
          </div>

          <div
            v-for="message in activeRun?.messages ?? []"
            :key="message.id"
            class="message-row"
            :class="message.role === 'user' ? 'message-row--user' : 'message-row--assistant'"
          >
            <div class="message-avatar">
              {{ message.role === 'user' ? T('我') : 'AI' }}
            </div>
            <div class="message-bubble">
              <div class="message-role">
                {{ message.role === 'user' ? T('用户') : T('助手') }}
                <span v-if="message.role === 'assistant' && message.status === 'streaming'">
                  · {{ T('流式生成中') }}
                </span>
              </div>
              <div class="message-content">{{ message.content }}</div>
              <span
                v-if="message.role === 'assistant' && message.status === 'streaming'"
                class="stream-cursor"
                aria-hidden="true"
              />
            </div>
          </div>
        </div>

        <div v-if="canStart" class="sample-strip">
          <div class="sample-label">{{ T('示例指令') }}</div>
          <div class="sample-buttons">
            <el-button
              v-for="option in scenarioOptions"
              :key="option.value"
              class="sample-button"
              plain
              :disabled="submitting"
              @click="handleScenarioClick(option)"
            >
              <span class="sample-button-main">{{ T(option.label) }}</span>
              <el-icon><ArrowRight /></el-icon>
            </el-button>
          </div>
        </div>

        <div class="composer">
          <div class="composer-topline">
            <el-select
              v-model="scenario"
              class="scenario-select"
              :disabled="!canStart"
              :aria-label="T('演示场景')"
            >
              <el-option
                v-for="option in scenarioOptions"
                :key="option.value"
                :label="T(option.label)"
                :value="option.value"
              />
            </el-select>
            <span class="scenario-summary">{{ T(selectedScenario.summary) }}</span>
          </div>
          <el-input
            v-model="input"
            type="textarea"
            :autosize="{ minRows: 3, maxRows: 6 }"
            maxlength="500"
            show-word-limit
            resize="none"
            :disabled="!canStart"
            :placeholder="T('输入你想让 Agent 处理的任务，或直接选择上方示例指令')"
            @keydown.ctrl.enter.prevent="handleSend"
            @keydown.meta.enter.prevent="handleSend"
          />
          <div class="composer-actions">
            <span class="composer-hint">
              {{ T('Ctrl / ⌘ + Enter 发送') }}
              <template v-if="streaming"> · {{ T('正在接收 SSE 事件') }}</template>
            </span>
            <el-button
              type="primary"
              :icon="ArrowRight"
              :loading="submitting"
              :disabled="!canStart || !input.trim()"
              @click="handleSend"
            >
              {{ T('发送') }}
            </el-button>
          </div>
        </div>
      </el-card>

      <el-card shadow="never" class="execution-card">
        <template #header>
          <div class="panel-header">
            <div class="panel-title">
              <el-icon><Tools /></el-icon>
              <span>{{ T('执行面板') }}</span>
            </div>
            <span v-if="activeRun" class="run-id" :title="activeRun.runId">
              #{{ shortRunId(activeRun.runId) }}
            </span>
          </div>
        </template>

        <div v-if="!activeRun" class="empty-execution">
          <el-icon><Cpu /></el-icon>
          <p>{{ T('发起运行后，这里将展示任务分析、步骤时间线与工具调用详情。') }}</p>
        </div>

        <div v-else class="execution-body">
          <div class="run-summary">
            <div class="summary-row">
              <span class="summary-label">{{ T('运行状态') }}</span>
              <el-tag
                v-if="currentStatusMeta"
                :type="currentStatusMeta.type"
                size="small"
                effect="dark"
              >
                {{ T(currentStatusMeta.label) }}
              </el-tag>
            </div>
            <div class="summary-row">
              <span class="summary-label">{{ T('演示场景') }}</span>
              <span>{{ activeScenario ? T(activeScenario.label) : '' }}</span>
            </div>
            <div class="summary-row">
              <span class="summary-label">{{ T('运行任务') }}</span>
              <span class="summary-value">{{ activeRun.userMessage }}</span>
            </div>
          </div>

          <section class="execution-section">
            <div class="section-heading">
              <span>{{ T('任务分析') }}</span>
              <el-icon><Cpu /></el-icon>
            </div>
            <div class="analysis-box">
              <template v-if="analysisStep">
                <div class="analysis-title">{{ T(analysisStep.title) }}</div>
                <p>{{ analysisStep.detail || T('等待任务分析') }}</p>
              </template>
              <p v-else>{{ T('等待任务分析') }}</p>
            </div>
          </section>

          <section class="execution-section">
            <div class="section-heading">
              <span>{{ T('步骤时间线') }}</span>
              <span class="section-count">{{ activeRun.steps.length }}</span>
            </div>
            <div class="timeline">
              <div
                v-for="(step, index) in activeRun.steps"
                :key="step.id"
                class="timeline-item"
                :class="`timeline-item--${step.status}`"
              >
                <div class="timeline-rail">
                  <span class="timeline-dot">{{ index + 1 }}</span>
                  <span v-if="index < activeRun.steps.length - 1" class="timeline-line" />
                </div>
                <div class="timeline-content">
                  <div class="timeline-head">
                    <span class="timeline-title">{{ T(step.title) }}</span>
                    <el-tag :type="stepStatusMeta[step.status].type" size="small" effect="plain">
                      {{ T(stepStatusMeta[step.status].label) }}
                    </el-tag>
                  </div>
                  <div class="timeline-meta">
                    <span v-if="step.attempt > 1">{{ attemptLabel(step.attempt) }}</span>
                    <span v-if="step.waitingReason === 'confirmation'">{{
                      T('等待人工确认')
                    }}</span>
                    <span v-if="step.waitingReason === 'tool_result'">{{ T('等待工具返回') }}</span>
                  </div>
                  <p v-if="step.detail" class="timeline-detail">{{ step.detail }}</p>
                  <div v-if="step.error" class="inline-error">
                    <el-icon><WarningFilled /></el-icon>
                    {{ step.error.message }}
                  </div>
                  <div v-if="step.startedAt || step.finishedAt" class="timeline-times">
                    <span>{{ T('开始') }} {{ formatTime(step.startedAt) }}</span>
                    <span>{{ T('结束') }} {{ formatTime(step.finishedAt) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <section class="execution-section">
            <div class="section-heading">
              <span>{{ T('工具调用') }}</span>
              <span class="section-count">{{ toolSteps.length }}</span>
            </div>
            <div v-if="toolSteps.length === 0" class="tool-empty">
              {{ T('当前运行的步骤尚未产生工具调用') }}
            </div>
            <div v-for="step in toolSteps" :key="step.toolCall.id" class="tool-card">
              <button
                type="button"
                class="tool-card-head"
                :aria-expanded="isExpanded(step.toolCall.id)"
                @click="toggleTool(step.toolCall.id)"
              >
                <span class="tool-name">
                  <el-icon><Tools /></el-icon>
                  {{ step.toolCall.name }}
                </span>
                <span class="tool-head-right">
                  <el-tag :type="toolStatusMeta[step.toolCall.status].type" size="small">
                    {{ T(toolStatusMeta[step.toolCall.status].label) }}
                  </el-tag>
                  <el-icon
                    class="tool-toggle"
                    :class="{ 'is-expanded': isExpanded(step.toolCall.id) }"
                  >
                    <ArrowDown />
                  </el-icon>
                </span>
              </button>
              <div class="tool-summary">
                {{
                  step.toolCall.resultSummary || step.toolCall.error?.message || T('暂无结果摘要')
                }}
              </div>
              <div v-if="isExpanded(step.toolCall.id)" class="tool-details">
                <div class="code-block-title">{{ T('调用参数') }}</div>
                <pre>{{ formatJson(step.toolCall.args) }}</pre>
                <div class="code-block-title">{{ T('调用结果') }}</div>
                <pre>{{ formatJson(step.toolCall.result) || T('暂无结果') }}</pre>
                <template v-if="step.toolCall.error">
                  <div class="code-block-title">{{ T('错误信息') }}</div>
                  <pre>{{ formatJson(step.toolCall.error) }}</pre>
                </template>
              </div>
            </div>
          </section>

          <div v-if="activeRun.state === 'waiting_confirmation'" class="confirmation-callout">
            <el-icon><WarningFilled /></el-icon>
            <div>
              <strong>{{ T('需要人工确认') }}</strong>
              <p>{{ T('创建巡检任务属于需要确认的操作，请选择确认或拒绝。') }}</p>
            </div>
          </div>

          <div v-if="isActiveRun" class="action-bar">
            <template v-if="activeRun.state === 'running'">
              <el-button
                type="warning"
                :icon="VideoPause"
                :loading="controlAction === 'pause'"
                :disabled="Boolean(controlAction)"
                @click="performControl('pause')"
              >
                {{ T('暂停') }}
              </el-button>
              <el-button
                type="danger"
                plain
                :icon="CircleClose"
                :loading="controlAction === 'cancel'"
                :disabled="Boolean(controlAction)"
                @click="handleCancel"
              >
                {{ T('停止生成') }}
              </el-button>
            </template>

            <template v-else-if="activeRun.state === 'paused'">
              <el-button
                type="primary"
                :icon="VideoPlay"
                :loading="controlAction === 'resume'"
                :disabled="Boolean(controlAction)"
                @click="performControl('resume')"
              >
                {{ T('继续') }}
              </el-button>
              <el-button
                type="danger"
                plain
                :icon="CircleClose"
                :loading="controlAction === 'cancel'"
                :disabled="Boolean(controlAction)"
                @click="handleCancel"
              >
                {{ T('取消运行') }}
              </el-button>
            </template>

            <template v-else-if="activeRun.state === 'waiting_confirmation'">
              <el-button
                type="success"
                :icon="Select"
                :loading="controlAction === 'approve'"
                :disabled="Boolean(controlAction)"
                @click="handleConfirm('approve')"
              >
                {{ T('确认执行') }}
              </el-button>
              <el-button
                type="danger"
                :icon="Close"
                :loading="controlAction === 'reject'"
                :disabled="Boolean(controlAction)"
                @click="handleConfirm('reject')"
              >
                {{ T('拒绝') }}
              </el-button>
              <el-button
                plain
                :loading="controlAction === 'cancel'"
                :disabled="Boolean(controlAction)"
                @click="handleCancel"
              >
                {{ T('取消运行') }}
              </el-button>
            </template>

            <template v-else-if="activeRun.state === 'failed'">
              <el-button
                type="primary"
                :icon="RefreshRight"
                :loading="controlAction === 'retry'"
                :disabled="Boolean(controlAction)"
                @click="performControl('retry')"
              >
                {{ T('重试当前步骤') }}
              </el-button>
              <el-button
                :loading="submitting"
                :disabled="Boolean(controlAction) || submitting"
                @click="handleRestart"
              >
                {{ T('重新开始') }}
              </el-button>
              <el-button
                type="danger"
                plain
                :loading="controlAction === 'cancel'"
                :disabled="Boolean(controlAction)"
                @click="handleCancel"
              >
                {{ T('取消运行') }}
              </el-button>
            </template>
          </div>
        </div>
      </el-card>
    </div>
  </div>
</template>

<style scoped>
.agent-workbench {
  display: flex;
  min-height: calc(100vh - 100px);
  flex-direction: column;
  gap: 16px;
}

.workbench-intro {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 20px;
  padding: 4px 2px;
}

.eyebrow {
  margin-bottom: 6px;
  color: var(--accent-color);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.workbench-intro h2 {
  margin: 0 0 8px;
  color: var(--text-primary);
  font-size: 22px;
  line-height: 1.35;
}

.workbench-intro p {
  max-width: 720px;
  margin: 0;
  color: var(--text-secondary);
  font-size: 14px;
  line-height: 1.7;
}

.intro-tags {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 4px;
}

.workbench-grid {
  display: grid;
  flex: 1;
  min-height: 620px;
  grid-template-columns: minmax(0, 1.15fr) minmax(340px, 0.85fr);
  gap: 16px;
}

.chat-card,
.execution-card {
  display: flex;
  min-height: 0;
  flex-direction: column;
  border: 1px solid var(--border-color);
  background: var(--surface-bg);
}

.chat-card :deep(.el-card__header),
.execution-card :deep(.el-card__header) {
  border-bottom-color: var(--border-color);
  padding: 14px 18px;
}

.chat-card :deep(.el-card__body),
.execution-card :deep(.el-card__body) {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  padding: 0;
}

.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.panel-title {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.panel-header-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  color: var(--text-muted);
  font-size: 12px;
}

.message-list {
  display: flex;
  min-height: 280px;
  flex: 1;
  flex-direction: column;
  gap: 16px;
  overflow-y: auto;
  padding: 18px;
  scroll-behavior: smooth;
}

.error-banner {
  flex-shrink: 0;
}

.empty-conversation {
  display: flex;
  max-width: 420px;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  align-self: center;
  padding: 36px 20px;
  text-align: center;
}

.empty-icon {
  display: flex;
  width: 52px;
  height: 52px;
  align-items: center;
  justify-content: center;
  margin-bottom: 14px;
  border-radius: 16px;
  background: var(--accent-soft);
  color: var(--accent-color);
  font-size: 25px;
}

.empty-conversation h3 {
  margin: 0 0 8px;
  color: var(--text-primary);
  font-size: 16px;
}

.empty-conversation p {
  margin: 0;
  color: var(--text-muted);
  font-size: 13px;
  line-height: 1.7;
}

.message-row {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.message-row--user {
  flex-direction: row-reverse;
}

.message-avatar {
  display: flex;
  width: 30px;
  height: 30px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border-radius: 10px;
  background: var(--hover-bg);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 700;
}

.message-row--assistant .message-avatar {
  background: var(--accent-soft);
  color: var(--accent-color);
}

.message-bubble {
  position: relative;
  max-width: min(82%, 640px);
  padding: 10px 13px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--hover-bg);
}

.message-row--user .message-bubble {
  border-color: transparent;
  background: var(--accent-soft);
}

.message-role {
  margin-bottom: 5px;
  color: var(--text-muted);
  font-size: 11px;
}

.message-content {
  color: var(--text-primary);
  font-size: 14px;
  line-height: 1.7;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.stream-cursor {
  display: inline-block;
  width: 7px;
  height: 15px;
  margin-left: 2px;
  vertical-align: -2px;
  background: var(--accent-color);
  animation: cursor-blink 0.9s steps(2, start) infinite;
}

@keyframes cursor-blink {
  to {
    visibility: hidden;
  }
}

.sample-strip {
  flex-shrink: 0;
  padding: 12px 18px 0;
  border-top: 1px solid var(--border-color);
}

.sample-label {
  margin-bottom: 8px;
  color: var(--text-muted);
  font-size: 12px;
}

.sample-buttons {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sample-button {
  margin-left: 0 !important;
}

.sample-button-main {
  margin-right: 6px;
}

.composer {
  flex-shrink: 0;
  padding: 14px 18px 16px;
  border-top: 1px solid var(--border-color);
  background: var(--surface-bg);
}

.sample-strip + .composer {
  border-top: none;
  padding-top: 10px;
}

.composer-topline {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-bottom: 9px;
}

.scenario-select {
  width: 132px;
  flex-shrink: 0;
}

.scenario-summary {
  overflow: hidden;
  color: var(--text-muted);
  font-size: 12px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.composer-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 10px;
}

.composer-hint {
  color: var(--text-muted);
  font-size: 12px;
}

.run-id {
  color: var(--text-muted);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
}

.execution-body {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow-y: auto;
  padding: 16px 18px 18px;
}

.empty-execution {
  display: flex;
  min-height: 280px;
  flex: 1;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 30px;
  color: var(--text-muted);
  text-align: center;
}

.empty-execution .el-icon {
  font-size: 34px;
  color: var(--accent-color);
}

.empty-execution p {
  max-width: 300px;
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
}

.run-summary {
  display: grid;
  gap: 9px;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--hover-bg);
}

.summary-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 14px;
  color: var(--text-primary);
  font-size: 13px;
}

.summary-label {
  flex-shrink: 0;
  color: var(--text-muted);
}

.summary-value {
  text-align: right;
  overflow-wrap: anywhere;
}

.execution-section {
  margin-top: 18px;
}

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 10px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.section-count {
  min-width: 22px;
  padding: 1px 7px;
  border-radius: 99px;
  background: var(--hover-bg);
  color: var(--text-muted);
  font-size: 11px;
  text-align: center;
}

.analysis-box {
  padding: 12px 14px;
  border-left: 3px solid var(--accent-color);
  border-radius: 0 8px 8px 0;
  background: var(--accent-soft);
}

.analysis-title {
  margin-bottom: 5px;
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.analysis-box p {
  margin: 0;
  color: var(--text-secondary);
  font-size: 13px;
  line-height: 1.65;
  overflow-wrap: anywhere;
}

.timeline {
  display: flex;
  flex-direction: column;
}

.timeline-item {
  display: flex;
  gap: 11px;
  min-height: 58px;
}

.timeline-rail {
  display: flex;
  width: 24px;
  flex-shrink: 0;
  flex-direction: column;
  align-items: center;
}

.timeline-dot {
  display: flex;
  width: 24px;
  height: 24px;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-color);
  border-radius: 50%;
  background: var(--surface-bg);
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
}

.timeline-line {
  width: 1px;
  flex: 1;
  background: var(--border-color);
}

.timeline-item--running .timeline-dot,
.timeline-item--waiting .timeline-dot {
  border-color: var(--accent-color);
  color: var(--accent-color);
  box-shadow: 0 0 0 3px var(--accent-soft);
}

.timeline-item--succeeded .timeline-dot {
  border-color: #67c23a;
  background: #67c23a;
  color: #ffffff;
}

.timeline-item--failed .timeline-dot {
  border-color: #f56c6c;
  background: #f56c6c;
  color: #ffffff;
}

.timeline-content {
  min-width: 0;
  flex: 1;
  padding-bottom: 14px;
}

.timeline-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.timeline-title {
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.timeline-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 3px;
  color: var(--text-muted);
  font-size: 11px;
}

.timeline-detail {
  margin: 6px 0 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.timeline-times {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 6px;
  color: var(--text-muted);
  font-size: 11px;
}

.inline-error {
  display: flex;
  align-items: flex-start;
  gap: 5px;
  margin-top: 6px;
  color: #f56c6c;
  font-size: 12px;
  line-height: 1.5;
}

.tool-empty {
  padding: 10px 12px;
  border: 1px dashed var(--border-color);
  border-radius: 8px;
  color: var(--text-muted);
  font-size: 12px;
}

.tool-card {
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--surface-bg);
}

.tool-card + .tool-card {
  margin-top: 9px;
}

.tool-card-head {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  border: 0;
  background: var(--hover-bg);
  color: inherit;
  cursor: pointer;
  font: inherit;
}

.tool-name {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 6px;
  overflow: hidden;
  color: var(--text-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tool-head-right {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  gap: 8px;
}

.tool-toggle {
  color: var(--text-muted);
  transition: transform 0.2s ease;
}

.tool-toggle.is-expanded {
  transform: rotate(180deg);
}

.tool-summary {
  padding: 9px 12px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.tool-details {
  padding: 2px 12px 12px;
  border-top: 1px solid var(--border-color);
}

.code-block-title {
  margin: 10px 0 5px;
  color: var(--text-muted);
  font-size: 11px;
  font-weight: 600;
}

.tool-details pre {
  max-height: 220px;
  margin: 0;
  overflow: auto;
  padding: 10px;
  border-radius: 7px;
  background: var(--page-bg);
  color: var(--text-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.confirmation-callout {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  margin-top: 16px;
  padding: 11px 13px;
  border: 1px solid rgba(230, 162, 60, 0.45);
  border-radius: 9px;
  background: rgba(230, 162, 60, 0.1);
  color: #b88230;
}

.confirmation-callout strong {
  display: block;
  margin-bottom: 3px;
  font-size: 13px;
}

.confirmation-callout p {
  margin: 0;
  font-size: 12px;
  line-height: 1.55;
}

.action-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px solid var(--border-color);
}

.action-bar .el-button {
  margin-left: 0;
}

@media (max-width: 1080px) {
  .workbench-grid {
    grid-template-columns: 1fr;
  }

  .chat-card {
    min-height: 620px;
  }
}

@media (max-width: 720px) {
  .workbench-intro {
    flex-direction: column;
  }

  .intro-tags {
    justify-content: flex-start;
  }

  .composer-actions {
    align-items: flex-end;
  }

  .composer-hint {
    max-width: 220px;
  }
}
</style>
