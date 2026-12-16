import test from 'node:test'
import assert from 'node:assert/strict'
import {
  STEP_STATUSES,
  createSseParser,
  isValidKnownEvent,
  type SseEvent,
} from '../src/utils/sseParser.ts'

const encoder = new TextEncoder()

function frame(event: string, data: unknown, lineEnding = '\n') {
  return `${lineEnding === '\r\n' ? `event: ${event}\r\ndata: ${JSON.stringify(data)}\r\n\r\n` : `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`}`
}

function createCollector() {
  const events: SseEvent[] = []
  let protocolErrors = 0
  const parser = createSseParser({
    onEvent: (event) => events.push(event),
    onProtocolError: () => {
      protocolErrors += 1
    },
  })

  return {
    parser,
    events,
    get protocolErrors() {
      return protocolErrors
    },
  }
}

test('按单字节分片可还原含多字节 UTF-8 的完整 SSE 事件', () => {
  const collector = createCollector()
  const bytes = encoder.encode(
    frame('delta', { runId: 'run-中文', text: '你好😀' }) +
      frame('done', { runId: 'run-中文', status: 'completed', finalReply: '完成' }),
  )

  for (const byte of bytes) {
    collector.parser.feed(Uint8Array.of(byte))
  }
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.deepEqual(collector.events, [
    { event: 'delta', data: { runId: 'run-中文', text: '你好😀' } },
    { event: 'done', data: { runId: 'run-中文', status: 'completed', finalReply: '完成' } },
  ])
})

test('单块多事件与跨块事件均可按顺序解析', () => {
  const collector = createCollector()
  const first = frame('run_started', { runId: 'r1' })
  const second = frame('paused', { runId: 'r1', status: 'paused' })
  const third = frame('resumed', { runId: 'r1', status: 'running' })

  collector.parser.feed(encoder.encode(first + second))
  for (const char of third) {
    collector.parser.feed(encoder.encode(char))
  }
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.deepEqual(
    collector.events.map((event) => event.event),
    ['run_started', 'paused', 'resumed'],
  )
})

test('CRLF、注释、id/retry、未知字段与多行 data 由标准解析器正确处理', () => {
  const collector = createCollector()
  const stream = [
    ': keep-alive comment',
    'id: 12',
    'retry: 1000',
    'unknown-field: ignored',
    'event: delta',
    'data: {"runId":"r1",',
    'data: "text":"多行"}',
    '',
    '',
  ].join('\r\n')

  collector.parser.feed(encoder.encode(stream))
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.deepEqual(collector.events, [
    { event: 'delta', data: { runId: 'r1', text: '多行' } },
  ])
})

test('未知事件透传，尾部空白不产生伪事件', () => {
  const collector = createCollector()

  collector.parser.feed(
    encoder.encode(
      frame('custom_event', { anything: true }) +
        frame('delta', { runId: 'r1', text: 'ok' }) +
        '\n\n   \n',
    ),
  )
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.deepEqual(
    collector.events.map((event) => event.event),
    ['custom_event', 'delta'],
  )
})

test('合法 plan/step_status 与全部 StepStatus 枚举可解析', () => {
  const collector = createCollector()
  const steps = STEP_STATUSES.map((status, index) => ({
    id: `step-${index}`,
    title: `步骤 ${index}`,
    status,
  }))

  collector.parser.feed(
    encoder.encode(
      frame('plan', { runId: 'r1', steps }) +
        frame('step_status', { runId: 'r1', steps }),
    ),
  )
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.equal(collector.events.length, 2)
  assert.deepEqual((collector.events[1].data as { steps: unknown[] }).steps, steps)
})

test('非法 JSON、非对象与已知事件缺字段触发一次协议错误并停止后续派发', () => {
  const cases = [
    'event: delta\ndata: not-json\n\n',
    'event: delta\ndata: ["not","object"]\n\n',
    frame('delta', { runId: 'r1' }),
    frame('plan', { runId: 'r1' }),
    frame('step_status', {
      runId: 'r1',
      steps: [{ id: 'a', title: 'A', status: 'unknown' }],
    }),
    frame('paused', { runId: 'r1', status: 'running' }),
    frame('resumed', { runId: 'r1', status: 'paused' }),
    frame('done', { runId: 'r1', status: 'completed' }),
    frame('cancelled', {
      runId: 'r1',
      status: 'cancelled',
      reason: 'other',
      finalReply: '结束',
    }),
  ]

  for (const invalidFrame of cases) {
    const collector = createCollector()
    collector.parser.feed(
      encoder.encode(invalidFrame + frame('delta', { runId: 'r1', text: '不应派发' })),
    )
    collector.parser.finish()

    assert.equal(collector.protocolErrors, 1)
    assert.equal(collector.events.length, 0)
  }
})

test('EOF 丢弃未以空行结束的残余帧', () => {
  const collector = createCollector()

  collector.parser.feed(
    encoder.encode('event: delta\ndata: {"runId":"r1","text":"residual"}'),
  )
  collector.parser.finish()

  assert.equal(collector.protocolErrors, 0)
  assert.equal(collector.events.length, 0)
})

test('isValidKnownEvent 校验所有已知事件必需字段且未知事件返回 true', () => {
  const validSteps = [{ id: 'a', title: 'A', status: 'active' }]

  assert.equal(isValidKnownEvent('run_started', { runId: 'r1' }), true)
  assert.equal(isValidKnownEvent('plan', { runId: 'r1', steps: validSteps }), true)
  assert.equal(isValidKnownEvent('tool_call', {
    runId: 'r1',
    name: 'tool',
    arguments: { query: 'q' },
  }), true)
  assert.equal(isValidKnownEvent('tool_result', { runId: 'r1', output: 'ok' }), true)
  assert.equal(isValidKnownEvent('delta', { runId: 'r1', text: 'x' }), true)
  assert.equal(isValidKnownEvent('paused', { runId: 'r1', status: 'paused' }), true)
  assert.equal(isValidKnownEvent('resumed', { runId: 'r1', status: 'running' }), true)
  assert.equal(
    isValidKnownEvent('awaiting_confirmation', {
      runId: 'r1',
      status: 'awaiting_confirmation',
    }),
    true,
  )
  assert.equal(
    isValidKnownEvent('done', { runId: 'r1', status: 'completed', finalReply: 'ok' }),
    true,
  )
  assert.equal(
    isValidKnownEvent('failed', { runId: 'r1', status: 'failed', error: 'bad' }),
    true,
  )
  assert.equal(
    isValidKnownEvent('cancelled', {
      runId: 'r1',
      status: 'cancelled',
      reason: 'cancelled',
      finalReply: '结束',
    }),
    true,
  )
  assert.equal(
    isValidKnownEvent('error', { runId: 'r1', code: 'STREAM_ERROR', msg: 'error' }),
    true,
  )
  assert.equal(isValidKnownEvent('unknown', { anything: true }), true)
  assert.equal(isValidKnownEvent('delta', { runId: 'r1', text: 1 }), false)
})
