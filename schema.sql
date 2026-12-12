-- ============================================================
-- ops_db 建表脚本（按 node-project 当前代码 + 学习笔记反推）
-- 用法：
--   cd D:\test
--   Get-Content schema.sql -Raw | docker compose exec -T mysql mysql -uroot -pclwy1234
-- ============================================================

CREATE DATABASE IF NOT EXISTS ops_db
  DEFAULT CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE ops_db;

-- 用户表：对应 routes/login.js（登录时读 username / password_hash / role）
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  username      VARCHAR(50)  NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  role          VARCHAR(20)  NOT NULL DEFAULT 'user',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uk_username (username)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- 设备表：对应 routes/devices.js（insert 用 name / type，查询全表）
-- status：1 运行 / 0 停用（你笔记里的 UPDATE devices SET status = 0）
CREATE TABLE IF NOT EXISTS devices (
  id         INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name       VARCHAR(100) NOT NULL,
  type       VARCHAR(50)  NOT NULL,
  status     TINYINT      NOT NULL DEFAULT 1,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_type (type),
  KEY idx_name (name)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4;

-- RBAC：角色、页面权限节点、角色授权与一次性迁移标记。
CREATE TABLE IF NOT EXISTS roles (
  code       VARCHAR(32)  NOT NULL,
  name       VARCHAR(64)  NOT NULL,
  version    INT UNSIGNED NOT NULL DEFAULT 1,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (code)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS permissions (
  code        VARCHAR(64) NOT NULL,
  name        VARCHAR(64) NOT NULL,
  parent_code VARCHAR(64) NULL,
  node_type   ENUM('group','page') NOT NULL DEFAULT 'page',
  sort_order  INT NOT NULL DEFAULT 0,
  created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (code),
  KEY idx_parent (parent_code),
  CONSTRAINT fk_permissions_parent FOREIGN KEY (parent_code)
    REFERENCES permissions (code)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS role_permissions (
  role_code       VARCHAR(32) NOT NULL,
  permission_code VARCHAR(64) NOT NULL,
  created_at      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (role_code, permission_code),
  CONSTRAINT fk_rp_role FOREIGN KEY (role_code)
    REFERENCES roles (code) ON DELETE CASCADE,
  CONSTRAINT fk_rp_permission FOREIGN KEY (permission_code)
    REFERENCES permissions (code) ON DELETE CASCADE
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS schema_migrations (
  name       VARCHAR(64) NOT NULL,
  applied_at DATETIME    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (name)
) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4 COLLATE = utf8mb4_unicode_ci;

START TRANSACTION;

-- 内置角色只在缺失时创建，重放不得重置 version。
INSERT IGNORE INTO roles (code, name) VALUES ('user', '普通用户');

-- 历史用户角色原样回填，不修改任何用户行。
INSERT IGNORE INTO roles (code, name)
SELECT DISTINCT u.role, u.role
FROM users u
LEFT JOIN roles r ON r.code = u.role COLLATE utf8mb4_unicode_ci
WHERE u.role <> 'admin'
  AND TRIM(u.role) <> ''
  AND r.code IS NULL;

-- 冻结权限码表；先插入根节点，再插入 system 的子节点。
INSERT IGNORE INTO permissions (code, name, parent_code, node_type, sort_order)
VALUES ('page.dashboard', '系统概览', NULL, 'page', 10);

INSERT IGNORE INTO permissions (code, name, parent_code, node_type, sort_order)
VALUES ('system', '系统管理', NULL, 'group', 20);

INSERT IGNORE INTO permissions (code, name, parent_code, node_type, sort_order)
VALUES ('page.users', '用户设置', 'system', 'page', 21);

INSERT IGNORE INTO permissions (code, name, parent_code, node_type, sort_order)
VALUES ('page.roles', '角色设置', 'system', 'page', 22);

-- 默认页面授权只执行一次；标记存在后，重放不会恢复管理员已移除的授权。
INSERT IGNORE INTO role_permissions (role_code, permission_code)
SELECT r.code, 'page.dashboard'
FROM roles r
WHERE NOT EXISTS (
  SELECT 1 FROM schema_migrations
  WHERE name = 'rbac.seed.default_page_permissions.v1'
);

INSERT IGNORE INTO schema_migrations (name)
VALUES ('rbac.seed.default_page_permissions.v1');

COMMIT;

-- 两条测试数据，验证接口用（重复执行不会重复插入）
INSERT INTO devices (name, type, status)
SELECT '1号变压器', 'transformer', 1
WHERE NOT EXISTS (SELECT 1 FROM devices WHERE name = '1号变压器');

INSERT INTO devices (name, type, status)
SELECT '2号开关柜', 'switchgear', 1
WHERE NOT EXISTS (SELECT 1 FROM devices WHERE name = '2号开关柜');
