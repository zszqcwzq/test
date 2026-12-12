# 页面 RBAC 运行与迁移说明

## 数据模型

RBAC 使用四张纯增量表：

- `roles`：可配置角色及其并发控制版本 `version`。
- `permissions`：页面权限节点和分组节点；`node_type` 只能是 `page` 或 `group`。
- `role_permissions`：角色与页面权限的授权关系，分组节点不得写入。
- `schema_migrations`：不可重复执行的一次性迁移标记。

`users.role` 仍是一用户一角色的角色码，不加外键，也不改写既有用户行。`admin` 是代码中的超级管理员角色码，不在 `roles` 表中，始终拥有全部 `page` 节点；其他非空历史角色码由迁移回填到 `roles`。

## 冻结权限码表

| code | 名称 | 类型 | 父节点 | 排序 |
| --- | --- | --- | --- | --- |
| `page.dashboard` | 系统概览 | page | — | 10 |
| `system` | 系统管理 | group | — | 20 |
| `page.users` | 用户设置 | page | `system` | 21 |
| `page.roles` | 角色设置 | page | `system` | 22 |

后端权限表是授权事实源。前端 Manifest 只负责路由、菜单与展示映射，不能替代后端校验。

## 迁移

执行根目录的 `schema.sql` 即可完成增量建表、角色回填、权限节点种子和一次性默认授权。种子与一次性授权在单个事务内执行；任一 DML 失败时停止，不要使用会忽略错误的 `--force` 选项。

首次迁移按迁移前行为为非 `admin` 角色授予 `page.dashboard`。一次性标记为：

```text
rbac.seed.default_page_permissions.v1
```

标记存在后，即使完整重放 `schema.sql`，也不会重新插入管理员已删除的默认授权，也不会重置 `roles.version`。迁移只补缺失的角色、权限节点和标记。

已运行的数据卷不会自动重新执行初始化 SQL；升级现有环境时，需要由部署人员向现有 `ops_db` 执行一次更新后的 `schema.sql`。

## 当前用户角色诊断

空字符串或仅空白的 `users.role` 不会被回填，也不会被改写。其有效权限为空，刷新后进入 `/no-access`。可通过以下查询定位：

```sql
SELECT id, username, role
FROM users
WHERE role <> 'admin' AND TRIM(role) = '';
```

## API

所有接口都使用 `{ code, msg, data }`，并沿用 `Authorization: Bearer <token>`。

- `GET /auth/session`：身份数据追加有序、去重的 `permissions` 页面码。
- `GET /permission/tree`：返回嵌套 `data.tree`；节点字段为 `code/name/parentCode/nodeType/sortOrder/children`。
- `GET /role/list`：只返回 `roles` 表中的角色，不返回 `admin`。
- `GET /role/:code/permissions`：返回当前角色页面权限及操作者可授予集合。
- `PUT /role/:code/permissions`：按 `baseVersion` 全量覆盖页面权限。

权限树发现孤儿、环、自引用、非法层级或不可达节点时整体失败，接口返回 HTTP 500、`msg=权限树数据异常`、`data=null`，并在后端日志记录异常节点。不会返回部分树，也不会静默丢弃节点。

角色权限保存先检查参数、节点和操作者授权边界，再比较版本。相同集合重复提交是幂等操作；集合变化但 `baseVersion` 过期时返回 409，`data` 包含 `currentVersion` 和当前 `permissionCodes`。写事务使用 `roles` 行锁，成功提交后主动失效当前进程的角色权限缓存。

## 生效时机

- 后端 API：保存后的下一次请求立即使用新权限，授予和撤销都不等待 30 秒缓存 TTL。
- 前端菜单与路由：已打开页面不会实时变化；用户刷新页面、重新执行会话校验后更新。
- 现有会话不会因权限修改被踢下线，JWT 载荷、两小时有效期和 `sessionEpoch` 语义均未改变。

## 部署与回滚

升级顺序为数据库、后端、前端。旧前端配合新后端时可能短暂显示无权访问的菜单，但后端仍会返回 403。

回滚时先回滚前端和后端，RBAC 表可保留不删。回滚到旧后端后，应用会重新按硬编码 `admin` 角色判断，数据库中的新授权不再生效。回滚不会删除或改写用户行。

## 多实例限制

本期权限缓存位于单进程内存，适用于当前单实例部署。若改为多实例或负载均衡，需要换成集中式缓存，或让权限校验每请求读取数据库；仅依赖 30 秒 TTL 会产生实例间短期不一致。
