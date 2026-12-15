# AI Agent 对话工作台演示说明

本文档说明 AMAL-6 的演示用 AI Agent 工作台。它用于面试演示与原理验证，不调用真实大模型、向量数据库或外部 AI 服务，也不读写数据库。运行、消息、步骤和工具结果只保存在后端进程内存与前端组件内存中。

## 1. 功能与边界

- 已登录用户可从侧边菜单进入 `/agent`，不需要额外 `page.*` 权限。
- 三个固定场景：知识问答、巡检任务、工具异常。
- 后端通过 SSE 推送运行状态、步骤、工具卡片和助手回答增量。
- 前端用纯文本渲染用户输入、回答、工具参数与结果，不使用富文本或 `v-html`。
- 后端保存终态运行直到进程重启，以支持快照查询和 `cancelled` 幂等取消；页面刷新不会恢复界面状态。
- `DB_IMPACT: NONE`：不修改 `schema.sql`，不新增表、权限节点、更新脚本或回滚脚本。

## 2. 前后端职责

| 层 | 主要文件 | 职责 |
| --- | --- | --- |
| 运行状态机 | `node-project/services/agentRuntime.js` | 场景定义、内存运行存储、步骤调度、工具模拟、状态迁移、事件 `seq`、断流清理 |
| HTTP/SSE 路由 | `node-project/routes/agent.js` | 参数校验、SSE 响应头与帧编码、15 秒心跳、运行控制与查询、JSON 响应包装 |
| 挂载与鉴权 | `node-project/app.js` | 仅挂载 `auth`，所有 `/agent/*` 接口复用现有 Bearer Token 与 `sessionEpoch` 校验 |
| 浏览器客户端 | `vue-project/src/api/agent.ts` | `fetch` 携带 Bearer Token、手动解析 SSE、401 清理登录态、控制接口调用 |
| 工作台页面 | `vue-project/src/views/AgentWorkbenchView.vue` | 对话区、输入区、执行面板、时间线、工具卡片、状态操作、自动滚动与旧流隔离 |
| 路由与菜单 | `vue-project/src/router/index.ts`、`vue-project/src/layout/BasicLayout.vue` | `/agent` 路由和所有已登录用户可见的 “AI Agent” 菜单 |
| 代理配置 | `vue-project/nginx.conf` | `/api/` 代理启用 HTTP/1.1 并关闭响应缓冲与缓存，避免 SSE 被聚合 |

前端不引入新的运行时依赖，也不使用额外状态库、Markdown 库或 AI SDK。Agent 页面代码只把当前运行保存在组件内存中。

## 3. 页面与 API

### 3.1 页面

- 地址：`/agent`，路由名 `agent`，不设置 `permission` 或 `public`。
- 左侧：消息流、示例指令、场景选择、最多 500 字的输入框、发送按钮。
- 右侧：运行状态标签、任务分析、步骤时间线、可展开的工具调用卡片、按状态显示的操作按钮。
- 所有用户可见文本均通过 Vue 文本插值或 `JSON.stringify` 输出，不使用 `v-html`。

### 3.2 API 一览

浏览器使用 `/api` 前缀；下文为后端实际路径。普通 JSON 响应统一为 `{ code, msg, data }`。

| 方法与路径 | 说明 |
| --- | --- |
| `POST /agent/runs` | 创建运行并直接返回 SSE。请求体 `{ scenario?, message? }`；`scenario` 缺省为 `knowledge_qa`；`message` 缺省使用场景默认提示语，显式传入时必须 trim 后为 1～500 字符 |
| `GET /agent/runs/active` | 返回当前用户的活动运行快照或 `null`；必须排在 `/:runId` 之前 |
| `GET /agent/runs/:runId` | 返回本人运行快照，包含 `completed` / `cancelled` 终态；不存在或非本人统一 404 |
| `POST /agent/runs/:runId/pause` | 仅 `running` 可暂停 |
| `POST /agent/runs/:runId/resume` | 仅 `paused` 可继续 |
| `POST /agent/runs/:runId/cancel` | 终止活动运行；`cancelled` 上重复取消幂等返回 200 且不重复发事件；`completed` 上取消返回 409 |
| `POST /agent/runs/:runId/confirm` | 请求体 `{ decision: "approve" \| "reject" }`，仅 `waiting_confirmation` 可用 |
| `POST /agent/runs/:runId/retry` | 仅 `failed` 可用，只重试当前失败步骤 |

认证失败由现有 `auth` 中间件返回 HTTP 401：

```json
{ "code": 401, "msg": "登录已失效，请重新登录", "data": null }
```

同一用户已有活动运行时，`POST /agent/runs` 返回 HTTP 409：

```json
{ "code": 409, "msg": "已有进行中的运行", "data": { "activeRunId": "<runId>" } }
```

运行归属校验贯穿查询与所有控制接口：不存在或属于他人的 `runId` 一律返回 `404`、`msg="运行不存在"`、`data=null`。

## 4. SSE 协议

`POST /api/agent/runs` 成功时返回 `Content-Type: text/event-stream; charset=utf-8`，响应头同时包含：

```text
Cache-Control: no-cache, no-transform
Connection: keep-alive
X-Accel-Buffering: no
```

每帧格式为：

```text
event: <事件类型>
data: <单行 JSON>

```

每个 `data` 包含 `runId` 与运行内从 1 开始严格递增的 `seq`。心跳为注释行 `: ping\n\n`，不计入 `seq`，在非终态且 15 秒没有事件时发送。

### 4.1 事件类型

| 事件 | 关键字段 | 说明 |
| --- | --- | --- |
| `run_started` | `runId, seq, snapshot` | 首条事件；创建运行与用户消息后发送 |
| `run_state` | `runId, seq, state, trigger, error?` | 每次运行状态迁移；`trigger` 包括 `pause/resume/confirm/reject/retry/cancel/failure/complete/confirm_wait` |
| `step_updated` | `runId, seq, step` | 步骤创建或状态、详情、错误、尝试次数变化时的完整快照 |
| `tool_call_updated` | `runId, seq, stepId, toolCall` | 工具状态、参数、结果、摘要或错误变化时的完整快照 |
| `message_delta` | `runId, seq, messageId, delta` | 助手回答的一个固定文本分块 |
| `message_completed` | `runId, seq, messageId, content` | 助手回答结束，`content` 为完整文本 |
| `run_completed` | `runId, seq` | 正常完成，随后服务端关闭流 |
| `run_failed` | `runId, seq, stepId, error` | 运行失败，但 SSE 保持打开等待重试/取消 |
| `run_cancelled` | `runId, seq` | 运行取消，随后服务端关闭流 |

### 4.2 示例事件流

```sse
event: run_started
data: {"runId":"...","seq":1,"snapshot":{...}}

event: step_updated
data: {"runId":"...","seq":2,"step":{"id":"step-1","status":"running",...}}

event: run_state
data: {"runId":"...","seq":11,"state":"waiting_confirmation","trigger":"confirm_wait"}

event: message_delta
data: {"runId":"...","seq":30,"messageId":"msg-xxxx-2","delta":"已完成模拟知识检索。"}

event: message_completed
data: {"runId":"...","seq":34,"messageId":"msg-xxxx-2","content":"..."}

event: run_completed
data: {"runId":"...","seq":37}
```

实际每条帧都以空行结束。前端使用 `TextDecoder({ stream: true })` 与缓冲区按 `\n\n` 分帧，可处理跨网络块的 JSON 和 UTF-8 字符。

## 5. 状态机

### 5.1 运行状态

```mermaid
stateDiagram-v2
    [*] --> running: POST /agent/runs
    running --> paused: pause
    paused --> running: resume
    running --> waiting_confirmation: 高风险工具前
    waiting_confirmation --> running: confirm(approve)
    waiting_confirmation --> failed: confirm(reject)
    running --> failed: 工具或步骤失败
    running --> completed: 全部步骤成功
    running --> cancelled: cancel / SSE close
    paused --> cancelled: cancel / SSE close
    waiting_confirmation --> cancelled: cancel / SSE close
    failed --> running: retry 普通工具失败
    failed --> waiting_confirmation: retry 需确认工具
    failed --> cancelled: cancel / SSE close
```

要点：

- 活动状态为 `running`、`waiting_confirmation`、`paused`、`failed`；同一用户同时只允许一个活动运行。
- `failed` 仍是活动状态，SSE 保持打开，直到重试、取消或连接断开。
- 进入 `completed` / `cancelled` 后只移除活动索引，不删除 `runs` 中的记录；记录保留至进程重启。
- `cancel` 对 `cancelled` 幂等，对 `completed` 返回 409。其他终态控制也返回对应 409。
- SSE 连接 `close` 时，活动运行转为 `cancelled`、清理定时器与活动索引，不向已关闭连接写事件。

### 5.2 步骤状态

- 步骤状态：`pending`、`running`、`waiting`、`succeeded`、`failed`、`cancelled`。
- 步骤序列固定：`analysis → plan → 工具步骤 → answer`；巡检任务场景包含两个工具步骤。
- 工具等待结果时，步骤为 `waiting + waitingReason=tool_result`。
- 创建巡检任务前，步骤为 `waiting + waitingReason=confirmation`，等待人工操作且不自动超时。
- 工具卡片状态：`pending`、`running`、`waiting_confirmation`、`succeeded`、`failed`、`rejected`。
- 任一步骤失败后不执行后续 `pending` 步骤；取消时仅当前运行/等待中的步骤置为 `cancelled`。
- 取消或断流时，已中断的助手消息由 `streaming` 收口为 `done`，前端同步移除流式生成标记，避免残留光标。

## 6. 场景、工具与延迟

| 场景 | 默认提示语 | 步骤 | 演示结果 |
| --- | --- | --- | --- |
| `knowledge_qa` 知识问答 | 请检索知识库并说明主变压器例行巡检的要点 | 分析 → 计划 → `knowledge_search` → 回答 | 正常流式完成 |
| `inspection_task` 巡检任务 | 请检索巡检规范，并创建一条主变压器巡检任务 | 分析 → 计划 → `knowledge_search` → `create_inspection_task` → 回答 | 审批后创建模拟任务；拒绝后失败，可重试再次确认 |
| `tool_failure` 工具异常 | 请检索知识库中关于红外测温的规范 | 分析 → 计划 → `knowledge_search` → 回答 | 第 1 次检索失败，重试第 2 次成功后回答 |

工具：

1. `knowledge_search`：参数 `{ "query": "..." }`，正常固定返回 3 条内置片段与来源，`resultSummary="找到 3 条知识片段"`。`tool_failure` 第 1 次尝试失败，错误码 `TOOL_ERROR`。
2. `create_inspection_task`：参数固定为主变压器巡检任务，需人工确认。确认后返回 `taskId="insp-<runId 前 8 位>"` 与固定任务信息；拒绝后错误码为 `TOOL_REJECTED`。

模拟延迟默认值：

| 动作 | 延迟 |
| --- | --- |
| `run_started` 后启动首步 | 300 ms |
| 步骤完成到下一步开始 | 400 ms |
| `knowledge_search` 执行 | 600 ms |
| 确认后执行 `create_inspection_task` | 500 ms |
| 助手回答相邻 `message_delta` | 150 ms |
| SSE 心跳 | 15000 ms |
| 人工确认 | 不自动超时 |

## 7. 演示脚本

### 7.1 正常问答与纯文本安全

1. 登录后从侧边菜单进入 “AI Agent”。
2. 点击“知识问答”示例指令。
3. 观察右侧任务理解、计划、知识检索与回答步骤依次变化，工具卡片显示 `knowledge_search`、3 条片段摘要。
4. 展开工具卡片查看完整参数 JSON 和结果 JSON；左侧助手回答逐块出现并自动滚动。
5. 在输入框中输入 `<img src=x onerror=alert(1)>` 并发送，确认页面只显示原始文本，不执行脚本。

### 7.2 人工确认与拒绝

1. 运行“巡检任务”示例，等待 `waiting_confirmation` 和确认提示。
2. 点击“确认执行”，观察 `create_inspection_task` 进入等待工具结果、再成功，并生成最终回答。
3. 再次运行并点击“拒绝”，运行进入 `failed`，工具状态为 `rejected`，后续回答步骤保持 `pending`。
4. 点击“重试当前步骤”，该步骤 `attempt` 变为 2，并再次进入人工确认。

### 7.3 暂停、继续与取消

1. 运行“知识问答”，在助手回答生成期间点击“暂停”；此时不再出现新的事件或增量。
2. 点击“继续”，观察回答从当前位置继续，最终内容与全部分块拼接一致，没有重复或缺失。
3. 运行中点击“停止生成”或“取消运行”，服务端写入 `run_cancelled` 后关闭 SSE，页面进入可发送状态。
4. 同一取消请求可幂等返回；在运行完成后再取消会得到 409。

### 7.4 工具失败与同流重试

1. 运行“工具异常”示例，第一次 `knowledge_search` 失败，界面显示错误，最终回答步骤仍为 `pending`。
2. 保持当前 SSE 连接并点击“重试当前步骤”；无需重新建立流，后续 `run_state`、步骤、工具、回答增量与完成事件继续从同一连接到达。
3. 观察助手回答包含红外测温和 3 条模拟片段来源摘要。

### 7.5 刷新、重新开始与登录失效

- 页面刷新后，消息、步骤和运行状态清空。若后端还未处理完旧连接关闭，新创建可能短暂收到 409 `activeRunId`；前端会取消该活动运行并只重试创建一次，仍冲突则提示用户。
- “重新开始”会先取消旧运行（若仍活动）、中止旧流并递增流代号，再发起新运行；旧流迟到的 `onEvent`、`onError`、`onClose` 均被忽略。
- 后端重启后，旧 Token 因 `sessionEpoch` 不匹配先收到 401，前端清理登录态并跳转登录页；重新登录后 `GET /agent/runs/active` 返回 `200 + data=null`，旧 `runId` 返回 404。

## 8. 验证命令

在对应目录执行：

```powershell
cd node-project
node --test tests/agentRuntime.test.js

cd ..\vue-project
pnpm run build
pnpm run lint

cd ..
docker compose config --quiet
```

后端集成验证需要启动服务并使用测试账号登录获取 Token，再通过 HTTP 客户端验证 SSE 响应头、事件顺序、控制接口、双用户隔离与重启失效语义。测试账号与 Token 不要写入仓库或日志。

## 9. 限制与不做项

- 不接入真实 LLM、Agent 框架、API Key、AI SDK 或模型切换。
- 不接入真实 RAG、Embedding、向量数据库、知识库上传或文件解析。
- 不做多 Agent 协作、任务队列、后台长任务、断线重连或 `Last-Event-ID` 重放。
- 不持久化会话、历史记录或运行状态，不提供分享链接。
- 不修改现有登录、会话校验、RBAC 模型或数据库结构。
- 不提供文件/图片/语音输入和复杂 Markdown 富文本渲染。
- 不包含生产级限流、监控、鉴权吊销、容量淘汰或多实例共享状态；内存运行记录会保留至进程重启。
