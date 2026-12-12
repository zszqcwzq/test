<script setup lang="ts">
import { computed, nextTick, onMounted, ref } from 'vue'
import axios, { type AxiosError } from 'axios'
import { ElMessage, ElMessageBox, type TreeInstance } from 'element-plus'
import {
  fetchPermissionTree,
  fetchRolePermissions,
  fetchRoles,
  toElTreeNodes,
  updateRolePermissions,
  type PermissionTreeNode,
  type RoleDetail,
  type RoleSummary,
} from '@/api/roles'
import type { ApiResult } from '@/api/request'
import { T } from '@/i18n'

interface ConflictDetails {
  currentVersion: number
  permissionCodes: string[]
}

const roles = ref<RoleSummary[]>([])
const permissionTree = ref<PermissionTreeNode[]>([])
const selectedRoleCode = ref('')
const selectedRole = ref<RoleDetail | null>(null)
const permissionCodes = ref<string[]>([])
const grantableCodes = ref<string[]>([])
const treeRef = ref<TreeInstance>()

const rolesLoading = ref(false)
const roleLoading = ref(false)
const treeLoading = ref(false)
const saving = ref(false)
const rolesError = ref('')
const roleError = ref('')
const treeError = ref('')

function roleText(key: string, named?: Record<string, unknown>) {
  const template = T(key)
  if (!named) return template

  return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => {
    return Object.prototype.hasOwnProperty.call(named, name) ? String(named[name]) : placeholder
  })
}

const elTreeData = computed(() =>
  toElTreeNodes(permissionTree.value, grantableCodes.value, (value) => T(value)),
)

const canSave = computed(
  () =>
    Boolean(selectedRole.value) &&
    !roleLoading.value &&
    !treeLoading.value &&
    !treeError.value &&
    !saving.value,
)

function flattenTree(nodes: PermissionTreeNode[]): PermissionTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenTree(node.children)])
}

function restoreCheckedKeys() {
  if (!treeRef.value) return
  treeRef.value.setCheckedKeys(permissionCodes.value)
}

async function loadTree() {
  treeLoading.value = true
  treeError.value = ''
  try {
    const res = await fetchPermissionTree()
    permissionTree.value = res.data.tree
    await nextTick()
    restoreCheckedKeys()
  } catch {
    // 保留已经加载的树和勾选状态；后端失败不能伪装成空树。
    treeError.value = T('权限树加载失败，请稍后重试')
  } finally {
    treeLoading.value = false
  }
}

async function selectRole(role: RoleSummary) {
  selectedRoleCode.value = role.code
  roleError.value = ''
  roleLoading.value = true

  try {
    const res = await fetchRolePermissions(role.code)
    selectedRole.value = res.data.role
    permissionCodes.value = res.data.permissionCodes
    grantableCodes.value = res.data.grantableCodes
    await nextTick()
    restoreCheckedKeys()
  } catch {
    selectedRole.value = null
    permissionCodes.value = []
    grantableCodes.value = []
    roleError.value = T('角色权限加载失败，请稍后重试')
  } finally {
    roleLoading.value = false
  }
}

async function loadRoles() {
  rolesLoading.value = true
  rolesError.value = ''

  try {
    const res = await fetchRoles()
    roles.value = res.data.roles
    const current =
      roles.value.find((role) => role.code === selectedRoleCode.value) ?? roles.value[0]
    if (current) {
      await selectRole(current)
    } else {
      selectedRoleCode.value = ''
      selectedRole.value = null
    }
  } catch {
    rolesError.value = T('角色列表加载失败，请稍后重试')
  } finally {
    rolesLoading.value = false
  }
}

function collectCheckedPermissionCodes() {
  const checked = new Set((treeRef.value?.getCheckedKeys(false) ?? []).map(String))
  const grantable = new Set(grantableCodes.value)

  return flattenTree(permissionTree.value)
    .filter(
      (node) =>
        node.nodeType === 'page' && checked.has(node.code) && grantable.has(node.code),
    )
    .map((node) => node.code)
}

function isConflictError(
  error: unknown,
): error is AxiosError<ApiResult<ConflictDetails>> {
  return axios.isAxiosError(error) && error.response?.status === 409
}

async function confirmConflictReload(conflict: ConflictDetails) {
  try {
    await ElMessageBox.confirm(
      roleText('权限已被其他管理员修改，当前版本为 {version}。', {
        version: conflict.currentVersion,
      }),
      T('保存冲突'),
      {
        type: 'warning',
        confirmButtonText: T('重新加载'),
        cancelButtonText: T('取消'),
      },
    )
  } catch {
    return
  }

  try {
    await ElMessageBox.confirm(T('重新加载将丢弃当前未保存的修改，是否继续？'), T('提示'), {
      type: 'warning',
      confirmButtonText: T('重新加载'),
      cancelButtonText: T('取消'),
    })
  } catch {
    return
  }

  await loadRoles()
}

async function handleSave() {
  if (!selectedRole.value || !treeRef.value || !canSave.value) return

  saving.value = true
  try {
    const res = await updateRolePermissions(selectedRole.value.code, {
      baseVersion: selectedRole.value.version,
      permissionCodes: collectCheckedPermissionCodes(),
    })

    selectedRole.value = {
      ...selectedRole.value,
      version: res.data.version,
    }
    permissionCodes.value = res.data.permissionCodes
    const role = roles.value.find((item) => item.code === res.data.code)
    if (role) role.version = res.data.version
    await nextTick()
    restoreCheckedKeys()
    ElMessage.success(T('角色权限已保存'))
  } catch (error) {
    if (isConflictError(error)) {
      await confirmConflictReload(error.response?.data.data)
    }
  } finally {
    saving.value = false
  }
}

onMounted(async () => {
  await loadTree()
  await loadRoles()
})
</script>

<template>
  <div class="role-settings" v-loading="rolesLoading">
    <el-row :gutter="16">
      <el-col :xs="24" :md="7">
        <el-card shadow="never" class="role-card">
          <template #header>
            <div class="card-title">{{ T('角色列表') }}</div>
          </template>

          <el-alert
            v-if="rolesError"
            :title="rolesError"
            type="error"
            :closable="false"
            show-icon
          />
          <el-button v-if="rolesError" class="retry-button" size="small" @click="loadRoles">
            {{ T('重试') }}
          </el-button>

          <div v-else class="role-list">
            <button
              v-for="role in roles"
              :key="role.code"
              type="button"
              class="role-item"
              :class="{ active: role.code === selectedRoleCode }"
              @click="selectRole(role)"
            >
              <span class="role-name">{{ T(role.name) }}</span>
              <span class="role-meta">
                {{ roleText('用户数：{count}', { count: role.userCount }) }}
                ·
                {{ roleText('版本：{version}', { version: role.version }) }}
              </span>
              <span class="role-meta">
                {{ roleText('页面权限：{count}', { count: role.permissionCount }) }}
              </span>
            </button>
          </div>

          <el-empty v-if="!rolesError && roles.length === 0" :description="T('暂无角色')" />

          <el-alert
            class="admin-note"
            :title="T('admin 为超级管理员，拥有全部页面权限，不在此处配置')"
            type="info"
            :closable="false"
            show-icon
          />
        </el-card>
      </el-col>

      <el-col :xs="24" :md="17">
        <el-card shadow="never" class="permission-card" v-loading="roleLoading">
          <template #header>
            <div class="permission-header">
              <div>
                <div class="card-title">{{ T('页面权限') }}</div>
                <div v-if="selectedRole" class="role-summary">
                  {{ T(selectedRole.name) }} ·
                  {{ roleText('用户数：{count}', { count: selectedRole.userCount }) }} ·
                  {{ roleText('版本：{version}', { version: selectedRole.version }) }}
                </div>
              </div>
              <el-button type="primary" :disabled="!canSave" :loading="saving" @click="handleSave">
                {{ T('保存') }}
              </el-button>
            </div>
          </template>

          <el-alert
            v-if="roleError"
            :title="roleError"
            type="error"
            :closable="false"
            show-icon
          />
          <el-button
            v-if="roleError"
            class="retry-button"
            size="small"
            @click="loadRoles"
          >
            {{ T('重试') }}
          </el-button>
          <el-alert
            v-if="treeError"
            :title="treeError"
            type="error"
            :closable="false"
            show-icon
          />
          <el-button v-if="treeError" class="retry-button" size="small" @click="loadTree">
            {{ T('重试') }}
          </el-button>

          <el-tree
            v-if="selectedRole && !roleError && !treeError"
            ref="treeRef"
            :data="elTreeData"
            node-key="code"
            show-checkbox
            default-expand-all
            :props="{ label: 'label', children: 'children', disabled: 'disabled' }"
            class="permission-tree"
          />

          <el-empty
            v-if="!selectedRole && !roleError"
            :description="T('请选择要配置的角色')"
          />
        </el-card>
      </el-col>
    </el-row>
  </div>
</template>

<style scoped>
.role-card,
.permission-card {
  min-height: 520px;
}

.card-title {
  color: var(--text-primary);
  font-size: 14px;
  font-weight: 600;
}

.role-list {
  display: grid;
  gap: 8px;
}

.role-item {
  display: flex;
  width: 100%;
  flex-direction: column;
  gap: 4px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--surface-bg);
  color: var(--text-primary);
  text-align: left;
  cursor: pointer;
}

.role-item:hover,
.role-item.active {
  border-color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
}

.role-name {
  font-size: 14px;
  font-weight: 600;
}

.role-meta {
  color: var(--text-muted);
  font-size: 12px;
}

.admin-note {
  margin-top: 16px;
}

.retry-button {
  margin-top: 8px;
}

.permission-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.role-summary {
  margin-top: 5px;
  color: var(--text-muted);
  font-size: 12px;
}

.permission-tree {
  margin-top: 16px;
}

@media (max-width: 991px) {
  .permission-card {
    margin-top: 16px;
  }
}
</style>
