import { createRouter, createWebHistory } from 'vue-router'
import { ElMessage } from 'element-plus'
import { useUserStore } from '@/stores/user'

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

router.beforeEach((to) => {
  const userStore = useUserStore()

  // 未登录：除了公开页，一律回登录页，并记住原地址
  if (!to.meta.public && !userStore.token) {
    return { path: '/login', query: { redirect: to.fullPath } }
  }

  // 已登录还想去登录页：直接送回首页
  if (to.meta.public && userStore.token) {
    return { path: '/dashboard' }
  }

  // 角色不够：提示 + 回首页
  const roles = to.meta.roles as string[] | undefined
  if (roles && !roles.includes(userStore.user?.role ?? '')) {
    ElMessage.warning('没有访问权限')
    return { path: '/dashboard' }
  }

  return true
})

export default router
