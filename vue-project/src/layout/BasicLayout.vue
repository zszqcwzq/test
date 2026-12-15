<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ChatDotRound, DataBoard, Setting, User } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import SettingsCenter from '@/components/SettingsCenter.vue'
import { T } from '@/i18n'
import { useUserStore } from '@/stores/user'
import { PAGE_PERMISSIONS } from '@/config/permissions'
import { roleLabel } from '@/api/user'

const route = useRoute()
const router = useRouter()
const userStore = useUserStore()
const settingsVisible = ref(false)

const activeMenu = computed(() => route.path)
const pageTitle = computed(() => T(String(route.meta.title ?? '')))
const menuItems = computed(() =>
  (
    [
      {
        path: '/dashboard',
        label: '系统概览',
        permission: PAGE_PERMISSIONS.dashboard,
        icon: DataBoard,
      },
      {
        path: '/agent',
        label: 'AI Agent',
        icon: ChatDotRound,
      },
      {
        path: '/users',
        label: '用户设置',
        permission: PAGE_PERMISSIONS.users,
        icon: Setting,
      },
      {
        path: '/roles',
        label: '角色设置',
        permission: PAGE_PERMISSIONS.roles,
        icon: User,
      },
    ] as {
      path: string
      label: string
      permission?: string
      icon: typeof DataBoard
    }[]
  ).filter((item) => !item.permission || userStore.hasPermission(item.permission)),
)

const currentRoleLabel = computed(() => roleLabel(userStore.user?.role ?? ''))

function handleLogout() {
  userStore.logout()
  ElMessage.success(T('已退出登录'))
  router.replace('/login')
}
</script>

<template>
  <el-container class="layout">
    <el-aside width="210px" class="aside">
      <div class="logo">{{ T('电力运维平台') }}</div>

      <!-- router 模式：菜单 index 直接当路径跳转 -->
      <el-menu :default-active="activeMenu" router class="menu">
        <el-menu-item v-for="item in menuItems" :key="item.path" :index="item.path">
          <el-icon><component :is="item.icon" /></el-icon>
          <span>{{ T(item.label) }}</span>
        </el-menu-item>
      </el-menu>
    </el-aside>

    <el-container>
      <el-header class="header">
        <span class="title">{{ pageTitle }}</span>

        <div class="right">
          <el-button class="settings-button" :icon="Setting" @click="settingsVisible = true">
            {{ T('设置中心') }}
          </el-button>
          <el-tag :type="userStore.isAdmin ? 'danger' : 'info'" effect="dark" size="small">
            {{ T(currentRoleLabel) }}
          </el-tag>
          <span class="username">{{ userStore.user?.username }}</span>
          <el-button link type="primary" @click="handleLogout">{{ T('退出登录') }}</el-button>
        </div>
      </el-header>

      <el-main class="main">
        <router-view />
      </el-main>
    </el-container>
  </el-container>

  <SettingsCenter v-model="settingsVisible" />
</template>

<style scoped>
.layout {
  height: 100%;
}

.aside {
  display: flex;
  flex-direction: column;
  background: var(--menu-bg);
  transition: background-color 0.2s ease;
}

.logo {
  height: 60px;
  line-height: 60px;
  text-align: center;
  color: #ffffff;
  font-size: 16px;
  font-weight: 600;
  letter-spacing: 1px;
}

.menu {
  border-right: none;
  --el-menu-bg-color: var(--menu-bg);
  --el-menu-text-color: var(--menu-text);
  --el-menu-hover-bg-color: rgba(255, 255, 255, 0.08);
  --el-menu-active-color: var(--accent-color);
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  background: var(--surface-bg);
  border-bottom: 1px solid var(--border-color);
  transition:
    background-color 0.2s ease,
    border-color 0.2s ease;
}

.title {
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.settings-button {
  --el-button-bg-color: var(--surface-bg);
  --el-button-text-color: var(--text-secondary);
  --el-button-border-color: var(--border-color);
}

.username {
  color: var(--text-secondary);
  font-size: 14px;
}

.main {
  background: var(--page-bg);
  padding: 20px;
  transition: background-color 0.2s ease;
}

@media (max-width: 860px) {
  .aside {
    width: 170px !important;
  }

  .right {
    gap: 8px;
  }
}
</style>
