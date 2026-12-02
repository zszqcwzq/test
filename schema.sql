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

-- 两条测试数据，验证接口用（重复执行不会重复插入）
INSERT INTO devices (name, type, status)
SELECT '1号变压器', 'transformer', 1
WHERE NOT EXISTS (SELECT 1 FROM devices WHERE name = '1号变压器');

INSERT INTO devices (name, type, status)
SELECT '2号开关柜', 'switchgear', 1
WHERE NOT EXISTS (SELECT 1 FROM devices WHERE name = '2号开关柜');
