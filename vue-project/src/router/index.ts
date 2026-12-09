import { createRouter, createWebHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useUserStore } from '@/stores/user'
import { T } from '@/i18n'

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
          meta: { title: '系统概览' },
        },
        {
          path: 'users',
          name: 'users',
          component: () => import('@/views/UserSettings.vue'),
          // 路由级权限：只有 admin 进得来
          meta: { title: '用户设置', roles: ['admin'] },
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
    return { path: '/dashboard' }
  }

  // 角色不够：提示 + 回首页
  const roles = to.meta.roles as string[] | undefined
  if (authUser && roles && !roles.includes(authUser.role)) {
    ElMessage.warning(T('没有访问权限'))
    return { path: '/dashboard' }
  }

  return true
})

export default router
