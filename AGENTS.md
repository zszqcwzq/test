# 仓库 Agent 指南

## 项目结构

- `vue-project`：Vue 3 + Vite 前端。
- `node-project`：Express 后端。
- 仓库根目录负责 Docker Compose、数据库初始化和跨应用共享配置。
- 除非任务明确要求，只修改目标应用目录；跨目录或共享文件修改必须提前说明。

## 常用命令

在对应目录执行：

- 前端安装、构建和检查：`cd vue-project`，然后执行 `npm ci`、`npm run build`、`npm run lint`。
- 后端安装和启动：`cd node-project`，然后执行 `npm ci`、`node app.js`。
- 后端目前没有有效的自动化测试脚本，未实际执行时不得声称测试通过。
- 验证 Compose 配置：在仓库根目录执行 `docker compose config --quiet`。

## 接口约定

- 浏览器请求统一使用 `/api` 前缀。
- Vite/Nginx 将 `/api/*` 转发给后端时移除 `/api` 前缀。
- API 响应统一使用 `{ code, msg, data }`。
- 已登录请求使用 `Authorization: Bearer <token>`。
- 前端存在 token 不代表会话有效，受保护会话必须由后端确认。
- 认证失败返回 HTTP 401，响应中的 `data` 为 `null`。
- 功能专属接口和验收标准放在 `docs/` 中，不把一次性任务细节写进本文件。

## 认证与会话

- 修改认证、登录跳转或会话校验前，先阅读 `docs/auth-session.md`。
- 前端只使用 `sessionStorage` 保存登录态，不使用 `localStorage`。
- 本地存在 Token 不代表会话有效；受保护页面必须由后端确认当前会话。
- 收到 401、会话验证失败或主动退出时，必须清理登录态并返回登录页。
- 后端 Token 包含当前进程的 `sessionEpoch`；后端重启后旧 Token 必须失效。
- 保持 JWT 2 小时有效期，修改前必须说明原因。
- 不得修改 `/auth/session` 响应结构或认证语义而不更新契约和前后端测试。

## 安全与编码

- 禁止提交或输出 `.env`、密码、JWT 密钥、API Key 或真实 Token。
- `.env.example` 只能包含占位值。
- 不把敏感信息写入日志、代码、测试快照或对话内容。
- 文本文件统一使用 UTF-8；修改中文注释时不要进行 GBK/UTF-8 二次转换。
- 保留用户已有的无关改动，不使用破坏性 Git 命令。

## 工作流程

- 修改前检查当前分支、工作树和现有实现。
- 严格遵循任务声明的目录与文件范围。
- 优先复用现有依赖、组件和项目模式。
- 完成后运行相关构建、lint、语法或配置检查。
- 审查最终 Diff，汇报修改文件、验证结果和剩余风险。
- 除非任务明确要求，不要提交或推送 Git。

