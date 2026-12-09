<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { ElMessage, ElMessageBox, type FormInstance, type FormRules } from 'element-plus'
import { createUser, deleteUser, fetchUsers, type UserInfo } from '@/api/user'
import { T } from '@/i18n'
import { useUserStore } from '@/stores/user'

const userStore = useUserStore()

const loading = ref(false)
const list = ref<UserInfo[]>([])

const dialogVisible = ref(false)
const submitting = ref(false)
const formRef = ref<FormInstance>()

const form = reactive({
  username: '',
  password: '',
  role: 'user' as 'admin' | 'user',
})

const rules = computed<FormRules>(() => ({
  username: [{ required: true, message: T('请输入用户名'), trigger: 'blur' }],
  password: [
    { required: true, message: T('请输入密码'), trigger: 'blur' },
    { min: 6, message: T('密码至少 6 位'), trigger: 'blur' },
  ],
  role: [{ required: true, message: T('请选择角色'), trigger: 'change' }],
}))

async function loadList() {
  loading.value = true
  try {
    const res = await fetchUsers()
    list.value = res.data
  } finally {
    loading.value = false
  }
}

function openDialog() {
  form.username = ''
  form.password = ''
  form.role = 'user'
  dialogVisible.value = true
  formRef.value?.clearValidate()
}

async function handleCreate() {
  if (!formRef.value) return
  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  submitting.value = true
  try {
    await createUser({ ...form })
    ElMessage.success(T('新增成功'))
    dialogVisible.value = false
    await loadList()
  } catch {
    // 错误提示已由拦截器统一处理
  } finally {
    submitting.value = false
  }
}

async function handleDelete(row: UserInfo) {
  if (row.id === userStore.user?.userId) {
    ElMessage.warning(T('不能删除当前登录账号'))
    return
  }

  try {
    await ElMessageBox.confirm(
      T('确定删除用户「{username}」吗？', { username: row.username }),
      T('提示'),
      {
        type: 'warning',
        confirmButtonText: T('删除'),
        cancelButtonText: T('取消'),
      },
    )
  } catch {
    return // 点了取消
  }

  try {
    await deleteUser(row.id)
    ElMessage.success(T('已删除'))
    await loadList()
  } catch {
    // 同上
  }
}

onMounted(loadList)
</script>

<template>
  <el-card shadow="never" v-loading="loading">
    <template #header>
      <div class="head">
        <span class="card-title">{{ T('用户管理') }}</span>
        <el-button type="primary" size="small" @click="openDialog">{{ T('新增用户') }}</el-button>
      </div>
    </template>

    <el-table :data="list" size="small" stripe>
      <el-table-column prop="id" label="ID" width="80" />
      <el-table-column prop="username" :label="T('用户名')" min-width="160" />
      <el-table-column :label="T('角色')" width="120">
        <template #default="{ row }">
          <el-tag :type="row.role === 'admin' ? 'danger' : 'info'" size="small">
            {{ T(row.role === 'admin' ? '管理员' : '普通用户') }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column prop="created_at" :label="T('创建时间')" min-width="180" />
      <el-table-column :label="T('操作')" width="100" fixed="right">
        <template #default="{ row }">
          <el-button link type="danger" size="small" @click="handleDelete(row)">
            {{ T('删除') }}
          </el-button>
        </template>
      </el-table-column>
    </el-table>

    <el-dialog v-model="dialogVisible" :title="T('新增用户')" width="420px">
      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        :validate-on-rule-change="false"
        label-width="80px"
      >
        <el-form-item :label="T('用户名')" prop="username">
          <el-input v-model="form.username" :placeholder="T('请输入用户名')" />
        </el-form-item>

        <el-form-item :label="T('密码')" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            :placeholder="T('至少 6 位')"
            show-password
          />
        </el-form-item>

        <el-form-item :label="T('角色')" prop="role">
          <el-radio-group v-model="form.role">
            <el-radio value="user">{{ T('普通用户') }}</el-radio>
            <el-radio value="admin">{{ T('管理员') }}</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>

      <template #footer>
        <el-button @click="dialogVisible = false">{{ T('取消') }}</el-button>
        <el-button type="primary" :loading="submitting" @click="handleCreate">
          {{ T('确定') }}
        </el-button>
      </template>
    </el-dialog>
  </el-card>
</template>

<style scoped>
.head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.card-title {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
}
</style>
