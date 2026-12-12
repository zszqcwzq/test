<script setup lang="ts">
import { useRouter } from 'vue-router'
import { T } from '@/i18n'
import { useUserStore } from '@/stores/user'

const router = useRouter()
const userStore = useUserStore()

function handleLogout() {
  userStore.logout()
  router.replace('/login')
}
</script>

<template>
  <div class="no-access">
    <el-card shadow="never" class="card">
      <el-empty :description="T('当前账号没有任何可访问页面')">
        <el-button type="primary" @click="handleLogout">{{ T('退出登录') }}</el-button>
      </el-empty>
    </el-card>
  </div>
</template>

<style scoped>
.no-access {
  display: flex;
  min-height: 60vh;
  align-items: center;
  justify-content: center;
}

.card {
  width: min(520px, 100%);
}
</style>
