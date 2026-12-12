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
    "role": "admin",
    "permissions": ["page.dashboard", "page.users", "page.roles"]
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
  role: string
  permissions?: string[]
}

interface ApiResult<T> {
  code: number
  msg: string
  data: T
}
```

## 实现不变量

- 前端存储逻辑集中在 `vue-project/src/api/authStorage.ts`，其他模块通过该模块访问登录态。
- API 请求模块只负责请求和类型，不直接管理浏览器存储。
- 会话状态区分未知、已认证和匿名状态。
- 并发会话校验必须复用同一个验证请求，不能重复调用会话接口。
- 路由守卫必须先完成会话验证，再执行页面权限和页面跳转判断。
- 后端是页面权限的授权事实源；前端 `permissions` 只用于过滤菜单与路由。
- 后端进程级会话版本集中在 `node-project/sessionEpoch.js`。
- 登录签发和鉴权中间件必须使用同一个当前进程会话版本。
- 会话版本只存在内存中，不写入数据库、文件或日志。

## 集成验收

1. 清除浏览器数据后直接访问 `/users`，应进入 `/login?redirect=/users`。
2. 登录成功后应回到 `/users`。
3. 同一标签页刷新和历史前进/后退应保持登录。
4. 会话接口在并发导航时只执行一次有效验证。
5. 关闭浏览器会话并重新打开历史地址后应重新登录。
6. 后端重启后刷新页面或访问受保护接口，应收到 401 并返回登录页。
7. 管理员菜单和 `/users` 页面权限拦截保持正常。
8. 普通用户无 `page.users` 时访问 `/users` 会被拦截并返回首个可访问页面。
9. 用户没有任何页面权限时进入 `/no-access`，且不会发生重定向死循环。

## 约束与假设

- 当前后端按单进程部署。
- 以后使用多进程或负载均衡时，应改用所有实例共享的部署级 epoch 或集中式会话存储。
- 本方案不引入 HttpOnly Cookie、CSRF、主动吊销单个 token 或设备级会话管理。
- 浏览器崩溃恢复或恢复原标签页时，浏览器可能主动恢复 `sessionStorage`。
