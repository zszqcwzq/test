<script setup lang="ts">
import { Check } from '@element-plus/icons-vue'
import { localeOptions, setLocale, T } from '@/i18n'
import { selectedLocale, selectedTheme, setTheme, themeOptions } from '@/config/preferences'

defineProps<{
  modelValue: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
}>()
</script>

<template>
  <el-dialog
    :model-value="modelValue"
    :title="T('设置中心')"
    width="min(620px, calc(100vw - 32px))"
    class="settings-dialog"
    append-to-body
    @update:model-value="emit('update:modelValue', $event)"
  >
    <section class="settings-section">
      <div class="section-heading">
        <div>
          <h3>{{ T('界面主题') }}</h3>
          <p>{{ T('选择喜欢的界面配色') }}</p>
        </div>
        <span class="current-value">{{
          T(themeOptions.find((item) => item.value === selectedTheme)?.label ?? '')
        }}</span>
      </div>

      <div class="theme-grid">
        <button
          v-for="theme in themeOptions"
          :key="theme.value"
          type="button"
          class="theme-card"
          :class="{ 'is-active': selectedTheme === theme.value }"
          :aria-pressed="selectedTheme === theme.value"
          @click="setTheme(theme.value)"
        >
          <span class="swatches" aria-hidden="true">
            <span
              v-for="index in 3"
              :key="index"
              class="swatch"
              :style="{ background: `var(--${theme.value}-color${index})` }"
            />
          </span>
          <span class="theme-meta">
            <span class="theme-name">{{ T(theme.label) }}</span>
            <el-icon v-if="selectedTheme === theme.value" class="selected-icon">
              <Check />
            </el-icon>
          </span>
        </button>
      </div>
    </section>

    <section class="settings-section">
      <div class="section-heading">
        <div>
          <h3>{{ T('界面语言') }}</h3>
          <p>{{ T('当前语言') }}</p>
        </div>
      </div>

      <div class="locale-options">
        <button
          v-for="locale in localeOptions"
          :key="locale.value"
          type="button"
          class="locale-option"
          :class="{ 'is-active': selectedLocale === locale.value }"
          :aria-pressed="selectedLocale === locale.value"
          @click="setLocale(locale.value)"
        >
          <span>{{ T(locale.label) }}</span>
          <el-icon v-if="selectedLocale === locale.value">
            <Check />
          </el-icon>
        </button>
      </div>
    </section>
  </el-dialog>
</template>

<style scoped>
.settings-section + .settings-section {
  margin-top: 28px;
  padding-top: 24px;
  border-top: 1px solid var(--border-color);
}

.section-heading {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}

.section-heading h3 {
  margin: 0;
  color: var(--text-primary);
  font-size: 15px;
  font-weight: 600;
}

.section-heading p {
  margin: 5px 0 0;
  color: var(--text-muted);
  font-size: 12px;
}

.current-value {
  color: var(--accent-color);
  font-size: 12px;
  font-weight: 600;
}

.theme-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.theme-card,
.locale-option {
  appearance: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.theme-card {
  overflow: hidden;
  padding: 0;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--surface-bg);
  text-align: left;
  transition:
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    transform 0.2s ease;
}

.theme-card:hover {
  border-color: var(--accent-color);
  transform: translateY(-1px);
}

.theme-card.is-active {
  border-color: var(--accent-color);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

.swatches {
  display: flex;
  height: 52px;
}

.swatch {
  flex: 1;
}

.theme-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 11px 13px;
}

.theme-name {
  color: var(--text-primary);
  font-size: 13px;
  font-weight: 600;
}

.selected-icon {
  color: var(--accent-color);
}

.locale-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.locale-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 14px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--surface-bg);
  color: var(--text-secondary);
  transition:
    border-color 0.2s ease,
    color 0.2s ease;
}

.locale-option:hover,
.locale-option.is-active {
  border-color: var(--accent-color);
  color: var(--accent-color);
}

@media (max-width: 640px) {
  .theme-grid,
  .locale-options {
    grid-template-columns: 1fr;
  }
}
</style>
