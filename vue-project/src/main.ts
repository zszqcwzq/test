import { createApp } from 'vue'
import { createPinia } from 'pinia'
import 'element-plus/es/components/message/style/css'
import 'element-plus/es/components/message-box/style/css'
import 'element-plus/theme-chalk/dark/css-vars.css'

import App from './App.vue'
import { initializePreferences } from './config/preferences'
import { i18n, T } from './i18n'
import router from './router'
import './styles/index.css'

initializePreferences()

const app = createApp(App)

// Element Plus 组件由 unplugin-vue-components 按需注册。
// ElMessage 和 ElMessageBox 是函数式 API，需显式引入对应样式。
// Pinia 必须在 router 之前安装，否则路由守卫里的 useUserStore() 会报错。
app.use(createPinia())
app.use(i18n)
app.use(router)
app.config.globalProperties.T = T

app.mount('#app')
