# 登录态持久化与后端重启失效方案

## 共享契约

### 会话接口

- 前端调用：`GET /api/auth/session`
- Axios 去除 `/api` 后，后端实际路由：`GET /auth/session`
- 鉴权方式：`Authorization: Bearer <token>`
- 该接口只返回当前用户身份，不返回 token、JWT 元数据或 `sessionEpoch`。

成功响应：

```json
{
  "code": 0,
  "msg": "success",
  "data": {
    "userId": 1,
    "username": "admin",
    "role": "admin"
  }
}
```

认证失败响应：

```json
{
  "code": 401,
  "msg": "登录已失效，请重新登录",
  "data": null
}
```

### 会话规则

- 无 token、JWT 伪造或过期、`sessionEpoch` 缺失或不匹配，均返回 HTTP 401。
- JWT 有效期保持 2 小时不变。
- 后端每次进程启动时生成新的 `sessionEpoch`；此前进程签发的 token 必须立即失效。
- 前端使用 `sessionStorage` 保存 token 和用户信息，不再使用 `localStorage`。
- 同一标签页刷新和前进/后退保持登录。
- 关闭浏览器会话后必须重新登录。
- 主动退出、401 或会话验证失败时清理登录态并进入登录页。
- 网络验证失败采用 fail-closed：清理登录态并要求重新登录。

### 共享类型

```ts
interface AuthUser {
  userId: number
  username: string
  role: 'admin' | 'user'
}

interface ApiResult<T> {
  code: number
  msg: string
  data: T
}
```

## 前端任务

只修改 `vue-project`，不修改 `node-project` 或仓库共享文件，不新增依赖。

### 文件范围

- 新增 `vue-project/src/api/authStorage.ts`。
- 修改 `vue-project/src/api/user.ts`。
- 修改 `vue-project/src/stores/user.ts`。
- 修改 `vue-project/src/router/index.ts`。
- 修改 `vue-project/src/api/request.ts`。

### 实现要求

1. `authStorage.ts` 统一管理 `sessionStorage` 中的 token 和 user。
2. `authStorage.ts` 提供读取、保存、清理和安全 JSON 解析。
3. 首次读取时清理旧 `localStorage` 中的 token 和 user，防止旧 token 继续生效。
4. `src/api/user.ts` 只负责类型和 HTTP 请求，不直接管理 `sessionStorage`。
5. 在 `src/api/user.ts` 中抽取公共 `AuthUser` 类型，并新增 `fetchAuthSession()`。
6. `src/stores/user.ts` 使用 `authStorage` 初始化内存状态。
7. 用户态至少包含 `unknown`、`authenticated`、`anonymous` 三种验证状态。
8. `ensureSession()` 在无 token 时标记 anonymous；已验证时直接通过；未验证时调用 `fetchAuthSession()`。
9. 并发调用 `ensureSession()` 必须复用同一个 Promise，避免重复请求。
10. 会话验证成功后使用服务端返回的用户信息刷新角色和用户状态。
11. 登录成功后保存 token/user，并将状态标记为 authenticated。
12. `logout()` 同时清理内存状态和 `sessionStorage`。
13. 路由守卫改为异步；先完成会话验证，再执行角色和页面跳转判断。
14. 未通过验证时跳转 `/login?redirect=<原完整内部路径>`。
15. 已认证用户访问登录页时跳转 `/dashboard`。
16. `request.ts` 从 `authStorage` 读取 token；收到 401 时清理会话并保留回跳地址。
17. 避免登录页自身重复跳转和路由无限重定向。

### 前端验证

- 执行 `npm run build`。
- 执行 `npm run lint`。
- 检查未登录访问 `/users` 时进入登录页并携带 redirect。
- 检查登录后回跳、同标签页刷新、历史前进/后退。
- 检查关闭浏览器会话后重新登录。
- 检查会话验证失败和 401 都清理登录态。
- 汇报修改文件、验证结果和仍需后端联调的部分。

## 后端任务

只修改 `node-project`，不修改 `vue-project` 或仓库共享文件，不新增依赖或数据库表。

### 文件范围

- 新增 `node-project/sessionEpoch.js`。
- 修改 `node-project/routes/login.js`。
- 修改 `node-project/middlewares/auth.js`。

### 实现要求

1. `sessionEpoch.js` 使用 Node `crypto.randomUUID()` 在模块启动时生成随机值。
2. `sessionEpoch` 仅保存在当前进程内，不写入数据库、文件或日志。
3. 登录签发 JWT 时加入 `sessionEpoch`，并保持现有 2 小时 `expiresIn`。
4. `auth.js` 验签成功后继续比较 `payload.sessionEpoch` 与当前进程值。
5. `sessionEpoch` 缺失或不匹配时返回 401“登录已失效，请重新登录”。
6. 保持无 token、伪造 token 和过期 token 的 401 语义。
7. 验签成功后继续设置 `req.user`，保证现有路由和角色校验可用。
8. 在登录路由中新增受 `auth` 中间件保护的 `GET /session`。
9. `/session` 只返回 `req.user` 中的 `userId`、`username` 和 `role`。
10. 不修改现有 API 路径、统一响应包装或用户角色规则。

### 后端验证

- 启动服务并登录，确认新 token 可调用 `GET /auth/session`。
- 无 token、格式错误 token、伪造 token 均返回 401。
- 重启后端后，使用重启前 token 调用 `/auth/session` 返回 401。
- 确认 `/user`、`/stats`、`/device` 原有鉴权和角色规则未受影响。
- 如需测试过期 token，使用临时测试方式，不修改生产 2 小时有效期。
- 汇报修改文件、请求结果和仍需前端联调的部分。

## 前端 Agent 提示词

```text
读取并遵守根目录 AGENTS.md。
读取 docs/auth-session.md 的“共享契约”和“前端任务”部分。
在 vue-project 完成实现；不要修改后端或共享文件。
完成后运行构建和 lint，审查 diff 并汇报；不要提交或推送。
```

## 后端 Agent 提示词

```text
读取并遵守根目录 AGENTS.md。
读取 docs/auth-session.md 的“共享契约”和“后端任务”部分。
在 node-project 完成实现；不要修改前端或共享文件。
完成后验证登录、会话接口、401 和后端重启失效，审查 diff 并汇报；不要提交或推送。
```

## 集成验收

1. 清除浏览器数据后直接访问 `/users`，应进入 `/login?redirect=/users`。
2. 登录成功后应回到 `/users`。
3. 同一标签页刷新和历史前进/后退应保持登录。
4. 会话接口在并发导航时只执行一次有效验证。
5. 关闭浏览器会话并重新打开历史地址后应重新登录。
6. 后端重启后刷新页面或访问受保护接口，应收到 401 并返回登录页。
7. 管理员菜单和 `/users` 角色拦截保持正常。
8. 普通用户访问 `/users` 时仍被拦截并返回概览页。

## 约束与假设

- 当前后端按单进程部署。
- 以后使用多进程或负载均衡时，应改用所有实例共享的部署级 epoch 或集中式会话存储。
- 本方案不引入 HttpOnly Cookie、CSRF、主动吊销单个 token 或设备级会话管理。
- 浏览器崩溃恢复或恢复原标签页时，浏览器可能主动恢复 `sessionStorage`。
