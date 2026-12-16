import { createParser, type EventSourceMessage } from 'eventsource-parser'

export interface SseEvent {
  event: string
  data: unknown
}

export interface SseParserOptions {
  onEvent: (event: SseEvent) => void
  onProtocolError: () => void
}

type DataRecord = Record<string, unknown>

function isString(value: unknown): value is string {
  return typeof value === 'string'
}

function isRecord(value: unknown): value is DataRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export const STEP_STATUSES = [
  'pending',
  'active',
  'waiting',
  'paused',
  'done',
  'failed',
  'cancelled',
] as const

function isSteps(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (step) =>
        isRecord(step) &&
        isString(step.id) &&
        isString(step.title) &&
        isString(step.status) &&
        STEP_STATUSES.includes(step.status as (typeof STEP_STATUSES)[number]),
    )
  )
}

export const KNOWN_EVENTS: Record<string, (data: DataRecord) => boolean> = {
  run_started: (data) => isString(data.runId),
  plan: (data) => isString(data.runId) && isSteps(data.steps),
  step_status: (data) => isString(data.runId) && isSteps(data.steps),
  tool_call: (data) =>
    isString(data.runId) &&
    isString(data.name) &&
    isRecord(data.arguments) &&
    isString(data.arguments.query),
  tool_result: (data) => isString(data.runId) && isString(data.output),
  delta: (data) => isString(data.runId) && isString(data.text),
  paused: (data) => isString(data.runId) && data.status === 'paused',
  resumed: (data) => isString(data.runId) && data.status === 'running',
  awaiting_confirmation: (data) =>
    isString(data.runId) && data.status === 'awaiting_confirmation',
  done: (data) =>
    isString(data.runId) && data.status === 'completed' && isString(data.finalReply),
  failed: (data) => isString(data.runId) && data.status === 'failed' && isString(data.error),
  cancelled: (data) =>
    isString(data.runId) &&
    data.status === 'cancelled' &&
    (data.reason === 'rejected' || data.reason === 'cancelled') &&
    isString(data.finalReply),
  error: (data) =>
    isString(data.runId) && data.code === 'STREAM_ERROR' && isString(data.msg),
}

export function isValidKnownEvent(event: string, data: DataRecord): boolean {
  const validate = KNOWN_EVENTS[event]
  return validate ? validate(data) : true
}

export function createSseParser(options: SseParserOptions) {
  const decoder = new TextDecoder('utf-8')
  let stopped = false

  const parser = createParser({
    onEvent(message: EventSourceMessage) {
      if (stopped) return

      const name = message.event || 'message'
      let parsed: unknown
      try {
        parsed = JSON.parse(message.data)
      } catch {
        stopped = true
        options.onProtocolError()
        return
      }

      if (!isRecord(parsed) || !isValidKnownEvent(name, parsed)) {
        stopped = true
        options.onProtocolError()
        return
      }

      options.onEvent({ event: name, data: parsed })
    },
    onError() {
      // 未知字段或非法 retry 不影响本项目事件协议，忽略库的帧级报告。
    },
  })

  function feed(chunk: Uint8Array) {
    if (stopped) return
    parser.feed(decoder.decode(chunk, { stream: true }))
  }

  function finish() {
    if (stopped) return
    decoder.decode()
    // EOF 时未以空行结束的残余帧由 SSE 规范丢弃，不调用 reset({ consume: true })。
  }

  return { feed, finish, isStopped: () => stopped }
}
