import axios from 'axios'
import { clearAuth, getAuthToken } from './authStorage'
import request, { type ApiResult } from './request'
import { createSseParser, type SseEvent } from '@/utils/sseParser'

export type AgentRunStatus =
  | 'running'
  | 'paused'
  | 'awaiting_confirmation'
  | 'completed'
  | 'cancelled'
  | 'failed'

export type StepStatus =
  | 'pending'
  | 'active'
  | 'waiting'
  | 'paused'
  | 'done'
  | 'failed'
  | 'cancelled'

export interface AgentPlanStep {
  id: string
  title: string
  status: StepStatus
}

export interface AgentToolCall {
  name: string
  arguments: { query: string }
}

export type AgentStreamKind = 'create' | 'tool' | 'cancel'

export type AgentStreamEvent =
  | { event: 'run_started'; data: { runId: string } }
  | { event: 'plan'; data: { runId: string; steps: AgentPlanStep[] } }
  | { event: 'step_status'; data: { runId: string; steps: AgentPlanStep[] } }
  | {
      event: 'tool_call'
      data: { runId: string; name: string; arguments: { query: string } }
    }
  | { event: 'tool_result'; data: { runId: string; output: string } }
  | { event: 'delta'; data: { runId: string; text: string } }
  | { event: 'paused'; data: { runId: string; status: 'paused' } }
  | { event: 'resumed'; data: { runId: string; status: 'running' } }
  | {
      event: 'awaiting_confirmation'
      data: { runId: string; status: 'awaiting_confirmation' }
    }
  | {
      event: 'done'
      data: { runId: string; status: 'completed'; finalReply: string }
    }
  | { event: 'failed'; data: { runId: string; status: 'failed'; error: string } }
  | {
      event: 'cancelled'
      data: {
        runId: string
        status: 'cancelled'
        reason: 'rejected' | 'cancelled'
        finalReply: string
      }
    }
  | { event: 'error'; data: { runId: string; code: 'STREAM_ERROR'; msg: string } }

const HEADER_TIMEOUT_MS = 10000
const KNOWN_EVENT_NAMES = new Set([
  'run_started',
  'plan',
  'step_status',
  'tool_call',
  'tool_result',
  'delta',
  'paused',
  'resumed',
  'awaiting_confirmation',
  'done',
  'failed',
  'cancelled',
  'error',
])

const ALLOWED_EVENTS: Record<AgentStreamKind, ReadonlySet<string>> = {
  create: new Set([
    'run_started',
    'plan',
    'step_status',
    'tool_call',
    'awaiting_confirmation',
    'error',
  ]),
  tool: new Set([
    'run_started',
    'step_status',
    'tool_result',
    'delta',
    'paused',
    'resumed',
    'done',
    'failed',
    'error',
  ]),
  cancel: new Set(['run_started', 'step_status', 'cancelled']),
}

const TERMINAL_EVENTS: Record<AgentStreamKind, ReadonlySet<string>> = {
  create: new Set(['awaiting_confirmation', 'error']),
  tool: new Set(['done', 'failed', 'error']),
  cancel: new Set(['cancelled']),
}

export interface OpenStreamOptions {
  path: string
  body?: unknown
  streamKind: AgentStreamKind
  onOpen: () => void
  onEvent: (event: AgentStreamEvent) => void
  onHttpError: (status: number, msg: string | null) => void
  onUnauthorized: () => void
  onTimeout: () => void
  onNetworkError: () => void
  onProtocolError: (kind: 'pre_stream' | 'in_stream') => void
  onInterrupted: () => void
}

export interface AgentStreamHandle {
  stop: () => void
}

function redirectToLogin() {
  clearAuth()
  if (window.location.pathname !== '/login') {
    const redirect = `${window.location.pathname}${window.location.search}${window.location.hash}`
    window.location.replace(`/login?redirect=${encodeURIComponent(redirect)}`)
  }
}

function isKnownStreamEvent(event: SseEvent): event is AgentStreamEvent {
  return KNOWN_EVENT_NAMES.has(event.event)
}

export function openAgentStream(options: OpenStreamOptions): AgentStreamHandle {
  const controller = new AbortController()
  let timeoutId: ReturnType<typeof setTimeout> | null = null
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let stopped = false
  let finished = false
  let headerReceived = false

  function clearHeaderTimeout() {
    if (timeoutId !== null) {
      clearTimeout(timeoutId)
      timeoutId = null
    }
  }

  function cancelActiveReader() {
    const current = reader
    reader = null
    if (!current) return
    void current
      .cancel()
      .catch(() => undefined)
      .finally(() => {
        try {
          current.releaseLock()
        } catch {
          // reader 可能已随流关闭而释放，无需处理。
        }
      })
  }

  const stop = () => {
    if (stopped || finished) return
    stopped = true
    clearHeaderTimeout()
    cancelActiveReader()
    controller.abort()
  }

  timeoutId = setTimeout(() => {
    if (stopped || finished || headerReceived) return
    stopped = true
    controller.abort()
    options.onTimeout()
  }, HEADER_TIMEOUT_MS)

  async function run() {
    const token = getAuthToken()
    if (!token) {
      finished = true
      clearHeaderTimeout()
      redirectToLogin()
      options.onUnauthorized()
      return
    }

    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
      Accept: 'text/event-stream',
    }
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }

    let response: Response
    try {
      response = await fetch(`/api${options.path}`, {
        method: 'POST',
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: controller.signal,
      })
    } catch {
      if (stopped || finished) return
      finished = true
      clearHeaderTimeout()
      options.onNetworkError()
      return
    }

    if (stopped || finished) return
    headerReceived = true
    clearHeaderTimeout()

    if (response.status === 401) {
      finished = true
      controller.abort()
      redirectToLogin()
      options.onUnauthorized()
      return
    }

    if (!response.ok) {
      let message: string | null = null
      try {
        const data = (await response.json()) as Partial<ApiResult<unknown>>
        if (typeof data?.msg === 'string' && data.msg.length > 0) {
          message = data.msg
        }
      } catch {
        message = null
      }
      if (stopped || finished) return
      finished = true
      options.onHttpError(response.status, message)
      return
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      finished = true
      options.onProtocolError('pre_stream')
      return
    }

    if (!response.body) {
      options.onOpen()
      finished = true
      options.onInterrupted()
      return
    }

    options.onOpen()
    reader = response.body.getReader()
    let terminalReceived = false

    const failInStreamProtocol = () => {
      if (stopped || finished || terminalReceived) return
      stopped = true
      finished = true
      cancelActiveReader()
      controller.abort()
      options.onProtocolError('in_stream')
    }

    const parser = createSseParser({
      onEvent: (rawEvent) => {
        if (stopped || finished) return
        if (!isKnownStreamEvent(rawEvent)) return
        if (!ALLOWED_EVENTS[options.streamKind].has(rawEvent.event)) {
          failInStreamProtocol()
          return
        }

        options.onEvent(rawEvent)
        if (TERMINAL_EVENTS[options.streamKind].has(rawEvent.event)) {
          terminalReceived = true
          finished = true
          cancelActiveReader()
        }
      },
      onProtocolError: failInStreamProtocol,
    })

    try {
      while (!stopped && !finished) {
        const { done, value } = await reader.read()
        if (stopped || finished) break
        if (done) {
          reader.releaseLock()
          reader = null
          parser.finish()
          if (!terminalReceived && !stopped && !finished) {
            finished = true
            options.onInterrupted()
          }
          break
        }
        parser.feed(value)
      }
    } catch {
      if (!stopped && !finished) {
        finished = true
        cancelActiveReader()
        options.onInterrupted()
      }
    } finally {
      clearHeaderTimeout()
      if (reader) {
        cancelActiveReader()
      }
    }
  }

  void Promise.resolve().then(run)
  return { stop }
}

type StreamHandlers = Omit<OpenStreamOptions, 'path' | 'body' | 'streamKind'>

export function createAgentTaskStream(
  message: string,
  handlers: StreamHandlers,
): AgentStreamHandle {
  return openAgentStream({
    ...handlers,
    streamKind: 'create',
    path: '/agent/tasks',
    body: { message },
  })
}

export function confirmAgentTaskStream(
  runId: string,
  handlers: StreamHandlers,
): AgentStreamHandle {
  return openAgentStream({
    ...handlers,
    streamKind: 'tool',
    path: `/agent/tasks/${encodeURIComponent(runId)}/confirm`,
  })
}

export function rejectAgentTaskStream(
  runId: string,
  handlers: StreamHandlers,
): AgentStreamHandle {
  return openAgentStream({
    ...handlers,
    streamKind: 'cancel',
    path: `/agent/tasks/${encodeURIComponent(runId)}/reject`,
  })
}

export function cancelAgentTaskStream(
  runId: string,
  handlers: StreamHandlers,
): AgentStreamHandle {
  return openAgentStream({
    ...handlers,
    streamKind: 'cancel',
    path: `/agent/tasks/${encodeURIComponent(runId)}/cancel`,
  })
}

export function retryAgentTaskStream(
  runId: string,
  handlers: StreamHandlers,
): AgentStreamHandle {
  return openAgentStream({
    ...handlers,
    streamKind: 'tool',
    path: `/agent/tasks/${encodeURIComponent(runId)}/retry`,
  })
}

export interface AgentControlResult {
  ok: boolean
  status?: number
  msg?: string
}

async function postAgentControl(
  runId: string,
  action: 'pause' | 'resume',
): Promise<AgentControlResult> {
  try {
    await request.post<unknown, ApiResult<{ runId: string; status: string }>>(
      `/agent/tasks/${encodeURIComponent(runId)}/${action}`,
    )
    return { ok: true, status: 200 }
  } catch (error) {
    if (axios.isAxiosError(error)) {
      const status = error.response?.status
      if (status === 401) {
        return { ok: false, status: 401, msg: '登录已失效，请重新登录' }
      }
      if (status) {
        const data = error.response?.data as Partial<ApiResult<unknown>> | undefined
        const msg = typeof data?.msg === 'string' ? data.msg : undefined
        return { ok: false, status, msg: msg || `控制请求失败（HTTP ${status}）` }
      }
    }
    return { ok: false, msg: '控制请求失败，请稍后重试' }
  }
}

export function pauseAgentTask(runId: string) {
  return postAgentControl(runId, 'pause')
}

export function resumeAgentTask(runId: string) {
  return postAgentControl(runId, 'resume')
}
