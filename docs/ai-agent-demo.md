# AI Agent SSE 流式 Demo（Spec v8）

```text
SPEC_VERSION: v8
ACCEPTANCE_VERSION: v8
DB_IMPACT: NONE
```

## 1. 功能概述与范围

本功能在现有 Vue 3 + Express 应用中新增一个面向初学者的 AI Agent 前端演示页 `/agent`。它不接入真实大模型，也不调用外部工具，而是由后端用确定性的本地 Mock 流程驱动前端学习以下能力：

- 使用浏览器原生 `fetch` + `ReadableStream` 建立带 Bearer Token 的 POST SSE 流；
- 使用成熟库 `eventsource-parser` 完成 SSE 帧解析，前端只维护事件契约与 UI 映射；
- 实时展示任务计划步骤状态、工具调用参数与结果、等待确认、暂停、异常等状态；
- 以分片 `delta` 增量渲染助手回复；
- 支持确认、拒绝、取消、失败后重试、停止生成、清空会话；
- 在确认/重试工具流中支持真实的暂停/继续控制；
- 对 401、非 2xx、2xx 非 SSE、连接失败、10 秒连接超时、流中断、流内 `error`、协议错误给出确定的界面行为。

范围边界：

- 仅使用组件内存保存消息与当前流程；刷新页面状态清空。
- 不读写数据库，不修改 `schema.sql`、认证、会话、RBAC 或权限节点。
- 不提供心跳、保活注释帧、自动重连、幂等重连、假死检测、主动/被动关闭区分、`Last-Event-ID`、事件回放、暂停持久化、规划流暂停、真实 LLM、多 Agent、任务队列或工作流引擎。
- `DB_IMPACT: NONE`：无数据库更新/回滚脚本，无 release manifest。

## 2. 前后端职责边界

| 层 | 负责 |
| --- | --- |
| 后端 `node-project/routes/agent.js` | 流程内存状态机、归属校验、消息校验、计划生成、工具选择与模拟执行、失败判定、回复文案、步骤状态推进、暂停/继续状态迁移、SSE 事件写出与断开清理 |
| 后端 `services/agentFlow.js` | 纯函数与固定文案：消息校验、三步计划、工具调用、Mock 工具、最终回复、取消文案、Unicode 码点分片 |
| 后端 `services/sse.js` | SSE 响应头与三行帧格式化 `event`/`data`/空行 |
| 前端 `utils/sseParser.ts` | 调用 `eventsource-parser` 分帧；`TextDecoder` 流式解码 UTF-8；JSON 对象与已知事件必需字段校验；协议错误回调；EOF 丢弃未完成残余帧 |
| 前端 `api/agent.ts` | 5 个 SSE 流封装、2 个 JSON 控制封装、Bearer 头、10 秒响应头超时、401 清理跳转、非 2xx 解析、当前流允许事件集合与终态判定、`onOpen` 时序 |
| 前端 `views/AgentDemoView.vue` | 页面阶段状态机、消息列表、步骤/工具/等待/暂停/异常可视化、事件到 UI 的映射、动作与暂停/继续按钮、停止生成本地收敛、清空会话 |

前端不推导业务计划、不判断失败条件、不生成工具结果、不按步骤 `id` 推断状态。所有计划标题、步骤状态、工具名与参数、工具结果、增量回复、错误和结束语均来自后端事件，并按纯文本插值渲染。

## 3. 状态机

### 3.1 后端单个流程状态

状态集合：

```text
running | paused | awaiting_confirmation | completed | cancelled | failed
```

内部记录保存在模块级 `Map<runId, record>`，包含 `userId`、`runId`、`message`、`status`、`activeStreamKind`、`activeStream`、`attempt`、`failedStage`、`plan`、`toolCall`、`toolResult`、`finalReply`、`error`、`cancelReason`。`userId` 与 `activeStream` 不进入任何事件或响应。

主要迁移：

| 当前状态 | 触发 | 目标状态 |
| --- | --- | --- |
| 无 | `POST /agent/tasks` 校验通过且用户无 `running`/`paused` 流程 | `running` |
| `running`（创建流） | 规划事件发完 | `awaiting_confirmation` |
| `awaiting_confirmation` | `confirm` | `running`（工具流） |
| `running`（工具流） | `pause` | `paused`（现有 SSE 保持打开） |
| `paused` | `resume` | `running`（继续当前 SSE 流） |
| `running`（工具成功） | 事件发完 | `completed` |
| `running`（模拟失败 `attempt=1`） | 模拟工具失败 | `failed`（`failedStage='tool'`） |
| `failed` 且 `failedStage='tool'` | `retry` | `running`（`attempt += 1`） |
| `awaiting_confirmation` | `reject` / `cancel` | `cancelled` |
| `running` / `paused` | 客户端在终态前断开 | `cancelled`（`client_aborted`） |
| `awaiting_confirmation` | 同用户创建新任务 | `cancelled`（`superseded`） |

同一用户存在 `running`/`paused` 流程时，新任务返回 HTTP 409 `当前有进行中的任务，请稍后再试`。存在 `awaiting_confirmation` 时，旧流程被 `superseded`，新任务正常创建。

步骤快照固定三步，状态由后端推进：

- 创建流：`active/pending/pending` → `done/active/pending` → `done/waiting/pending`；
- 工具流成功：`done/active/pending` → `done/done/active` → `done/done/done`；
- 工具流失败：`done/active/pending` → `done/failed/pending`；
- 暂停/继续只把当前 `active` 步骤临时改为 `paused` 或恢复为 `active`；
- 客户端断开时，`active`/`paused`/`waiting` 统一收敛为 `cancelled`。

### 3.2 前端页面阶段

```text
idle | connecting | streaming | paused | awaiting_confirmation | completed | failed | cancelled
```

辅助状态包括：`streamKind`（`create` / `tool` / `cancel` / `null`）、`currentRun`、`requestError`、`controlError`、`controlPending`、`canRetry`、`previousPhase`、`previousCanRetry`。

`currentRun` 生命周期：

1. `sendTask` 发起时清空为 `null`；
2. 收到 HTTP 200 且 `Content-Type` 含 `text/event-stream` 时，在 `onOpen` 中初始化默认对象（`runId: ''`、`plan: []`、`serverStatus: 'running'` 等）；
3. 首个 `run_started` 事件把 `runId` 写入 `currentRun.runId`；
4. 之后 `plan`、`step_status`、`tool_call`、`tool_result`、`delta`、`paused`、`resumed`、终态与错误事件按事件类型更新状态。

## 4. API 与 SSE 协议

浏览器统一请求 `/api/agent/...`，Vite/Nginx 去除 `/api` 后，后端路由为 `/agent/...`。所有接口挂载现有 `auth` 中间件，不使用 `requirePermission`，所以任意已登录用户（含无页面权限用户）均可访问；Token 只通过 `Authorization: Bearer <token>` 发送，不进入 URL。

### 4.1 五个 SSE 流接口

| 方法与路径 | 触发 | 成功响应 |
| --- | --- | --- |
| `POST /agent/tasks` | 创建任务并规划 | HTTP 200 `text/event-stream` |
| `POST /agent/tasks/:runId/confirm` | 确认并执行工具 | HTTP 409 错误或 200 SSE |
| `POST /agent/tasks/:runId/reject` | 拒绝执行 | HTTP 200 SSE（短流） |
| `POST /agent/tasks/:runId/cancel` | 取消流程 | HTTP 200 SSE（短流） |
| `POST /agent/tasks/:runId/retry` | 失败后重试工具 | HTTP 200 SSE |

成功 SSE 响应头：

```text
Content-Type: text/event-stream; charset=utf-8
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

帧格式为 `event: <name>\ndata: <单行 JSON>\n\n`，不发送 `id:`、`retry:`、注释保活帧或默认 `message` 事件。

### 4.2 事件全集

| 事件 | 适用流 | 必需字段 | 说明 |
| --- | --- | --- | --- |
| `run_started` | 全部 | `runId` | 第一帧 |
| `plan` | 创建流 | `runId`, `steps` | 三步初始计划，步骤含 `id`/`title`/`status` |
| `step_status` | 创建、确认、重试、拒绝、取消 | `runId`, `steps` | 后端最新完整步骤快照 |
| `tool_call` | 创建流 | `runId`, `name`, `arguments.query` | 后端选择模拟工具与参数 |
| `tool_result` | 确认/重试成功 | `runId`, `output` | 工具执行成功 |
| `delta` | 确认/重试成功 | `runId`, `text` | 最终回复片段 |
| `paused` | 确认/重试工具流 | `runId`, `status: 'paused'` | 非终态，流保持打开 |
| `resumed` | 确认/重试工具流 | `runId`, `status: 'running'` | 非终态，恢复输出 |
| `awaiting_confirmation` | 创建流终态 | `runId`, `status` | 等待人工动作，本响应结束 |
| `done` | 确认/重试终态 | `runId`, `status: 'completed'`, `finalReply` | 流程完成 |
| `failed` | 确认/重试终态 | `runId`, `status: 'failed'`, `error` | 业务失败 |
| `cancelled` | 拒绝/取消终态 | `runId`, `status`, `reason`, `finalReply` | `reason` 为 `rejected` 或 `cancelled` |
| `error` | 创建、确认、重试终态 | `runId`, `code: 'STREAM_ERROR'`, `msg` | 流内未预期异常；拒绝/取消流不发送 |

步骤状态枚举：`pending`、`active`、`waiting`、`paused`、`done`、`failed`、`cancelled`。

事件顺序：

- 创建流：`run_started` → `plan` → `step_status` → `tool_call` → `step_status` → `awaiting_confirmation`。
- 确认成功流：`run_started` → `step_status` → `tool_result` → `step_status` → `delta`×N → `step_status` → `done`。
- 确认失败流：`run_started` → `step_status` → `step_status`（工具 `failed`）→ `failed`。
- 重试流：按当前规则必成功，顺序同成功流。
- 拒绝/取消流：`run_started` → `step_status`（工具 `cancelled`）→ `cancelled`。
- 工具流可在检查点插入成对的 `paused` → `step_status` 与 `resumed` → `step_status`。暂停期间不发送 `tool_result`、`delta`、终态或 `error`。

示例帧：

```text
event: step_status
data: {"runId":"<uuid>","steps":[{"id":"understand","title":"理解任务","status":"done"},{"id":"tool","title":"调用模拟工具 mock_lookup","status":"waiting"},{"id":"summarize","title":"汇总结果并回复","status":"pending"}]}

event: paused
data: {"runId":"<uuid>","status":"paused"}

event: delta
data: {"runId":"<uuid>","text":"[模拟 Agent]"}

```

最终回复按 Unicode 码点每片最多 6 个字符切分，`delta.text` 顺序拼接严格等于 `done.finalReply`。事件之间使用 50ms 短延迟形成可见增量；延迟不是验收时间契约。

### 4.3 两个 JSON 控制接口

| 方法与路径 | 成功响应 | 允许条件 |
| --- | --- | --- |
| `POST /agent/tasks/:runId/pause` | HTTP 200 JSON `{ code: 0, msg: 'success', data: { runId, status: 'paused' } }` | `status='running'` 且 `activeStreamKind='tool'` 且流未关闭 |
| `POST /agent/tasks/:runId/resume` | HTTP 200 JSON `{ code: 0, msg: 'success', data: { runId, status: 'running' } }` | `status='paused'` 且活动 SSE 流仍打开 |

成功时，后端在返回 JSON 之前同步迁移状态，并通过当前活动 SSE 流写出 `paused`/`resumed` 与最新 `step_status`。控制接口本身不新建 SSE 流。

非法、重复、创建/规划流期间或终态调用返回 HTTP 409 JSON `当前状态不允许暂停`/`当前状态不允许继续`；跨用户或不存在流程返回 404 `流程不存在`。

### 4.4 建立流前的 JSON 错误

所有流建立前的错误使用 `{ code, msg, data: null }` JSON：

- 400：`消息内容不合法`（缺失、非字符串、trim 后为空或超过 500 个 UTF-16 码元）。
- 401：由现有 `auth` 中间件返回 `登录已失效，请重新登录`。
- 404：不存在或不属于当前用户的 `runId`，返回 `流程不存在`。
- 409：非法状态迁移或已有进行中任务。
- 500：未预期异常由现有错误中间件返回 `服务器错误`。

动作与控制接口不读取请求体；前端均不发送请求体。

## 5. 前端解析、流控制与增量渲染

### 5.1 `sseParser.ts` 与 `eventsource-parser`

`vue-project/src/utils/sseParser.ts` 是 `eventsource-parser` 的薄适配层：

- 使用 `createParser({ onEvent, onError })` 完成行缓冲、`\r\n`/`\r`/`\n` 行尾、注释、多行 `data:`、`id`/`retry` 与未知字段消费；
- `TextDecoder('utf-8')` 只在 `feed(chunk)` 中做 `{ stream: true }` 字节到文本的解码；
- 不手写行缓冲、CRLF 截断或多行 `data:` 拼接；
- 库的 `onError` 仅报告 `unknown-field`/`invalid-retry` 等非业务帧级问题，适配层忽略；
- 每个库派发事件先 `JSON.parse`，要求结果为 JSON 对象；
- `KNOWN_EVENTS` 与 `isValidKnownEvent` 校验 13 种已知事件的必需字段、`StepStatus` 枚举，以及 `paused.status='paused'`、`resumed.status='running'`；
- 未知事件名透传给流客户端，由流客户端忽略；
- 非法 JSON、非对象或已知事件缺必需字段触发一次 `onProtocolError()` 并停止后续派发；
- `finish()` 不调用强制派发残余帧的 reset，EOF 时未以空行结束的残余帧按 SSE 规范丢弃。

### 5.2 `openAgentStream` 同步句柄与 `onOpen`

`vue-project/src/api/agent.ts` 的 `openAgentStream` 是同步函数，立即返回 `{ stop(): void }` 句柄，内部异步启动请求。页面进入 `connecting` 时即可保存句柄并支持停止。

客户端行为：

1. 从现有 `getAuthToken()` 读取 Token；为空时不发请求并按未登录处理；
2. 原生 `fetch` 请求 `/api<path>`，发送 `Authorization: Bearer` 与 `Accept: text/event-stream`；仅创建任务添加 `Content-Type: application/json` 和 JSON 请求体；
3. 等待响应头阶段设置 10000ms 定时器；收到响应头立即清除；流式接收与暂停阶段无空闲超时、不重连；
4. HTTP 401：清除登录态并按当前完整路径跳转 `/login?redirect=...`，不继续解析；
5. 其他非 2xx：尝试解析响应 JSON 的 `msg`；前端展示 `msg`，无 `msg` 时为 `请求失败（HTTP <status>）`；按 pre-stream 失败恢复；
6. HTTP 2xx 但 `Content-Type` 不含 `text/event-stream`：调用 `onProtocolError('pre_stream')`，页面显示 `响应格式错误` 并恢复原阶段；
7. HTTP 200 SSE：清除连接超时，先调用一次 `onOpen`，再创建 reader 读取响应体；
8. 解析器协议错误或已知事件不属于当前流允许集合：调用 `onProtocolError('in_stream')`，取消 reader、中止连接，页面显示 `流数据解析失败`；
9. EOF 时未收到当前流期望终态：调用 `onInterrupted`，页面显示 `连接中断，响应可能不完整`；
10. 收到终态事件：停止读取并取消 reader；`paused`/`resumed` 不是终态，继续读取；
11. `stop()` 幂等，中止 fetch、取消 reader、清理定时器，不触发错误回调。

允许事件集合：

- `create`：`run_started`、`plan`、`step_status`、`tool_call`、`awaiting_confirmation`、`error`；
- `tool`：`run_started`、`step_status`、`tool_result`、`delta`、`paused`、`resumed`、`done`、`failed`、`error`；
- `cancel`：`run_started`、`step_status`、`cancelled`。

期望终态分别为：

- `create`：`awaiting_confirmation` / `error`；
- `tool`：`done` / `failed` / `error`；
- `cancel`：仅 `cancelled`。

例如创建流收到 `paused`，或拒绝/取消流收到 `error`/`paused`/`resumed`，会按流内协议错误处理，不会进入可重试的业务失败状态。

### 5.3 事件到页面状态与视觉映射

| 事件 | 前端更新 |
| --- | --- |
| `run_started` | 写入 `runId`；确认/重试工具流同时把 `toolState='running'`、`serverStatus='running'` |
| `plan` | 保存步骤快照；用事件步骤动态拼出计划消息；`toolState=null` |
| `step_status` | 整体覆盖步骤快照，步骤面板实时切换标签与样式 |
| `tool_call` | 保存工具名与 `query`，`toolState='selected'` |
| `awaiting_confirmation` | `toolState='waiting'`，进入等待确认阶段 |
| `tool_result` | `toolState='success'`，保存并展示结果，追加 `工具结果：<output>` 消息 |
| `delta` | 首次创建流式助手消息，之后向同一消息追加文本，显示流式光标 |
| `paused` | 阶段切为 `paused`，`serverStatus='paused'`，清空 `controlError` |
| `resumed` | 阶段切回 `streaming`，`serverStatus='running'`，清空 `controlError` |
| `done` | 结束流式消息；无流式消息时用 `finalReply` 兜底；进入 `completed` |
| `failed` | 工具卡片失败；追加 `任务失败：<error>`；`canRetry=true` |
| `cancelled` | 工具卡片取消；追加 `finalReply`；进入 `cancelled` |
| `error` | 不追加消息；保留部分输出并结束流式状态；展示 `msg`；创建流不可重试、工具流可重试 |

执行流程可视化只使用 Vue 模板、文本插值与 CSS：

- 步骤列表：顺序、标题与 `pending/active/waiting/paused/done/failed/cancelled` 状态标签和样式；
- 工具卡片：工具名、`query` 参数、`selected/waiting/running/success/failed/cancelled` 状态、结果与错误文本；
- 等待确认、已暂停、执行异常区域有明确文本标签；
- 消息内容不做 HTML/Markdown 解析，不使用 `v-html`/`innerHTML`。

### 5.4 停止生成与前后端收敛

用户点击“停止生成”时：

- `connecting`：创建任务回到 `idle` 并保留输入；动作恢复到 `previousPhase` 与 `previousCanRetry`；
- `streaming`/`paused`：保留用户消息和已输出的部分助手内容，结束流式标记，追加 `已停止生成。`；阶段置 `cancelled`，`currentRun.serverStatus='cancelled'`、`cancelReason='user_aborted'`；步骤中 `active/paused/waiting` 收敛为 `cancelled`，工具状态中 `selected/waiting/running` 收敛为 `cancelled`，已成功工具与结果保留。

后端在响应 `close` 且未正常结束时，将 `running`/`paused` 流程置为 `cancelled`、`cancelReason='client_aborted'`、`finalReply='客户端已断开连接，流程已终止。'`，并以同样规则收敛步骤，清空活动流引用。组件 `onBeforeUnmount` 也会调用 `stop()`，所以刷新或离开页面会触发同一后端清理。

### 5.5 pre-stream 与流内错误恢复

- 所有动作发起前保存 `previousPhase` 与 `previousCanRetry`；
- HTTP 非 2xx、连接失败、10 秒连接超时、2xx 非 SSE、连接阶段用户停止，均按 pre-stream 失败恢复：
  - 创建任务：回到 `idle`、保留输入、`currentRun` 保持 `null`、不追加用户消息；
  - 动作：恢复 `previousPhase`/`previousCanRetry`、保留 `currentRun` 与消息，`retry` 失败后仍保持可重试；
- 流内中断或协议错误：进入 `failed`、`serverStatus='failed'`、`canRetry=false`、保留已输出内容，不追加额外消息；
- 流内 `error` 事件：创建流进入失败且 `canRetry=false`；确认/重试工具流进入失败且 `canRetry=true`；不追加额外消息；
- 业务 `failed` 事件：通过 `failed` 事件展示，附带 `任务失败：...` 消息与可重试按钮。

## 6. 暂停/继续控制与并发语义

### 6.1 控制时序

1. 工具流 `streaming` 阶段显示“暂停”（仅 `streamKind='tool'` 时）；
2. 点击“暂停”设置 `controlPending=true`，调用 `pauseAgentTask(runId)`；
3. 后端同步置 `paused`，在活动 SSE 流写 `paused` 与 `step_status`（活动步骤变 `paused`），返回 200 JSON；
4. 前端阶段只由 SSE `paused` 事件切换；控制响应返回后仅复位 `controlPending`；
5. 已暂停阶段显示“继续生成”与“停止生成”，暂停期间不会收到 `tool_result`/`delta`/终态事件；
6. 点击“继续生成”调用 `resumeAgentTask(runId)`；后端置 `running`，写 `resumed` 与 `step_status`（恢复 `active`），返回 200 JSON；
7. 前端收到 `resumed` 后回到 `streaming`，继续接收剩余 `delta`，不重复、不丢失，最终收到 `done`。

控制请求与 SSE 事件经由两条连接传输，先后顺序不保证；前端不因控制接口 200 提前切换阶段。

### 6.2 控制请求错误

`pauseAgentTask`/`resumeAgentTask` 复用现有 `@/api/request` 的 axios 实例：

- Bearer 头、401 清理登录态并跳转、10 秒超时、统一 `ElMessage.error` 均由现有拦截器处理；
- 页面不重复弹窗，只维护 `controlError` 与 `controlPending`；
- 非 2xx（含 404/409）或网络异常不中止活动 SSE、不改变 `phase`、不重置 `currentRun` 或消息；
- 控制请求返回 401 时，页面中止当前活动流并清空本地状态，由拦截器负责清理登录态与跳转。

### 6.3 并发与 409

- 同一用户存在 `running`/`paused` 流程时新任务返回 409；
- `running` 工具流仅 `pause` 合法；`paused` 仅 `resume` 合法；
- 重复 `pause`、重复 `resume`、在规划流/等待确认/终态调用控制接口返回 409；
- `confirm`/`reject`/`cancel`/`retry` 的非法状态返回对应 409，不修改流程；
- 同一 `runId` 并发 `confirm` 或并发 `pause` 只有一个成功，其余返回 409；
- 后端在首次 `await`/写响应前同步完成状态校验与迁移，Node 单线程保证同一流程的请求按到达顺序判定；
- 无幂等键、无自动重试、无状态查询接口。

### 6.4 失败阶段与可重试性

后端内部记录 `failedStage: null | 'plan' | 'tool'`：

- 创建/规划流未预期异常：`failedStage='plan'`，`error='流处理发生错误，请重新发送'`，`retry` 返回 409；
- 工具流模拟失败或未预期异常：`failedStage='tool'`，可 `retry`；
- 前端创建流收到 `error` 时 `canRetry=false`；确认/重试工具流收到 `error` 时 `canRetry=true`。

这样避免创建阶段失败后通过 `retry` 绕过人工确认直接执行工具。

## 7. 数据库、兼容性与部署

- `DB_IMPACT: NONE`：不修改 `schema.sql`、不新增表、不生成迁移/回滚脚本或 release manifest；不删除数据卷、不重跑 `schema.sql`。
- 现有认证、会话、RBAC、用户/角色/设备/统计接口语义保持不变。
- 后端先发布新增 `/agent/*` 路由，再发布前端页面；回滚顺序相反。没有数据迁移需要回滚。
- `vue-project/nginx.conf` 的 `location /api/` 保持原 `proxy_pass` 与转发头，并新增：

```nginx
proxy_http_version 1.1;
proxy_set_header Connection "";
proxy_buffering off;
proxy_cache off;
```

该配置关闭 `/api/` 的代理缓冲，保证 SSE 帧经 Nginx 实时到达；现有 JSON API 请求/响应语义不变。`vite.config.js` 不改，Vite 开发代理天然透传流。

## 8. 文件职责与阅读顺序

建议按以下顺序阅读：

1. `node-project/services/agentFlow.js`：固定计划、Mock 工具、文案与分片纯函数；
2. `node-project/services/sse.js`：SSE 响应头与帧格式；
3. `node-project/routes/agent.js`：流程状态机、SSE 流、暂停/继续、断连处理；
4. `node-project/tests/agentFlow.test.js`：纯函数与帧格式自动化测试；
5. `vue-project/src/utils/sseParser.ts`：`eventsource-parser` 适配与事件契约校验；
6. `vue-project/tests/sseParser.test.ts`：解析器自动化测试；
7. `vue-project/src/api/agent.ts`：流客户端、动作封装与 JSON 控制封装；
8. `vue-project/src/views/AgentDemoView.vue`：页面状态、事件映射与可视化；
9. `node-project/app.js`、`vue-project/src/router/index.ts`、`vue-project/src/layout/BasicLayout.vue`：挂载与导航入口。

## 9. 演示脚本

1. **正常成功与可视化**：登录后从侧边栏点击“AI Agent”进入 `/agent`；点击示例“模拟查询今天的天气”，点击发送；观察连接中→流式执行中、步骤状态变化、工具卡片参数与“已选择→等待确认”；点击“确认执行”，观察工具执行中→成功、工具结果消息、增量回复逐步增长、全部步骤完成、流程状态已完成。
2. **暂停/继续**：确认执行后、回复尚未完成前点击“暂停”；观察流程状态已暂停、活动步骤已暂停、连接仍显示已连接；等待短暂时间确认不再新增回复；点击“继续生成”，观察恢复 `resumed`、步骤恢复进行中、剩余回复继续到达并最终完成。
3. **拒绝**：等待确认时点击“拒绝执行”，观察工具步骤与卡片已取消、消息追加 `已拒绝执行工具，流程已结束。`，无工具结果。
4. **取消**：等待确认时点击“取消流程”，观察结束语 `流程已取消。`。
5. **停止生成**：在确认流式输出或已暂停阶段点击“停止生成”，观察保留部分输出、追加 `已停止生成。`、流程状态已取消、连接状态未连接；后端旧流程为 `client_aborted`，后续动作/控制返回 409。
6. **失败与重试**：点击示例“模拟失败：检查环境”并发送，确认后观察工具步骤/卡片失败、错误提示、`任务失败：...`、重试按钮；点击“重试”后第二次尝试成功完成。
7. **清空会话**：在空闲、等待确认或终态点击“清空会话”，观察消息、当前流程、步骤、工具卡片、输入与错误提示清空并回到空闲；等待确认下清空不调用后端，下一次创建任务时后端将旧流程 `superseded`。
8. **刷新页面**：在流式或已暂停阶段刷新，旧连接被中止，新页面为空闲且消息、流程、暂停状态全部清空。
9. **流中断**：在流式阶段临时中断网络，页面保留部分内容并显示 `连接中断，响应可能不完整`，不自动重试。
10. **后端重启**：重启后端后旧 Token 因 `sessionEpoch` 变化收到 401，前端清理登录态并跳转登录页；重新登录后旧 `runId` 调用动作/控制返回 404 `流程不存在`，进入 `/agent` 可重新开始。

## 10. 依赖与 SDK 替代决策

### 10.1 新增依赖

| 包名 | 版本约束 | 许可/维护/依赖 | 使用环境 | 体积影响 | 锁文件变化 | 替代原因 |
| --- | --- | --- | --- | --- | --- | --- |
| `eventsource-parser` | `^4.1.3` | rexxars 维护、MIT、零运行时依赖 | 浏览器 ESM 与现代 Node；仓库 Node engines 满足 | 解包约 98KB，导入 `createParser` 可按需 tree-shake | `vue-project/package.json` 与 `vue-project/pnpm-lock.yaml` 仅新增该包条目 | 替代手写 SSE 行缓冲、CRLF、注释、多行 `data:` 与分片边界处理，减少样板和协议缺陷 |

依赖约束：

- 前端仅新增 `eventsource-parser`，不新增其他依赖或重型可视化/状态管理/完整 SSE 客户端/WebSocket 库；
- 后端 `node-project/package.json` 依赖列表不变；
- `schema.sql`、数据库、认证/RBAC 实现、`vue-project/src/api/request.ts` 均不修改；
- 构建镜像前需执行 `pnpm install` 同步锁文件。

### 10.2 方案选择记录

| 能力 | 结论 | 原因 |
| --- | --- | --- |
| SSE 帧解析 | 使用 `eventsource-parser` | 协议分帧复杂且易错；薄适配层只保留本项目 JSON 对象、事件字段与步骤状态枚举校验 |
| 流式传输 | 保留 SSE + 原生 `fetch`/`ReadableStream`/`AbortController` | 标准 Web API 支持 POST、Bearer 头、逐块读取与主动中止 |
| UTF-8 解码 | 保留 `TextDecoder` | 浏览器标准 API，处理多字节字符跨字节分片 |
| 后端 SSE 写出 | 保留极简 `formatSseEvent` | 仅三行拼接，引入服务端 SSE 框架反而增加复杂度 |
| WebSocket | 不切换 | 浏览器原生 WebSocket 不能设置 `Authorization` 头；需重写接口、鉴权、暂停/继续、Nginx 与测试；`ws` 是 Node 服务端库 |
| 原生 `EventSource` | 不使用 | 只支持 GET、不能设置自定义 Bearer 头且自带自动重连，不符合本版协议 |
| axios 读流 | 不使用 | 默认浏览器 XHR 适配器不能逐块读取响应体 |
| 暂停/继续控制请求 | 复用现有 axios `request` | 自动附带 Bearer、处理 401 清理跳转与 10 秒超时、统一错误提示；页面不重复弹窗 |
| 流程可视化 | 原生 Vue 模板 + CSS | 简单可读，避免第三方可视化/状态管理依赖 |

## 11. 自动化验证与测试范围

- 后端纯函数与 SSE 帧格式：`node-project/tests/agentFlow.test.js`（`pnpm run test:agent`）。
- 前端 SSE 适配层：`vue-project/tests/sseParser.test.ts`（`pnpm run test:agent`），覆盖逐字节 UTF-8、`CRLF`、注释、`id`/`retry`、未知字段、多行 `data:`、未知事件、非法 JSON/缺字段、`StepStatus` 校验、`paused`/`resumed` 校验、EOF 残余帧丢弃。
- 前端静态检查与构建：`pnpm run lint`、`pnpm run build`；核查无 `v-html`/`innerHTML`/新增存储键、无硬编码业务计划/工具/失败判断、无未授权依赖。
- 后端集成验证：启动服务后以 `curl -N` 或 Node 脚本验证 5 条 SSE 流、2 条 JSON 控制接口、401/404/409、暂停/继续时间线、断连清理、跨用户隔离、并发确认与重启语义。
- Compose 配置：仓库根目录 `docker compose config --quiet`。
- 经 Nginx 8080 进行 E2E 抽查，观察 `delta` 分片增量到达与暂停/继续控制。

## 12. 明确不做项与后续版本

本版明确不做：WebSocket、心跳/保活、断线自动重连、幂等重连、假死检测、主动/被动关闭区分、`Last-Event-ID` 断点续传、事件重放、暂停持久化/刷新恢复、规划流暂停、真实 LLM、真实外部工具、多 Agent、任务队列、工作流引擎、对话持久化、多实例共享状态、复杂工作流与生产级监控。

后续版本可在人工确认后另行规划：规划流暂停、暂停/恢复断点续传、心跳保活、自动重连与事件续播、真实 LLM 流式网关、工具调用协议扩展、对话持久化与多实例状态共享。
