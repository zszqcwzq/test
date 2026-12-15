import { createRouter, createWebHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useUserStore } from '@/stores/user'
import { T } from '@/i18n'
import { PAGE_PERMISSIONS } from '@/config/permissions'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    {
      path: '/login',
      name: 'login',
      component: () => import('@/views/LoginView.vue'),
      meta: { public: true, title: '登录' },
    },
    {
      path: '/',
      component: () => import('@/layout/BasicLayout.vue'),
      redirect: '/dashboard',
      children: [
        {
          path: 'dashboard',
          name: 'dashboard',
          component: () => import('@/views/DashboardView.vue'),
          meta: { title: '系统概览', permission: PAGE_PERMISSIONS.dashboard },
        },
        {
          path: 'agent',
          name: 'agent',
          component: () => import('@/views/AgentWorkbenchView.vue'),
          meta: { title: 'AI Agent' },
        },
        {
          path: 'users',
          name: 'users',
          component: () => import('@/views/UserSettings.vue'),
          meta: { title: '用户设置', permission: PAGE_PERMISSIONS.users },
        },
        {
          path: 'roles',
          name: 'roles',
          component: () => import('@/views/RoleSettings.vue'),
          meta: { title: '角色设置', permission: PAGE_PERMISSIONS.roles },
        },
        {
          path: 'no-access',
          name: 'no-access',
          component: () => import('@/views/NoAccessView.vue'),
          meta: { title: '没有访问权限' },
        },
      ],
    },
    { path: '/:pathMatch(.*)*', redirect: '/dashboard' },
  ],
})

router.beforeEach(async (to) => {
  const userStore = useUserStore()
  const authUser = await userStore.ensureSession()

  // 会话验证失败：公开页放行，其余页面回登录页并记住完整原地址
  if (!authUser && !to.meta.public) {
    return { path: '/login', query: { redirect: to.fullPath } }
  }

  // 已通过后端验证的用户不需要再次进入登录页
  if (authUser && to.name === 'login') {
    return { path: userStore.firstAccessiblePath() }
  }

  // 页面权限不足：提示并跳到该用户第一个可访问页面。
  const permission = to.meta.permission as string | undefined
  if (authUser && permission && !userStore.hasPermission(permission)) {
    ElMessage.warning(T('没有访问权限'))
    const fallback = userStore.firstAccessiblePath()
    if (to.path === fallback) return true
    return { path: fallback }
  }

  return true
})

export default router
