<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Setting } from '@element-plus/icons-vue'
import { ElMessage, type FormInstance, type FormRules } from 'element-plus'
import SettingsCenter from '@/components/SettingsCenter.vue'
import { T } from '@/i18n'
import { useUserStore } from '@/stores/user'

const router = useRouter()
const route = useRoute()
const userStore = useUserStore()

const formRef = ref<FormInstance>()
const loading = ref(false)
const settingsVisible = ref(false)

const form = reactive({
  username: '',
  password: '',
})

const rules = computed<FormRules>(() => ({
  username: [{ required: true, message: T('请输入用户名'), trigger: 'blur' }],
  password: [
    { required: true, message: T('请输入密码'), trigger: 'blur' },
    { min: 6, message: T('密码至少 6 位'), trigger: 'blur' },
  ],
}))

async function handleSubmit() {
  if (!formRef.value) return

  const valid = await formRef.value.validate().catch(() => false)
  if (!valid) return

  loading.value = true
  try {
    await userStore.login(form.username, form.password)
    ElMessage.success(T('登录成功'))

    // 登录前被拦下来的话，登录后回到原页面
    const redirect = (route.query.redirect as string) || '/dashboard'
    router.replace(redirect)
  } catch {
    // 错误提示已经在 axios 响应拦截里统一弹了
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="login-page">
    <div class="settings-entry">
      <el-button :icon="Setting" round @click="settingsVisible = true">
        {{ T('设置中心') }}
      </el-button>
    </div>

    <el-card class="login-card">
      <template #header>
        <div class="card-header">{{ T('电力设备监控平台') }}</div>
      </template>

      <el-form
        ref="formRef"
        :model="form"
        :rules="rules"
        :validate-on-rule-change="false"
        label-position="top"
        @keyup.enter="handleSubmit"
      >
        <el-form-item :label="T('用户名')" prop="username">
          <el-input v-model="form.username" :placeholder="T('请输入用户名')" clearable />
        </el-form-item>

        <el-form-item :label="T('密码')" prop="password">
          <el-input
            v-model="form.password"
            type="password"
            :placeholder="T('请输入密码')"
            show-password
          />
        </el-form-item>

        <el-form-item>
          <el-button type="primary" class="submit" :loading="loading" @click="handleSubmit">
            {{ T('登录') }}
          </el-button>
        </el-form-item>
      </el-form>

      <div class="tip">{{ T('测试账号：demo / 123456') }}</div>
    </el-card>

    <SettingsCenter v-model="settingsVisible" />
  </div>
</template>

<style scoped>
.login-page {
  position: relative;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: linear-gradient(135deg, var(--color3) 0%, var(--color2) 100%);
  transition: background 0.2s ease;
}

.settings-entry {
  position: absolute;
  top: 24px;
  right: 28px;
}

.login-card {
  width: 380px;
}

.card-header {
  text-align: center;
  font-size: 17px;
  font-weight: 600;
}

.submit {
  width: 100%;
}

.tip {
  text-align: center;
  color: var(--text-muted);
  font-size: 12px;
}
</style>
