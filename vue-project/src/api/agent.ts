import request, { type ApiResult } from './request'
import { clearAuth, getAuthToken } from './authStorage'

export type AgentScenario = 'knowledge_qa' | 'inspection_task' | 'tool_failure'

export type RunState =
  'running' | 'waiting_confirmation' | 'paused' | 'failed' | 'cancelled' | 'completed'

export type StepStatus = 'pending' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled'

export type ToolCallStatus =
  'pending' | 'running' | 'waiting_confirmation' | 'succeeded' | 'failed' | 'rejected'

export type AgentToolName = 'knowledge_search' | 'create_inspection_task'

export interface AgentError {
  code: string
  message: string
}

export interface AgentToolCall {
  id: string
  name: AgentToolName
  args: Record<string, unknown>
  status: ToolCallStatus
  resultSummary: string | null
  result: unknown
  error: AgentError | null
}

export interface AgentStep {
  id: string
  type: 'analysis' | 'plan' | 'tool' | 'answer'
  title: string
  status: StepStatus
  waitingReason: null | 'tool_result' | 'confirmation'
  attempt: number
  detail: string | null
  startedAt: string | null
  finishedAt: string | null
  error: AgentError | null
  toolCall: AgentToolCall | null
}

export interface AgentMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  status: 'streaming' | 'done'
}

export interface AgentRunSnapshot {
  runId: string
  scenario: AgentScenario
  userMessage: string
  state: RunState
  steps: AgentStep[]
  messages: AgentMessage[]
  activeStepId: string | null
  error: AgentError | null
  createdAt: string
  updatedAt: string
}

interface BaseAgentEvent {
  runId: string
  seq: number
}

export type AgentEvent =
  | (BaseAgentEvent & { type: 'run_started'; snapshot: AgentRunSnapshot })
  | (BaseAgentEvent & {
      type: 'run_state'
      state: RunState
      trigger: string
      error?: AgentError
    })
  | (BaseAgentEvent & { type: 'step_updated'; step: AgentStep })
  | (BaseAgentEvent & { type: 'tool_call_updated'; stepId: string; toolCall: AgentToolCall })
  | (BaseAgentEvent & { type: 'message_delta'; messageId: string; delta: string })
  | (BaseAgentEvent & { type: 'message_completed'; messageId: string; content: string })
  | (BaseAgentEvent & { type: 'run_completed' })
  | (BaseAgentEvent & { type: 'run_failed'; stepId: string; error: AgentError })
  | (BaseAgentEvent & { type: 'run_cancelled' })

export class AgentRequestError extends Error {
  readonly status: number
  readonly apiCode: number | undefined
  readonly data: unknown

  constructor(message: string, status: number, apiCode?: number, data?: unknown) {
    super(message)
    this.name = 'AgentRequestError'
    this.status = status
    this.apiCode = apiCode
    this.data = data
  }
}

export interface StartAgentRunOptions {
  scenario: AgentScenario
  message?: string
  token: string
  signal?: AbortSignal
  onEvent: (event: AgentEvent) => void
  onError?: (error: Error) => void
  onClose?: () => void
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === 'AbortError'
}

function redirectToLogin() {
  clearAuth()
  if (typeof window === 'undefined' || window.location.pathname === '/login') return
  const redirect = `${window.location.pathname}${window.location.search}${window.location.hash}`
  window.location.replace(`/login?redirect=${encodeURIComponent(redirect)}`)
}

async function toRequestError(response: Response) {
  let payload: { code?: unknown; msg?: unknown; data?: unknown } | null = null
  try {
    const body: unknown = await response.json()
    if (body && typeof body === 'object') {
      payload = body as { code?: unknown; msg?: unknown; data?: unknown }
    }
  } catch {
    payload = null
  }

  if (response.status === 401) {
    redirectToLogin()
  }

  const message =
    typeof payload?.msg === 'string' && payload.msg ? payload.msg : '网络异常，请稍后重试'
  const apiCode = typeof payload?.code === 'number' ? payload.code : undefined
  return new AgentRequestError(message, response.status, apiCode, payload?.data)
}

function parseSseFrame(frame: string): AgentEvent | null {
  let eventName = ''
  const dataLines: string[] = []

  for (const line of frame.split('\n')) {
    if (!line || line.startsWith(':')) continue
    const separator = line.indexOf(':')
    const field = separator === -1 ? line : line.slice(0, separator)
    let value = separator === -1 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') eventName = value.trim()
    if (field === 'data') dataLines.push(value)
  }

  if (!eventName || dataLines.length === 0) return null
  const payload: unknown = JSON.parse(dataLines.join('\n'))
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('SSE 事件数据格式错误')
  }
  return { ...(payload as Record<string, unknown>), type: eventName } as AgentEvent
}

export async function startAgentRun({
  scenario,
  message,
  token,
  signal,
  onEvent,
  onError,
  onClose,
}: StartAgentRunOptions): Promise<void> {
  let response: Response
  try {
    response = await fetch('/api/agent/runs', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token || getAuthToken()}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(message === undefined ? { scenario } : { scenario, message }),
      signal,
    })
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error
    const normalized = error instanceof Error ? error : new Error('网络异常，请稍后重试')
    onError?.(normalized)
    throw normalized
  }

  if (!response.ok) {
    throw await toRequestError(response)
  }
  if (!response.body) {
    const error = new Error('SSE 响应流不可用')
    onError?.(error)
    throw error
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8')
  let buffer = ''

  function consumeFrames(final = false) {
    buffer = buffer.replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      if (frame.trim()) {
        const event = parseSseFrame(frame)
        if (event) onEvent(event)
      }
      boundary = buffer.indexOf('\n\n')
    }

    if (final && buffer.trim()) {
      const event = parseSseFrame(buffer.replace(/\r\n/g, '\n'))
      if (event) onEvent(event)
      buffer = ''
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      consumeFrames()
    }
    buffer += decoder.decode()
    consumeFrames(true)
    if (!signal?.aborted) onClose?.()
  } catch (error) {
    if (isAbortError(error) || signal?.aborted) throw error
    const normalized = error instanceof Error ? error : new Error('SSE 流读取失败')
    onError?.(normalized)
    throw normalized
  } finally {
    reader.releaseLock()
  }
}

export function pauseRun(runId: string) {
  return request.post<unknown, ApiResult<AgentRunSnapshot>>(
    `/agent/runs/${encodeURIComponent(runId)}/pause`,
  )
}

export function resumeRun(runId: string) {
  return request.post<unknown, ApiResult<AgentRunSnapshot>>(
    `/agent/runs/${encodeURIComponent(runId)}/resume`,
  )
}

export function cancelRun(runId: string) {
  return request.post<unknown, ApiResult<AgentRunSnapshot>>(
    `/agent/runs/${encodeURIComponent(runId)}/cancel`,
  )
}

export function confirmRun(runId: string, decision: 'approve' | 'reject') {
  return request.post<unknown, ApiResult<AgentRunSnapshot>>(
    `/agent/runs/${encodeURIComponent(runId)}/confirm`,
    { decision },
  )
}

export function retryRun(runId: string) {
  return request.post<unknown, ApiResult<AgentRunSnapshot>>(
    `/agent/runs/${encodeURIComponent(runId)}/retry`,
  )
}

export function getActiveRun() {
  return request.get<unknown, ApiResult<AgentRunSnapshot | null>>('/agent/runs/active')
}
