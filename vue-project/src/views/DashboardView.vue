<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { fetchOverview, Overview } from '@/api/user'

const loading = ref(false)
const data = ref<Overview>({ userCount: 0, deviceCount: 0, users: [] })

async function loadData() {
  loading.value = true
  try {
    const res = await fetchOverview()
    data.value = res.data
  } catch {
    ElMessage.error('加载概览失败')
  } finally {
    loading.value = false
  }
}

onMounted(loadData)
</script>

<template>
  <div v-loading="loading">
    <el-row :gutter="16" class="stat-row">
      <el-col :span="12">
        <el-card shadow="never">
          <div class="stat-label">系统用户数</div>
          <div class="stat-value">{{ data.userCount }}</div>
        </el-card>
      </el-col>
      <el-col :span="12">
        <el-card shadow="never">
          <div class="stat-label">设备总数</div>
          <div class="stat-value">{{ data.deviceCount }}</div>
        </el-card>
      </el-col>
    </el-row>

    <el-card shadow="never">
      <template #header>
        <div class="card-title">用户列表</div>
      </template>

      <el-table :data="data.users" size="small" stripe>
        <el-table-column prop="id" label="ID" width="80" />
        <el-table-column prop="username" label="用户名" min-width="160" />
        <el-table-column label="角色" width="120">
          <template #default="{ row }">
            <el-tag :type="row.role === 'admin' ? 'danger' : 'info'" size="small">
              {{ row.role === 'admin' ? '管理员' : '普通用户' }}
            </el-tag>
          </template>
        </el-table-column>
      </el-table>
    </el-card>
  </div>
</template>

<style scoped>
.stat-row {
  margin-bottom: 16px;
}

.stat-label {
  color: #909399;
  font-size: 13px;
  margin-bottom: 8px;
}

.stat-value {
  font-size: 28px;
  font-weight: 600;
  color: #303133;
}

.card-title {
  font-size: 14px;
  font-weight: 600;
}
</style>
